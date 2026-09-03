/* 毛笔渲染与逐笔动画播放器（无依赖，浏览器端） */
(function (global) {
  'use strict';

  // ---------- 工具 ----------
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hashStr(s) {
    let h = 2166136261;
    for (const c of s) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /**
   * 向心 Catmull-Rom 样条重采样。
   * points: [{x,y,w}]  →  samples: [{x,y,w,s}] (s 为累计弧长)
   */
  function resample(points, spacing) {
    if (points.length === 0) return [];
    if (points.length === 1) return [{ x: points[0].x, y: points[0].y, w: points[0].w, s: 0 }];
    // 去掉完全重复的点
    const pts = [points[0]];
    for (let i = 1; i < points.length; i++) {
      const p = points[i], q = pts[pts.length - 1];
      if (Math.hypot(p.x - q.x, p.y - q.y) > 0.01) pts.push(p);
    }
    if (pts.length === 1) return [{ x: pts[0].x, y: pts[0].y, w: pts[0].w, s: 0 }];

    const alpha = 0.5;
    const out = [];
    let acc = 0;
    let prev = null;
    const push = (x, y, w) => {
      if (prev) acc += Math.hypot(x - prev.x, y - prev.y);
      const pt = { x, y, w, s: acc };
      out.push(pt);
      prev = pt;
    };
    const P = (i) => pts[clamp(i, 0, pts.length - 1)];
    const tj = (ti, pi, pj) => Math.pow(Math.hypot(pj.x - pi.x, pj.y - pi.y), alpha) + ti;

    for (let i = 0; i < pts.length - 1; i++) {
      let p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
      // 端点外推，避免首尾段退化
      if (i === 0) p0 = { x: p1.x - (p2.x - p1.x), y: p1.y - (p2.y - p1.y), w: p1.w };
      if (i === pts.length - 2) p3 = { x: p2.x + (p2.x - p1.x), y: p2.y + (p2.y - p1.y), w: p2.w };

      const t0 = 0, t1 = tj(t0, p0, p1), t2 = tj(t1, p1, p2), t3 = tj(t2, p2, p3);
      const segLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const n = Math.max(2, Math.ceil(segLen / spacing));
      for (let k = i === 0 ? 0 : 1; k <= n; k++) {
        const u = k / n;
        const t = t1 + (t2 - t1) * u;
        const A1x = ((t1 - t) / (t1 - t0)) * p0.x + ((t - t0) / (t1 - t0)) * p1.x;
        const A1y = ((t1 - t) / (t1 - t0)) * p0.y + ((t - t0) / (t1 - t0)) * p1.y;
        const A2x = ((t2 - t) / (t2 - t1)) * p1.x + ((t - t1) / (t2 - t1)) * p2.x;
        const A2y = ((t2 - t) / (t2 - t1)) * p1.y + ((t - t1) / (t2 - t1)) * p2.y;
        const A3x = ((t3 - t) / (t3 - t2)) * p2.x + ((t - t2) / (t3 - t2)) * p3.x;
        const A3y = ((t3 - t) / (t3 - t2)) * p2.y + ((t - t2) / (t3 - t2)) * p3.y;
        const B1x = ((t2 - t) / (t2 - t0)) * A1x + ((t - t0) / (t2 - t0)) * A2x;
        const B1y = ((t2 - t) / (t2 - t0)) * A1y + ((t - t0) / (t2 - t0)) * A2y;
        const B2x = ((t3 - t) / (t3 - t1)) * A2x + ((t - t1) / (t3 - t1)) * A3x;
        const B2y = ((t3 - t) / (t3 - t1)) * A2y + ((t - t1) / (t3 - t1)) * A3y;
        const x = ((t2 - t) / (t2 - t1)) * B1x + ((t - t1) / (t2 - t1)) * B2x;
        const y = ((t2 - t) / (t2 - t1)) * B1y + ((t - t1) / (t2 - t1)) * B2y;
        const w = p1.w + (p2.w - p1.w) * u;
        push(x, y, w);
      }
    }
    return out;
  }

  /**
   * 把一个字的 glyph 数据预处理为可绘制的笔画序列（含时间轴）。
   * @param glyph   服务端返回的 {strokes:[{points:[[x,y,w]],...}]}
   * @param render  书体渲染参数
   * @param cell    格子边长（CSS 像素）
   * @param opts    {brushScale}
   */
  function prepareGlyph(glyph, render, cell, opts) {
    const brushScale = (opts && opts.brushScale) || 1;
    const seed = hashStr(glyph.char + '|' + JSON.stringify(render));
    const rand = mulberry32(seed);
    const scale = cell / 1000;
    const maxRadius = (render.baseWidth * cell * brushScale) / 2;
    const minRadius = Math.max(0.45, maxRadius * render.minWidth);
    const spacing = Math.max(0.7, maxRadius * 0.16);
    const pxPerSec = cell * 0.95 * render.speed;

    const strokes = [];
    let time = 0;
    for (let i = 0; i < glyph.strokes.length; i++) {
      const st = glyph.strokes[i];
      const pts = st.points.map((p) => ({ x: p[0] * scale, y: p[1] * scale, w: p[2] }));
      const samples = resample(pts, spacing);
      const length = samples.length ? samples[samples.length - 1].s : 0;
      // 模型给的单笔速度只做温和缩放，避免草书快到看不清
      const speed = pxPerSec * (0.55 + 0.45 * (st.speed || 1));
      const landing = 0.08 / Math.sqrt(render.speed); // 落笔停顿
      const duration = landing + Math.max(0.25, length / speed);

      const stroke = {
        index: i,
        name: st.name,
        technique: st.technique,
        connectToNext: st.connectToNext && i < glyph.strokes.length - 1,
        samples,
        length,
        landing,
        duration,
        start: time,
        radius: (w) => clamp(maxRadius * w, minRadius, maxRadius),
        link: null,
        pauseAfter: 0,
      };
      time += duration;

      if (stroke.connectToNext) {
        // 牵丝：从本笔末端到下一笔起点的细线
        const next = glyph.strokes[i + 1];
        const a = samples[samples.length - 1];
        const b = { x: next.points[0][0] * scale, y: next.points[0][1] * scale };
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        if (dist > 1) {
          const mx = (a.x + b.x) / 2 + (-(b.y - a.y) / dist) * dist * 0.12;
          const my = (a.y + b.y) / 2 + ((b.x - a.x) / dist) * dist * 0.12;
          const linkSamples = resample(
            [{ x: a.x, y: a.y, w: Math.max(0.05, a.w * 0.5) }, { x: mx, y: my, w: 0.06 }, { x: b.x, y: b.y, w: 0.1 }],
            spacing,
          );
          stroke.link = { samples: linkSamples, start: time, duration: Math.max(0.05, dist / (speed * 1.8)) };
          time += stroke.link.duration;
        }
        stroke.pauseAfter = 0.02;
      } else {
        stroke.pauseAfter = 0.2 * render.pause;
      }
      time += stroke.pauseAfter;
      strokes.push(stroke);
    }

    return {
      char: glyph.char,
      strokes,
      totalDuration: time,
      rand,
      render,
      cell,
      maxRadius,
      inkCapacity: cell * 14, // 蘸一次墨能写的总长度
    };
  }

  // ---------- 墨迹绘制 ----------
  const INK = [26, 24, 30];

  function stampSolid(ctx, x, y, r, alpha) {
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  /**
   * 绘制某一笔的样本区间 [from, to)。
   * ctx 已经 translate 到格子左上角。
   */
  function drawSamples(ctx, prepared, samples, from, to, state, radiusFn, isLink) {
    const { render, rand } = prepared;
    ctx.fillStyle = `rgb(${INK[0]},${INK[1]},${INK[2]})`;
    for (let k = from; k < to; k++) {
      const p = samples[k];
      const q = samples[k > 0 ? k - 1 : Math.min(k + 1, samples.length - 1)];
      let r = isLink ? Math.max(0.4, prepared.maxRadius * p.w) : radiusFn(p.w);

      // 运笔抖动 + 边缘毛糙
      const dx = p.x - q.x, dy = p.y - q.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len, ny = dx / len;
      const wob = render.wobble * r * Math.sin(p.s / (prepared.cell * 0.09) + state.phase);
      const jit = (rand() - 0.5) * 2 * render.jitter * r * 0.5;
      const cx = p.x + nx * (wob + jit);
      const cy = p.y + ny * (wob + jit);

      // 墨量随书写长度减少 → 飞白
      state.ink = Math.max(0.12, state.ink - len / prepared.inkCapacity);
      const dryProb = clamp(render.dryness * (1.25 - state.ink) * (isLink ? 1.6 : 1) * state.speedBoost, 0, 0.85);

      if (rand() < dryProb && r > 1.2) {
        // 飞白：几道细丝
        const n = 2 + Math.floor(rand() * 4);
        for (let j = 0; j < n; j++) {
          const off = (rand() * 2 - 1) * r * 0.9;
          stampSolid(ctx, cx + nx * off, cy + ny * off, Math.max(0.35, r * (0.12 + rand() * 0.14)), render.inkAlpha * 0.75);
        }
      } else {
        stampSolid(ctx, cx, cy, r, render.inkAlpha * (0.9 + rand() * 0.1));
        // 笔画两侧略带晕染的软边
        if (r > 2.5 && rand() < 0.35) {
          stampSolid(ctx, cx + nx * (rand() - 0.5) * r * 0.4, cy + ny * (rand() - 0.5) * r * 0.4, r * (1.02 + rand() * 0.06), 0.08);
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  // ---------- 播放器 ----------
  /**
   * Player：管理多格排版、时间轴、增量绘制。
   *   cells: [{ index, x, y, glyph:null|obj, prepared:null|obj }]
   */
  class Player {
    constructor({ inkCanvas, overlayCanvas, gridCanvas }) {
      this.ink = inkCanvas;
      this.overlay = overlayCanvas;
      this.grid = gridCanvas;
      this.dpr = Math.max(1, Math.min(3, global.devicePixelRatio || 1));
      this.cells = [];
      this.order = []; // 按书写顺序的 cell 引用
      this.cell = 200;
      this.render = null;
      this.brushScale = 1;
      this.speed = 1;
      this.showGrid = true;
      this.showNumbers = false;
      this.time = 0;
      this.playing = false;
      this.waiting = false;
      this.lastFrame = 0;
      this.listeners = {};
      this.cursor = null; // 当前笔尖位置 {x,y,r,lifted}
      this._raf = null;
      this._drawn = new Map(); // cellIndex → {strokeIdx:{stroke:n, link:n}}
      this._inkState = new Map();
    }

    on(evt, fn) { (this.listeners[evt] = this.listeners[evt] || []).push(fn); return this; }
    emit(evt, data) { (this.listeners[evt] || []).forEach((fn) => fn(data)); }

    /** 建立排版：cells 已含 x,y（CSS px）；width/height 为画布尺寸 */
    load({ cells, width, height, cell, render }) {
      this.stop();
      this.cells = cells;
      this.order = cells.filter((c) => c.type === 'char');
      this.cell = cell;
      this.render = render;
      this.width = width;
      this.height = height;
      this.dpr = Math.max(1, Math.min(3, global.devicePixelRatio || 1));
      for (const cv of [this.ink, this.overlay, this.grid]) {
        cv.width = Math.round(width * this.dpr);
        cv.height = Math.round(height * this.dpr);
        cv.style.width = width + 'px';
        cv.style.height = height + 'px';
      }
      this.time = 0;
      this._drawn.clear();
      this._inkState.clear();
      this.cursor = null;
      this.drawGrid();
      this.clearInk();
      this.drawOverlay();
      this.emit('time', this.status());
    }

    setGlyph(index, glyph) {
      const c = this.cells[index];
      if (!c) return;
      c.glyph = glyph;
      c.partial = false;
      c.error = null;
      c.note = null;
      c.prepared = prepareGlyph(glyph, this.render, this.cell, { brushScale: this.brushScale });
      this._layoutTimeline();
      if (this.waiting && this.playing) this.waiting = false;
      this.drawOverlay();
      this.emit('time', this.status());
    }

    /** 流式到达的单笔：先按已有笔画建立"半成品"字形，立即开始书写 */
    addStroke(index, strokeIndex, stroke) {
      const c = this.cells[index];
      if (!c || (c.glyph && !c.partial)) return;
      if (!c.glyph) c.glyph = { char: c.char, structure: '', styleNotes: '', strokes: [] };
      c.partial = true;
      c.note = null;
      c.glyph.strokes[strokeIndex] = stroke;
      // 只用连续到达的前缀，避免中间有洞
      const strokes = [];
      for (const s of c.glyph.strokes) { if (!s) break; strokes.push(s); }
      if (strokes.length === 0) return;
      c.prepared = prepareGlyph({ ...c.glyph, strokes }, this.render, this.cell, { brushScale: this.brushScale });
      this._layoutTimeline();
      if (this.waiting && this.playing) this.waiting = false;
      this.drawOverlay();
      this.emit('time', this.status());
    }

    setNote(index, note) {
      const c = this.cells[index];
      if (!c || c.glyph) return;
      c.note = note;
      this.drawOverlay();
    }

    setError(index, message) {
      const c = this.cells[index];
      if (!c) return;
      c.error = message;
      this._layoutTimeline();
      if (this.waiting && this.playing) this.waiting = false;
      this.drawOverlay();
      this.emit('time', this.status());
    }

    /** 重新计算各字的起始时间；未就绪的字之后的时间轴暂不可用 */
    _layoutTimeline() {
      let t = 0;
      this.readyCount = 0;
      for (const c of this.order) {
        if (!c.prepared) {
          if (c.error) { this.readyCount += 1; continue; } // 失败的字跳过，不阻塞后面的字
          break;
        }
        c.start = t;
        if (c.partial) {
          // 半成品：时间轴只延伸到已知笔画，后面的字要等它完成
          t += c.prepared.totalDuration;
          c.end = t;
          break;
        }
        t += c.prepared.totalDuration + 0.45 * this.render.pause;
        c.end = t;
        this.readyCount += 1;
      }
      this.readyDuration = t;
    }

    get totalReady() { return this.readyDuration || 0; }
    get allReady() { return this.readyCount === this.order.length; }

    setSpeed(v) { this.speed = v; }
    setBrushScale(v) {
      this.brushScale = v;
      for (const c of this.order) if (c.glyph) c.prepared = prepareGlyph(c.glyph, this.render, this.cell, { brushScale: v });
      this._layoutTimeline();
      this.redraw();
    }
    setShowGrid(v) { this.showGrid = v; this.drawGrid(); }
    setShowNumbers(v) { this.showNumbers = v; this.drawOverlay(); }

    // ----- 播放控制 -----
    play() {
      if (this.order.length === 0) return;
      if (this.time >= this.totalReady - 1e-6 && this.allReady) this.seek(0);
      this.playing = true;
      this.lastFrame = performance.now();
      this._loop();
      this.emit('state', this.status());
    }
    pause() { this.playing = false; if (this._raf) cancelAnimationFrame(this._raf); this._raf = null; this.emit('state', this.status()); }
    toggle() { this.playing ? this.pause() : this.play(); }
    stop() { this.pause(); this.time = 0; }
    replay() { this.seek(0); this.play(); }

    /** 跳到下一笔的结束（单步） */
    stepStroke() {
      this.pause();
      const pos = this._locate(this.time + 1e-4);
      let target = null;
      if (pos && pos.stroke) {
        const s = pos.stroke;
        const endOfStroke = pos.cellStart + s.start + s.duration + (s.link ? s.link.duration : 0);
        target = endOfStroke + 0.001;
      } else if (pos && pos.cell && pos.cell.prepared) {
        // 处于停顿中：跳到下一笔的末尾
        const next = pos.cell.prepared.strokes.find((s) => pos.cellStart + s.start > this.time);
        if (next) target = pos.cellStart + next.start + next.duration + (next.link ? next.link.duration : 0) + 0.001;
        else target = pos.cell.end;
      }
      if (target == null) {
        const nextCell = this.order.find((c) => c.prepared && !c.error && c.start > this.time);
        if (nextCell) target = nextCell.start + nextCell.prepared.strokes[0].duration + 0.001;
      }
      if (target != null) this.seek(Math.min(target, this.totalReady));
    }

    seek(t) {
      t = clamp(t, 0, this.totalReady);
      if (t < this.time) {
        this.clearInk();
        this._drawn.clear();
        this._inkState.clear();
        this.time = 0;
      }
      this._advanceTo(t);
      this.drawOverlay();
      this.emit('time', this.status());
    }

    _loop() {
      if (!this.playing) return;
      this._raf = requestAnimationFrame((now) => {
        const dt = Math.min(0.1, (now - this.lastFrame) / 1000) * this.speed;
        this.lastFrame = now;
        let target = this.time + dt;
        if (target >= this.totalReady) {
          target = this.totalReady;
          this._advanceTo(target);
          if (this.allReady) {
            this.playing = false;
            this.waiting = false;
            this.drawOverlay();
            this.emit('time', this.status());
            this.emit('state', this.status());
            this.emit('finished');
            return;
          }
          this.waiting = true;
        } else {
          this.waiting = false;
          this._advanceTo(target);
        }
        this.drawOverlay();
        this.emit('time', this.status());
        this._loop();
      });
    }

    status() {
      const pos = this._locate(this.time);
      return {
        time: this.time,
        total: this.totalReady,
        playing: this.playing,
        waiting: this.waiting,
        allReady: this.allReady,
        readyCount: this.readyCount,
        cellCount: this.order.length,
        cell: pos ? pos.cell : null,
        stroke: pos ? pos.stroke : null,
        phase: pos ? pos.phase : 'idle',
      };
    }

    /** 时间 t 落在哪个字、哪一笔 */
    _locate(t) {
      let cell = null;
      for (const c of this.order) {
        if (!c.prepared) { if (c.error) continue; break; }
        if (t >= c.start && t < c.end) { cell = c; break; }
        if (t >= c.end) cell = c;
      }
      if (!cell) return null;
      const local = t - cell.start;
      let stroke = null;
      let phase = 'pause';
      for (const s of cell.prepared.strokes) {
        if (local >= s.start && local < s.start + s.duration) { stroke = s; phase = 'stroke'; break; }
        if (s.link && local >= s.link.start && local < s.link.start + s.link.duration) { stroke = s; phase = 'link'; break; }
      }
      return { cell, cellStart: cell.start, stroke, phase, local };
    }

    // ----- 绘制 -----
    _ctx(cv) {
      const ctx = cv.getContext('2d');
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      return ctx;
    }

    clearInk() {
      const ctx = this._ctx(this.ink);
      ctx.clearRect(0, 0, this.width, this.height);
    }

    redraw() {
      const t = this.time;
      this.clearInk();
      this._drawn.clear();
      this._inkState.clear();
      this.time = 0;
      this._advanceTo(t);
      this.drawOverlay();
    }

    /** 增量绘制到时间 t */
    _advanceTo(t) {
      const ctx = this._ctx(this.ink);
      let cursor = null;
      for (const c of this.order) {
        if (!c.prepared) { if (c.error) continue; break; }
        if (c.start > t) break;
        const local = Math.min(t, c.end) - c.start;
        let drawn = this._drawn.get(c.index);
        if (!drawn) { drawn = {}; this._drawn.set(c.index, drawn); }
        let inkState = this._inkState.get(c.index);
        if (!inkState) { inkState = { ink: 1, phase: c.prepared.rand() * 6.28, speedBoost: 1 }; this._inkState.set(c.index, inkState); }

        ctx.save();
        ctx.translate(c.x, c.y);
        for (const s of c.prepared.strokes) {
          if (s.start > local) break;
          const d = drawn[s.index] || (drawn[s.index] = { stroke: 0, link: 0 });
          inkState.speedBoost = clamp((s.length / Math.max(0.05, s.duration - s.landing)) / (this.cell * 0.95), 0.6, 2.2);

          // 本笔
          const frac = clamp((local - s.start - s.landing) / Math.max(0.001, s.duration - s.landing), 0, 1);
          const target = local - s.start < s.landing ? 1 : Math.max(1, Math.round(frac * s.samples.length));
          if (target > d.stroke) {
            drawSamples(ctx, c.prepared, s.samples, d.stroke, target, inkState, s.radius, false);
            d.stroke = target;
          }
          if (frac < 1 || !s.link) {
            const p = s.samples[Math.max(0, d.stroke - 1)];
            cursor = { x: c.x + p.x, y: c.y + p.y, r: s.radius(p.w), lifted: false, done: frac >= 1 };
            if (frac >= 1 && !s.link) cursor.lifted = local - s.start - s.duration > 0.05;
          }
          // 牵丝
          if (s.link && local >= s.link.start) {
            const lf = clamp((local - s.link.start) / s.link.duration, 0, 1);
            const lt = Math.max(1, Math.round(lf * s.link.samples.length));
            if (lt > d.link) {
              drawSamples(ctx, c.prepared, s.link.samples, d.link, lt, inkState, s.radius, true);
              d.link = lt;
            }
            const p = s.link.samples[Math.max(0, d.link - 1)];
            cursor = { x: c.x + p.x, y: c.y + p.y, r: Math.max(1, this.cell * 0.01), lifted: false, done: lf >= 1 };
          }
        }
        ctx.restore();
      }
      this.time = t;
      this.cursor = cursor;
    }

    drawGrid() {
      const ctx = this._ctx(this.grid);
      ctx.clearRect(0, 0, this.width, this.height);
      if (!this.showGrid) return;
      const cell = this.cell;
      for (const c of this.cells) {
        if (c.type === 'break') continue;
        const x = c.x, y = c.y;
        ctx.save();
        ctx.strokeStyle = 'rgba(178, 60, 48, 0.55)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, cell - 1, cell - 1);
        ctx.strokeStyle = 'rgba(178, 60, 48, 0.28)';
        ctx.setLineDash([4, 5]);
        ctx.beginPath();
        ctx.moveTo(x + cell / 2, y); ctx.lineTo(x + cell / 2, y + cell);
        ctx.moveTo(x, y + cell / 2); ctx.lineTo(x + cell, y + cell / 2);
        ctx.moveTo(x, y); ctx.lineTo(x + cell, y + cell);
        ctx.moveTo(x + cell, y); ctx.lineTo(x, y + cell);
        ctx.stroke();
        ctx.restore();
      }
    }

    drawOverlay() {
      const ctx = this._ctx(this.overlay);
      ctx.clearRect(0, 0, this.width, this.height);
      const cell = this.cell;

      // 状态标记：生成中 / 失败
      for (const c of this.order) {
        if (c.glyph && !c.partial) continue;
        if (c.partial) {
          ctx.save();
          ctx.font = `${Math.round(cell * 0.07)}px system-ui, sans-serif`;
          ctx.textAlign = 'right';
          ctx.textBaseline = 'bottom';
          ctx.fillStyle = 'rgba(80,70,60,0.5)';
          ctx.fillText(`边生成边写 · 第 ${c.glyph.strokes.filter(Boolean).length} 笔`, c.x + cell - 6, c.y + cell - 5);
          ctx.restore();
          continue;
        }
        ctx.save();
        ctx.font = `${Math.round(cell * 0.09)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (c.error) {
          ctx.fillStyle = 'rgba(178,60,48,0.9)';
          ctx.fillText('生成失败 · 点击重试', c.x + cell / 2, c.y + cell / 2 - cell * 0.06);
          ctx.font = `${Math.round(cell * 0.32)}px "Noto Serif SC", "Songti SC", SimSun, serif`;
          ctx.fillStyle = 'rgba(178,60,48,0.25)';
          ctx.fillText(c.char, c.x + cell / 2, c.y + cell / 2 + cell * 0.1);
        } else {
          ctx.fillStyle = c.note ? 'rgba(178,60,48,0.75)' : 'rgba(80,70,60,0.55)';
          ctx.fillText(c.note || '研墨中…', c.x + cell / 2, c.y + cell / 2 - cell * 0.06);
          ctx.font = `${Math.round(cell * 0.32)}px "Noto Serif SC", "Songti SC", SimSun, serif`;
          ctx.fillStyle = 'rgba(80,70,60,0.12)';
          ctx.fillText(c.char, c.x + cell / 2, c.y + cell / 2 + cell * 0.1);
        }
        ctx.restore();
      }

      // 笔顺编号
      if (this.showNumbers) {
        ctx.save();
        ctx.font = `bold ${Math.max(10, Math.round(cell * 0.065))}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const c of this.order) {
          if (!c.prepared) continue;
          const drawn = this._drawn.get(c.index);
          if (!drawn) continue;
          for (const s of c.prepared.strokes) {
            if (!drawn[s.index] || drawn[s.index].stroke === 0) continue;
            const p = s.samples[0];
            const px = c.x + p.x - cell * 0.045, py = c.y + p.y - cell * 0.045;
            ctx.fillStyle = 'rgba(178,60,48,0.92)';
            ctx.beginPath();
            ctx.arc(px, py, cell * 0.04, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#fff';
            ctx.fillText(String(s.index + 1), px, py + 0.5);
          }
        }
        ctx.restore();
      }

      // 笔尖
      const cur = this.cursor;
      if (cur && (this.playing || this.time > 0) && !(this.time >= this.totalReady && this.allReady)) {
        ctx.save();
        const r = Math.max(2, cur.r);
        // 笔杆投影
        ctx.strokeStyle = cur.lifted ? 'rgba(60,50,40,0.35)' : 'rgba(60,50,40,0.6)';
        ctx.lineWidth = Math.max(2, cell * 0.018);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(cur.x + r * 0.6, cur.y - r * 0.6);
        ctx.lineTo(cur.x + cell * 0.18, cur.y - cell * 0.32);
        ctx.stroke();
        // 笔头
        ctx.fillStyle = cur.lifted ? 'rgba(40,36,34,0.45)' : 'rgba(40,36,34,0.85)';
        ctx.beginPath();
        ctx.moveTo(cur.x, cur.y);
        ctx.lineTo(cur.x + r * 1.4, cur.y - r * 0.4);
        ctx.lineTo(cur.x + cell * 0.09, cur.y - cell * 0.13);
        ctx.lineTo(cur.x + r * 0.2, cur.y - r * 1.4);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }

    /** 导出当前画面（格线 + 墨迹）为 PNG dataURL */
    exportPNG(paperColor) {
      const out = document.createElement('canvas');
      out.width = this.ink.width;
      out.height = this.ink.height;
      const ctx = out.getContext('2d');
      ctx.fillStyle = paperColor || '#f4ecd8';
      ctx.fillRect(0, 0, out.width, out.height);
      ctx.drawImage(this.grid, 0, 0);
      ctx.drawImage(this.ink, 0, 0);
      return out.toDataURL('image/png');
    }
  }

  global.Calligraphy = { Player, prepareGlyph, resample };
})(window);
