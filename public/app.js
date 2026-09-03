/* 页面逻辑：目录加载、排版、SSE 接收字形、驱动播放器 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const els = {
    status: $('status'), text: $('text'), scripts: $('scripts'), scriptIntro: $('scriptIntro'), style: $('style'),
    perLine: $('perLine'), cellSize: $('cellSize'), showGrid: $('showGrid'), showNumbers: $('showNumbers'),
    speed: $('speed'), speedLabel: $('speedLabel'), brush: $('brush'), brushLabel: $('brushLabel'),
    model: $('model'), effort: $('effort'), fresh: $('fresh'), refine: $('refine'),
    write: $('write'), playpause: $('playpause'), replay: $('replay'), step: $('step'), export: $('export'),
    paper: $('paper'), empty: $('empty'), seal: $('seal'), scrub: $('scrub'), timeLabel: $('timeLabel'),
    infoChar: $('infoChar'), infoTitle: $('infoTitle'), infoNow: $('infoNow'), infoNotes: $('infoNotes'),
    infoStrokes: $('infoStrokes'), infoMeta: $('infoMeta'),
  };

  const player = new Calligraphy.Player({ inkCanvas: $('ink'), overlayCanvas: $('overlay'), gridCanvas: $('grid') });

  let catalogue = null;
  let currentScript = null;
  let currentStyle = null;
  let source = null; // EventSource
  let lastInfoKey = '';
  let scrubbing = false;

  // ---------- 目录与状态 ----------
  async function init() {
    try {
      const res = await fetch('/api/styles');
      catalogue = await res.json();
    } catch (err) {
      els.status.textContent = '无法连接服务端：' + err.message;
      els.status.className = 'status bad';
      return;
    }
    renderScripts();
    selectScript(localStorage.getItem('calli.script') || 'kaishu');
    const savedStyle = localStorage.getItem('calli.style');
    if (savedStyle && [...els.style.options].some((o) => o.value === savedStyle)) els.style.value = savedStyle;
    currentStyle = els.style.value;
    checkHealth();
  }

  async function checkHealth() {
    try {
      const res = await fetch('/api/health');
      const s = await res.json();
      if (s.ok) {
        els.status.innerHTML = `已登录 Claude Code：${escapeHtml(s.email || '')}` +
          (s.subscriptionType ? `（${escapeHtml(s.subscriptionType)} 订阅）` : '') + '，字形由本机订阅额度生成。';
        els.status.className = 'status ok';
      } else {
        els.status.textContent = 'Claude Code 未登录：请在终端执行 claude 并完成 /login 后刷新。' + (s.error ? ' ' + s.error : '');
        els.status.className = 'status bad';
      }
    } catch (err) {
      els.status.textContent = '检查登录状态失败：' + err.message;
      els.status.className = 'status bad';
    }
  }

  function renderScripts() {
    els.scripts.innerHTML = '';
    for (const s of catalogue.scripts) {
      const b = document.createElement('button');
      b.className = 'pill';
      b.textContent = s.name;
      b.dataset.id = s.id;
      b.addEventListener('click', () => selectScript(s.id));
      els.scripts.appendChild(b);
    }
  }

  function selectScript(id) {
    const s = catalogue.scripts.find((x) => x.id === id) || catalogue.scripts[0];
    currentScript = s;
    for (const b of els.scripts.children) b.classList.toggle('active', b.dataset.id === s.id);
    els.scriptIntro.textContent = s.intro;
    els.style.innerHTML = '';
    for (const st of s.styles) {
      const o = document.createElement('option');
      o.value = st.id;
      o.textContent = st.name;
      els.style.appendChild(o);
    }
    currentStyle = els.style.value;
    localStorage.setItem('calli.script', s.id);
  }

  els.style.addEventListener('change', () => {
    currentStyle = els.style.value;
    localStorage.setItem('calli.style', currentStyle);
  });

  // ---------- 排版 ----------
  function buildLayout(tokens, cell, perLine, vertical) {
    const margin = Math.round(cell * 0.18);
    const gap = Math.round(cell * 0.06);
    const cells = [];
    let line = 0, pos = 0; // line: 第几列（竖排）/第几行（横排）；pos: 列内第几个
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.type === 'break') {
        if (pos > 0 || i === 0) { line += 1; pos = 0; }
        cells.push({ index: i, type: 'break' });
        continue;
      }
      if (pos >= perLine) { line += 1; pos = 0; }
      cells.push({ index: i, type: t.type, char: t.char, line, pos, glyph: null, prepared: null });
      pos += 1;
    }
    const lines = line + 1;
    const maxPos = Math.min(perLine, Math.max(1, ...cells.filter((c) => c.type !== 'break').map((c) => c.pos + 1)));
    let width, height;
    if (vertical) {
      width = margin * 2 + lines * cell + (lines - 1) * gap;
      height = margin * 2 + maxPos * cell + (maxPos - 1) * gap;
      for (const c of cells) {
        if (c.type === 'break') continue;
        c.x = width - margin - (c.line + 1) * cell - c.line * gap;
        c.y = margin + c.pos * (cell + gap);
      }
    } else {
      width = margin * 2 + maxPos * cell + (maxPos - 1) * gap;
      height = margin * 2 + lines * cell + (lines - 1) * gap;
      for (const c of cells) {
        if (c.type === 'break') continue;
        c.x = margin + c.pos * (cell + gap);
        c.y = margin + c.line * (cell + gap);
      }
    }
    return { cells, width, height };
  }

  // ---------- 书写 ----------
  function startWriting() {
    const text = els.text.value;
    if (!text.trim()) { els.text.focus(); return; }
    if (source) { source.close(); source = null; }

    const params = new URLSearchParams({
      text,
      script: currentScript.id,
      style: currentStyle,
      model: els.model.value,
      effort: els.effort.value,
      fresh: els.fresh.checked ? '1' : '0',
      refine: els.refine.checked ? '1' : '0',
    });
    els.write.disabled = true;
    els.write.textContent = '研墨中…';
    els.seal.classList.remove('show');
    lastInfoKey = '';

    source = new EventSource('/api/write?' + params.toString());
    let total = 0;
    let laidOut = false;
    const progressText = () => `研墨中… ${player.order.filter((c) => c.glyph || c.error).length}/${total}`;

    source.addEventListener('layout', (e) => {
      const data = JSON.parse(e.data);
      total = data.total;
      if (laidOut) {
        // 断线重连后服务端会重发 layout，保留现有画布与进度
        els.status.textContent = '已重新连接，继续生成…';
        els.status.className = 'status ok';
        return;
      }
      laidOut = true;
      const cell = Number(els.cellSize.value) || 220;
      const perLine = Math.max(1, Number(els.perLine.value) || 4);
      const vertical = document.querySelector('input[name="layout"]:checked').value === 'vertical';
      const layout = buildLayout(data.tokens, cell, perLine, vertical);
      els.empty.hidden = true;
      player.setSpeed(Number(els.speed.value));
      player.brushScale = Number(els.brush.value);
      player.showGrid = els.showGrid.checked;
      player.showNumbers = els.showNumbers.checked;
      player.load({ ...layout, cell, render: currentScript.render });
      els.playpause.disabled = false;
      els.replay.disabled = false;
      els.step.disabled = false;
      els.export.disabled = false;
      setInfoIdle(`${currentScript.name} · ${styleName()}`, `正在请求 Claude 推算 ${total} 个字的笔画轨迹…`);
      player.play();
      updatePlayButton();
    });

    source.addEventListener('glyph', (e) => {
      const data = JSON.parse(e.data);
      const cellObj = player.cells[data.index];
      if (cellObj && cellObj.glyph && !cellObj.partial) return; // 重连后的重复推送
      player.setGlyph(data.index, data.glyph);
      if (cellObj) cellObj.meta = { ...data.meta, cached: data.cached };
      els.write.textContent = progressText();
      if (!player.playing) { player.play(); updatePlayButton(); }
    });

    source.addEventListener('stroke', (e) => {
      const data = JSON.parse(e.data);
      player.addStroke(data.index, data.strokeIndex, data.stroke);
      if (!player.playing) { player.play(); updatePlayButton(); }
    });

    source.addEventListener('progress', (e) => {
      const data = JSON.parse(e.data);
      player.setNote(data.index, data.note);
      if (/过载/.test(data.note)) {
        els.status.textContent = `Anthropic 服务暂时过载，正在自动重试（「${data.char}」${data.note}）。这会拖慢生成，不是本地问题。`;
        els.status.className = 'status bad';
      }
    });

    source.addEventListener('error', (e) => {
      if (!e.data) return; // 连接错误由 onerror 处理
      const data = JSON.parse(e.data);
      player.setError(data.index, data.message);
      els.write.textContent = progressText();
      console.warn('生成失败', data);
      const overloaded = /overloaded|529/i.test(data.message);
      els.status.textContent = `「${data.char}」生成失败：${overloaded ? 'Anthropic 服务暂时过载（529），已自动重试仍失败。' : data.message} 稍后点击画布上失败的字或「挥毫」可重试（已生成的字走缓存，不重复消耗额度）。`;
      els.status.className = 'status bad';
      if (!player.playing) { player.play(); updatePlayButton(); }
    });

    source.addEventListener('done', (e) => {
      const data = JSON.parse(e.data);
      source.close();
      source = null;
      els.write.disabled = false;
      els.write.textContent = '挥 毫';
      const parts = [];
      if (data.generated) parts.push(`新生成 ${data.generated} 字`);
      if (data.cached) parts.push(`缓存 ${data.cached} 字`);
      if (data.failed) parts.push(`失败 ${data.failed} 字`);
      if (!data.failed) {
        els.status.textContent = `字形准备完毕（${parts.join('，')}，耗时 ${(data.elapsedMs / 1000).toFixed(1)} s）。`;
        els.status.className = 'status ok';
      } else {
        els.write.textContent = `重试失败的 ${data.failed} 字`;
      }
    });

    source.onerror = () => {
      if (!source) return;
      if (source.readyState === EventSource.CLOSED) {
        source = null;
        els.write.disabled = false;
        els.write.textContent = '挥 毫';
        els.status.textContent = '与服务端的连接已关闭，请确认服务在运行后再点「挥毫」（已生成的字会走缓存）。';
        els.status.className = 'status bad';
      } else {
        // CONNECTING：浏览器会自动重连，服务端会用缓存/进行中的任务继续
        els.status.textContent = '连接中断，正在自动重连…';
        els.status.className = 'status bad';
      }
    };
  }

  function styleName() {
    const st = currentScript.styles.find((s) => s.id === currentStyle);
    return st ? st.name : currentStyle;
  }

  // ---------- 讲解面板 ----------
  function setInfoIdle(title, text) {
    els.infoTitle.textContent = title;
    els.infoNow.textContent = text;
    els.infoNotes.textContent = '';
    els.infoStrokes.innerHTML = '';
    els.infoMeta.textContent = '';
  }

  function updateInfo(status) {
    const c = status.cell;
    if (!c || !c.glyph) return;
    const g = c.glyph;
    const key = c.index + ':' + (status.stroke ? status.stroke.index : -1) + ':' + status.phase + ':' + g.strokes.length + ':' + (c.partial ? 'p' : 'f');
    if (key === lastInfoKey) return;
    lastInfoKey = key;

    els.infoChar.innerHTML = `${escapeHtml(g.char)}<small>${escapeHtml(currentScript.name)} · ${escapeHtml(styleName())}</small>`;
    els.infoTitle.textContent = `「${g.char}」 ${g.structure || ''}`;
    if (status.stroke) {
      const s = status.stroke;
      const n = `第 ${s.index + 1} 笔 / 共 ${g.strokes.length} 笔`;
      const what = status.phase === 'link' ? `牵丝连带至下一笔` : escapeHtml(s.technique || '');
      els.infoNow.innerHTML = `<b>${escapeHtml(s.name)}</b>　${n}　${what}`;
    } else if (status.time >= status.total && status.allReady) {
      els.infoNow.innerHTML = `<b>书写完毕</b>　共 ${g.strokes.length} 笔`;
    } else {
      els.infoNow.innerHTML = `<b>提笔</b>　共 ${g.strokes.length} 笔`;
    }
    els.infoNotes.textContent = g.styleNotes || '';

    const drawnIdx = status.stroke ? status.stroke.index : (status.time >= c.end - 1e-6 ? g.strokes.length : lastDoneStroke(c, status));
    els.infoStrokes.innerHTML = '';
    g.strokes.forEach((s, i) => {
      const li = document.createElement('li');
      li.innerHTML = `<span class="n">${i + 1}</span>${escapeHtml(s.name)}`;
      li.title = s.technique || '';
      if (status.stroke && i === status.stroke.index) li.className = 'active';
      else if (i < drawnIdx) li.className = 'done';
      else li.className = 'todo';
      li.addEventListener('click', () => {
        const ps = c.prepared.strokes[i];
        player.pause();
        player.seek(c.start + ps.start + ps.landing + 0.001);
        player.play();
        updatePlayButton();
      });
      els.infoStrokes.appendChild(li);
    });

    const m = c.meta || {};
    const bits = [];
    if (m.cached) bits.push('来自本地缓存');
    else if (m.model) bits.push(`由 ${m.model} 生成`);
    if (m.refined) bits.push('经二次精修');
    if (m.durationMs && !m.cached) bits.push(`用时 ${(m.durationMs / 1000).toFixed(0)} s`);
    if (m.usage && m.usage.output) bits.push(`输出 ${m.usage.output} tokens`);
    els.infoMeta.textContent = bits.join(' · ');
  }

  function lastDoneStroke(c, status) {
    const local = status.time - c.start;
    let n = 0;
    for (const s of c.prepared.strokes) if (local >= s.start + s.duration) n = s.index + 1;
    return n;
  }

  // ---------- 播放器事件 ----------
  player.on('time', (st) => {
    if (!scrubbing) {
      els.scrub.value = st.total > 0 ? Math.round((st.time / st.total) * 1000) : 0;
    }
    const wait = st.waiting ? '（等待后续字形…）' : '';
    els.timeLabel.textContent = `${st.time.toFixed(1)} / ${st.total.toFixed(1)} s ${wait}`;
    updateInfo(st);
  });
  player.on('state', updatePlayButton);
  player.on('finished', () => {
    updatePlayButton();
    els.seal.classList.add('show');
  });

  function updatePlayButton() {
    els.playpause.textContent = player.playing ? '暂停' : '继续';
  }

  // ---------- 控件 ----------
  els.write.addEventListener('click', startWriting);
  els.text.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') startWriting();
  });
  els.playpause.addEventListener('click', () => { player.toggle(); updatePlayButton(); });
  els.replay.addEventListener('click', () => { els.seal.classList.remove('show'); player.replay(); updatePlayButton(); });
  els.step.addEventListener('click', () => { player.stepStroke(); updatePlayButton(); });
  els.export.addEventListener('click', () => {
    const url = player.exportPNG(getComputedStyle(document.documentElement).getPropertyValue('--paper').trim());
    const a = document.createElement('a');
    a.href = url;
    a.download = `书法-${currentScript.name}-${styleName()}-${els.text.value.replace(/\s+/g, '').slice(0, 12)}.png`;
    a.click();
  });

  els.speed.addEventListener('input', () => {
    const v = Number(els.speed.value);
    els.speedLabel.textContent = v.toFixed(2).replace(/0$/, '') + '×';
    player.setSpeed(v);
  });
  els.brush.addEventListener('input', () => {
    const v = Number(els.brush.value);
    els.brushLabel.textContent = v.toFixed(2).replace(/0$/, '') + '×';
    if (player.order.length) player.setBrushScale(v);
  });
  // 点击画布上失败的字 → 重新请求（其余字走缓存）
  $('overlay').addEventListener('click', (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const hit = player.order.find((c) => c.error && x >= c.x && x <= c.x + player.cell && y >= c.y && y <= c.y + player.cell);
    if (hit && !source) startWriting();
  });
  els.showGrid.addEventListener('change', () => player.setShowGrid(els.showGrid.checked));
  els.showNumbers.addEventListener('change', () => player.setShowNumbers(els.showNumbers.checked));

  els.scrub.addEventListener('pointerdown', () => (scrubbing = true));
  els.scrub.addEventListener('input', () => {
    if (!player.order.length) return;
    const t = (Number(els.scrub.value) / 1000) * player.totalReady;
    player.seek(t);
  });
  const endScrub = () => (scrubbing = false);
  els.scrub.addEventListener('pointerup', endScrub);
  els.scrub.addEventListener('change', endScrub);

  document.addEventListener('keydown', (e) => {
    if (e.target && ['TEXTAREA', 'INPUT', 'SELECT'].includes(e.target.tagName)) return;
    if (e.code === 'Space') { e.preventDefault(); player.toggle(); updatePlayButton(); }
    if (e.key === 'ArrowRight') { player.stepStroke(); updatePlayButton(); }
    if (e.key === 'r' || e.key === 'R') { player.replay(); updatePlayButton(); }
  });

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  init();
})();
