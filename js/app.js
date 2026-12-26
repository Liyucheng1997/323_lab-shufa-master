import * as F from './fonts.js';
import * as C from './claude.js';
import { Stage } from './stage.js';
import { Practice } from './practice.js';
import { STYLES, PAPERS, FORMATS, styleOf } from './catalog.js';
import { parseLines, resolveFormat } from './layout.js';
import { DEMOS } from './demos.js';
import { encode, decode, unpack } from './share.js';
import { setSound } from './sound.js';

const $ = (id) => document.getElementById(id);
const el = (t, p = {}, ...k) => { const e = Object.assign(document.createElement(t), p); e.append(...k); return e; };
const label = (id) => { const s = F.styleInfo(id); return s.script === s.name ? s.name : `${s.script}·${s.name}`; };
const rnd = () => Math.floor(Math.random() * 1000);

const saved = (() => { try { return JSON.parse(localStorage.getItem('moyun.prefs')) || {}; } catch { return {}; } })();
const S = { mode: 'exact', style: 'xingshu', paper: 'xuan', format: 'auto', sign: null, seal: null, exact: '山高月小\n水落石出', theme: '', ...saved, tab: 'write' };
if (!STYLES.some((s) => s.id === S.style)) S.style = 'xingshu';
const persist = () => localStorage.setItem('moyun.prefs', JSON.stringify({ mode: S.mode, style: S.style === 'custom' ? 'xingshu' : S.style, paper: S.paper, format: S.format, sign: S.sign, seal: S.seal, exact: S.exact, theme: S.theme }));

// ---------- 提示 ----------
let toastT;
function toast(m, ms = 3200) { if (!m) return; $('toast').textContent = m; $('toast').classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => $('toast').classList.remove('show'), ms); }

/** 干支纪年 + 时节，作默认落款（立春换岁按 2 月 4 日近似） */
export function season(d = new Date()) {
  const y = d.getFullYear() - (d.getMonth() < 1 || (d.getMonth() === 1 && d.getDate() < 4) ? 1 : 0);
  const gz = '甲乙丙丁戊己庚辛壬癸'[(y - 4) % 10] + '子丑寅卯辰巳午未申酉戌亥'[(y - 4) % 12];
  return `${gz}${'冬春春春夏夏夏秋秋秋冬冬'[d.getMonth()]}日`;
}
const defSign = () => (S.sign ?? season());
const defSeal = () => (S.seal ?? '墨韵');

// ---------- 舞台 ----------
let stage, practice;
try { stage = new Stage($('work'), $('easel')); } catch (e) { $('easel').textContent = e.message; throw e; }
window.moyun = { stage };

const ICON = { play: '<svg viewBox="0 0 24 24"><path d="M7 4.500l12 7.500-12 7.500z"/></svg>', pause: '<svg viewBox="0 0 24 24"><path d="M7 5h3v14H7zM14 5h3v14h-3z"/></svg>' };
function playState() { $('play').innerHTML = stage.playing ? ICON.pause : ICON.play; $('play').setAttribute('aria-label', stage.playing ? '暂停' : '播放'); }
let scrubbing = false;
stage.on('state', playState)
  .on('time', () => { if (!scrubbing) setRange($('scrub'), stage.total ? Math.min(1000, (stage.now / stage.total) * 1000) : 0); })
  .on('pen', ({ cell, down, stroke }) => {
    if (cell.sign) { caption('款', '落款，收束全篇', stage.work.sign); return; }
    const n = cell.strokes.length, name = down ? cell.names[stroke] : '';
    caption(cell.ch, cell.dir.note || F.styleInfo(cell.style).about, down ? `第 ${stroke + 1} 笔，共 ${n} 笔${name ? `　${name}` : ''}` : `共 ${n} 笔`);
  })
  .on('done', () => { const w = stage.work; caption('', w.why || '', [w.source, label(w.style)].filter(Boolean).join('　')); $('capChar').textContent = '成'; recordDone?.(); })
  .on('ready', ({ missing, substituted }) => {
    if (missing.length) toast(`字库里没有「${missing.join('')}」，已留空`);
    else if (substituted.length) toast(`「${[...new Set(substituted)].join('')}」在${F.styleInfo(stage.work.style).name}里没有，用相近书体代写`);
  });
function caption(ch, note, meta) { $('capChar').textContent = ch; $('capNote').textContent = note; $('capMeta').textContent = meta || ''; $('caption').classList.add('show'); }
function setRange(r, v) { r.value = v; const a = +r.min, b = +r.max; r.style.setProperty('--p', `${((r.value - a) / (b - a)) * 100}%`); }

// ---------- 选择器 ----------
function radio(box, items, get, set) {
  const paint = () => { for (const b of box.children) { const on = b.dataset.id === get(); b.setAttribute('aria-checked', on); b.tabIndex = on ? 0 : -1; } };
  for (const [id, node] of items) { node.dataset.id = id; node.setAttribute('role', 'radio'); node.onclick = () => { set(id); paint(); }; box.append(node); }
  box.onkeydown = (e) => { const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!d) return; e.preventDefault(); e.stopPropagation(); const k = [...box.children], n = k[(k.indexOf(document.activeElement) + d + k.length) % k.length]; n.focus(); n.click(); };
  paint(); return paint;
}
const sampleCss = STYLES.map((s) => `@font-face{font-family:"sample-${s.id}";src:url(fonts/${s.id}/sample.woff2)}`).join('');
document.head.append(el('style', { textContent: sampleCss }));

const paintStyles = radio($('styles'), STYLES.map((s) => { const g = el('span', { textContent: '永' }); g.style.fontFamily = `"sample-${s.id}"`; return [s.id, el('button', { title: s.about }, g, s.name)]; }), () => S.style, (id) => { S.style = id; about(); persist(); rewrite(); });
const paintPapers = radio($('papers'), PAPERS.map((p) => { const i = el('i'); i.style.background = `rgb(${p.base})`; i.style.setProperty('--ink', `rgb(${p.ink})`); return [p.id, el('button', {}, i, p.name)]; }), () => S.paper, (id) => { S.paper = id; persist(); if (stage.work) stage.repaper(id); });
const paintFormats = radio($('formats'), FORMATS.map((f) => [f.id, el('button', { textContent: f.name })]), () => S.format, (id) => { S.format = id; persist(); relayout(); });
function about() { $('styleAbout').textContent = `${label(S.style)}　${F.styleInfo(S.style).about}`; }

// ---------- 书写 ----------
let ctrl = null;
/** 用当前设置写已有的正文；换书体、幅式时沿用 Claude 的逐字安排 */
function begin(work, opts) { if (recordDone) { stage.big = stage.backdrop = false; recordDone(); } stage.load({ style: S.style, paper: S.paper, format: S.format, sign: defSign(), seal: defSeal(), ...work }, { seed: rnd(), ...opts }); syncHash(false); }
function rewrite() { if (stage.work) begin({ ...keep(), style: S.style, dry: null, wet: null }); }
function relayout() { if (!stage.work) return; const done = stage.now >= stage.total; begin({ ...keep(), format: S.format, sign: defSign(), seal: defSeal() }); if (done) finishSoon(); }
const keep = () => { const { text, source, why, tone, tempo, dry, wet, sign, seal, style, format, paper } = stage.work; return { text, source, why, tone, tempo, dry, wet, sign, seal, style, format, paper, dirs: stage.cells.filter((c) => !c.sign).map((c) => (c.directed || c.dir.note ? c.dir : null)) }; };
function finishSoon() { const g = stage.gen, f = () => { if (g !== stage.gen) return; if (stage.known) { stage.seek(stage.total + 1); stage.pause(); } else requestAnimationFrame(f); }; f(); }

async function go() {
  if (ctrl) { ctrl.abort(); return; }
  const text = $('text').value.trim();
  if (!text) { $('text').focus(); return; }
  const themed = S.mode === 'theme';
  if (themed && !C.hasKey()) { openKey(go); return; }
  const lines = parseLines(text);
  if (!themed && !lines.length) { toast('没有可写的汉字'); return; }
  if (lines.flat().length > 120) { toast('一幅最多写 120 个字'); return; }
  scrollStage();
  if (!themed) begin({ text });
  if (!C.hasKey()) { $('hint').textContent = '现在是自动章法。填入 Claude API 后，由 Claude 按句意安排每个字。'; return; }

  ctrl = new AbortController(); const my = ctrl;
  busy(true);
  let ready = !themed, gen = stage.gen;
  if (themed) { stage.pause(); $('think').hidden = false; }
  else $('hint').textContent = 'Claude 正在看这句话，安排会陆续落到还没写的字上。';
  const alive = () => my === ctrl && gen === stage.gen;
  // 命题时按 Claude 的正文校对行序，丢行或多行都不至于错位
  let seq = lines.flat(), at = 0;
  try {
    const r = await C.direct({ mode: S.mode, text, theme: text, mood: $('mood').value.trim(), style: S.style, paper: S.paper, format: themed ? 'auto' : resolveFormat(lines, S.format) === 'poem' ? 'square' : resolveFormat(lines, S.format), today: season() + `（公历 ${new Date().getMonth() + 1} 月 ${new Date().getDate()} 日）`, name: '' }, {
      signal: my.signal,
      onPlan: (p) => {
        if (my !== ctrl) return;
        const n = (v, a, b, d) => (Number.isFinite(v) ? Math.min(b, Math.max(a, v)) : d);
        const params = { tone: n(p.tone, 0.5, 1, 0.95), dry: n(p.dry, 0, 1, null), wet: n(p.wet, 0, 1, null), tempo: n(p.tempo, 0.6, 1.6, 1), why: String(p.why || ''), source: String(p.source || '') };
        if (themed) {
          const body = String(p.text || ''); seq = parseLines(body).flat();
          if (!seq.length) throw new Error('Claude 没有给出正文，请换个说法再试。');
          if (STYLES.some((s) => s.id === p.style)) S.style = p.style;
          if (PAPERS.some((s) => s.id === p.paper)) S.paper = p.paper;
          S.format = FORMATS.some((s) => s.id === p.format) ? p.format : 'auto';
          paintStyles(); paintPapers(); paintFormats(); about();
          begin({ ...params, text: body, sign: S.sign ?? String(p.sign || season()).slice(0, 16), seal: S.seal ?? (String(p.seal || '').slice(0, 4) || '墨韵') });
          gen = stage.gen; $('think').hidden = true; ready = true;
          $('hint').textContent = params.why;
        } else if (alive()) { stage.tune(params); $('hint').textContent = params.why; }
      },
      onChar: (_, d) => {
        if (!ready || !alive()) return;
        let i = at; while (i < seq.length && seq[i] !== d.ch) i++;
        if (i >= seq.length) { if (at >= seq.length) return; i = at; }
        at = i + 1;
        const c = stage.cells[i];
        if (c && !c.started) stage.direct(i, d); else if (c) { c.dir.note = d.note; c.later = d; }
      },
    });
    $('hint').textContent = `${stage.work?.why ? stage.work.why + '\n' : ''}`;
    meter(r); if (alive()) syncHash(true);
  } catch (e) {
    const m = C.explain(e); if (m) { toast(m, 6000); $('hint').textContent = m; } else $('hint').textContent = '';
    if (e.status === 401) openKey();
    if (!themed || ready) {/* 已经在写，按自动章法写完 */} else if (stage.L) stage.play();
  } finally { if (ctrl === my) { ctrl = null; busy(false); $('think').hidden = true; } }
}
function meter(r) { $('hint').append(el('span', { textContent: `Opus 5.6 用时 ${(r.ms / 1000).toFixed(1)} 秒，约 $${r.cost.toFixed(3)}` })); }
function busy(b) { $('go').textContent = b ? '停下' : '挥毫'; $('go').classList.toggle('busy', b); }
function scrollStage() { if (innerWidth <= 900) scrollTo({ top: 0, behavior: 'smooth' }); }

$('go').onclick = go;
$('text').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); go(); } });
const grow = () => { const t = $('text'); t.style.height = 'auto'; t.style.height = Math.min(220, t.scrollHeight + 2) + 'px'; };
$('text').addEventListener('input', () => { S[S.mode] = $('text').value; persist(); grow(); });
function setMode(m) {
  S.mode = m; persist();
  for (const b of $('mode').children) b.setAttribute('aria-checked', b.dataset.mode === m);
  $('text').value = S[m]; $('mood').hidden = m === 'theme';
  $('text').placeholder = m === 'theme' ? '雪夜访友不遇\n给父亲六十岁生日' : '写下要写的字，换行即换列';
  $('hint').textContent = m === 'theme' ? 'Claude 来想写什么、用什么体、什么纸。' : '';
  grow();
}
for (const b of $('mode').children) b.onclick = () => setMode(b.dataset.mode);

for (const k of ['sign', 'seal']) {
  $(k).value = S[k] ?? ''; $(k).placeholder = k === 'sign' ? season() : '墨韵';
  let t; $(k).addEventListener('input', () => { S[k] = $(k).value.trim() || null; persist(); clearTimeout(t); t = setTimeout(relayout, 700); });
}
const inks = [...document.querySelectorAll('[data-ink]')];
for (const r of inks) { setRange(r, 0); r.addEventListener('input', () => { setRange(r, r.value); stage.user[r.dataset.ink] = +r.value; $('resetInk').hidden = inks.every((x) => +x.value === 0); stage.invalidate(); }); }
$('resetInk').onclick = () => { for (const r of inks) { setRange(r, 0); stage.user[r.dataset.ink] = 0; } $('resetInk').hidden = true; stage.invalidate(); };

$('fontBtn').onclick = () => $('fontFile').click();
$('fontFile').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { await F.useCustomFont(f); S.style = 'custom'; paintStyles(); about(); rewrite(); toast(`已换用「${F.custom.name}」，字库只在本机读取`); } catch { toast('这个文件不是可用的字体'); }
};

for (const d of DEMOS) {
  const w = { ...d, dirs: d.dirs.map(unpack) };
  $('demos').append(el('button', { onclick: () => showDemo(w) }, el('b', { textContent: parseLines(d.text).map((l) => l.join('')).join('　') }), el('small', { textContent: `${styleOf(d.style).name}　${d.source || '自撰'}` })));
}
function showDemo(w) {
  ctrl?.abort();
  S.style = w.style; S.paper = w.paper; S.format = w.format; paintStyles(); paintPapers(); paintFormats(); about();
  S.exact = w.text; setMode('exact');
  scrollStage(); begin(w);
}

// ---------- 播放条 ----------
$('play').onclick = () => (stage.playing ? stage.pause() : stage.play());
$('step').onclick = () => stage.step();
$('scrub').addEventListener('pointerdown', () => { scrubbing = true; });
$('scrub').addEventListener('input', () => { setRange($('scrub'), $('scrub').value); if (stage.total) { stage.pause(); stage.seek(($('scrub').value / 1000) * stage.total); } });
addEventListener('pointerup', () => { scrubbing = false; });
const SPEEDS = [1, 1.5, 2.5, 0.5];
$('speed').onclick = () => { stage.speed = SPEEDS[(SPEEDS.indexOf(stage.speed) + 1) % SPEEDS.length]; $('speed').textContent = `${stage.speed}×`; };
$('sound').onclick = () => { const v = $('sound').getAttribute('aria-pressed') !== 'true'; $('sound').setAttribute('aria-pressed', v); setSound(v); };
const full = () => { const s = document.querySelector('.stage'); document.fullscreenElement ? document.exitFullscreen() : s.requestFullscreen?.(); };
$('full').onclick = full;
$('work').onclick = (e) => { const c = stage.cellAt(e.clientX, e.clientY); if (c?.glyph) { stage.seek(c.start + 0.001); stage.play(); } };
addEventListener('keydown', (e) => {
  if (e.target.closest('input,textarea,dialog') || S.tab !== 'write' || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === 'Space' && e.target.tagName !== 'BUTTON') { e.preventDefault(); $('play').click(); }
  else if (e.key === 'ArrowRight') stage.step();
  else if (e.key === 'r') stage.replay();
  else if (e.key === 'f') full();
});

// ---------- 保存与分享 ----------
const menu = $('saveMenu');
$('saveBtn').onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; };
addEventListener('click', () => { menu.hidden = true; });
addEventListener('keydown', (e) => { if (e.key === 'Escape') menu.hidden = true; });
const fname = (ext) => `墨韵-${parseLines(stage.work.text).flat().slice(0, 10).join('')}.${ext}`;
const download = (blob, name) => { const u = URL.createObjectURL(blob); el('a', { href: u, download: name }).click(); setTimeout(() => URL.revokeObjectURL(u), 2e4); };
let recordDone = null;
menu.onclick = async (e) => {
  const k = e.target.dataset.save; if (!k || !stage.work) return;
  if (k === 'png') { if (!stage.known) { toast('字还没准备好，稍等一下'); return; } download(await stage.exportPNG(), fname('png')); }
  if (k === 'link') { await syncHash(true); try { await navigator.clipboard.writeText(location.href); toast('链接已复制，对方打开就能看到这幅字写出来'); } catch { toast('链接在地址栏里，手动复制即可'); } }
  if (k === 'video') record();
};
function record() {
  if (recordDone) { toast('正在录制'); return; }
  const type = ['video/mp4;codecs=avc1.640028', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find((t) => window.MediaRecorder?.isTypeSupported(t));
  if (!type) { toast('这个浏览器不支持录制，换 Chrome 或 Edge 试试'); return; }
  stage.enlarge(1600);
  const rec = new MediaRecorder(stage.canvas.captureStream(60), { mimeType: type, videoBitsPerSecond: 12e6 }), parts = [];
  rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
  rec.onstop = () => download(new Blob(parts, { type }), fname(type.includes('mp4') ? 'mp4' : 'webm'));
  stage.replay(); rec.start(500);
  toast('开始录制，写完自动保存。请让这个标签页留在前台');
  recordDone = () => { recordDone = null; setTimeout(() => { rec.stop(); stage.enlarge(0); toast('视频已保存'); }, 1500); };
}
async function syncHash(on) {
  if (!on) { if (location.hash) history.replaceState(null, '', location.pathname + location.search); return; }
  if (stage.work.style === 'custom') return;
  const g = stage.gen, h = await encode(stage.work, stage.cells.map((c) => (c.later ? { ...c, dir: c.later } : c)));
  if (g === stage.gen) history.replaceState(null, '', `#w=${h}`);
}

// ---------- 密钥 ----------
let after = null;
function keyState() { $('keyBtn').classList.toggle('on', C.hasKey()); $('keyText').textContent = C.hasKey() ? 'Opus 5.6 已就绪' : innerWidth < 480 ? '填入 API' : '填入 Claude API'; $('keyBtn').title = C.keyHint(); }
function openKey(then) { after = typeof then === 'function' ? then : null; $('keyInput').value = ''; $('keyInput').placeholder = C.keyHint() || 'sk-ant-…'; $('keyErr').textContent = ''; $('keyKeep').checked = C.remembered(); $('keyDel').hidden = !C.hasKey(); $('keyDlg').showModal(); $('keyInput').focus(); }
$('keyBtn').onclick = () => openKey();
$('keyNo').onclick = () => $('keyDlg').close();
$('keyDel').onclick = () => { C.setKey(''); keyState(); $('keyDlg').close(); toast('密钥已从这台设备移除'); };
$('keyDlg').querySelector('form').onsubmit = async (e) => {
  e.preventDefault();
  const k = $('keyInput').value.trim();
  if (!k) { $('keyErr').textContent = '请粘贴以 sk-ant- 开头的密钥。'; return; }
  $('keyOk').disabled = true; $('keyOk').textContent = '验证中…'; $('keyErr').textContent = '';
  try { await C.verify(k); C.setKey(k, $('keyKeep').checked); keyState(); $('keyDlg').close(); toast('Claude Opus 5.6 已就绪'); after?.(); }
  catch (err) { $('keyErr').textContent = C.explain(err); }
  finally { $('keyOk').disabled = false; $('keyOk').textContent = '保存'; }
};

// ---------- 临帖 ----------
const P = { ch: '永', style: 'yankai' };
let askCtrl = null;
practice = new Practice($('copy'), $('desk'), stage.ink);
window.moyun.practice = practice;
practice.cb.stroke = () => {
  const n = practice.strokes.length, g = practice.glyph;
  $('order').replaceChildren(...(g ? g.strokes.map((_, i) => el('li', { textContent: practice.names[i] || '笔画', className: i < n ? 'ok' : i === n ? 'now' : '' })) : []));
  const s = practice.score(), box = $('score');
  $('ask').disabled = !(s && n >= Math.min(2, s.need)) || !!askCtrl;
  if (!s || n < s.need) { box.replaceChildren(el('p', { className: 'hint', textContent: g ? `${n ? `还有 ${g.strokes.length - n} 笔` : '照着红色的引导一笔一笔写'}，写完这里会有分数。` : '' })); return; }
  const row = (a, v) => { const i = el('i'); i.style.width = `${Math.round(v * 100)}%`; return [el('dt', { textContent: a }), el('dd', { className: 'm' }, i), el('dd', { textContent: Math.round(v * 100) })]; };
  box.replaceChildren(el('div', { className: 'big' }, el('b', { textContent: s.total }), s.total >= 85 ? '很像了' : s.total >= 65 ? '有样子了' : '再写一遍'), el('dl', {}, ...row('完整', s.full), ...row('准确', s.exact), ...row('笔顺', s.order)));
};
async function openChar(ch) {
  P.ch = ch; askCtrl?.abort(); $('critic').textContent = '';
  for (const b of $('copyChars').children) b.setAttribute('aria-pressed', b.textContent === ch);
  try { await practice.load(ch, P.style); } catch (e) { toast(e.message); }
}
function copyChars() {
  const cs = [...new Set([...$('copyText').value].filter(F.isHan))].slice(0, 14);
  $('copyChars').replaceChildren(...cs.map((c) => el('button', { textContent: c, onclick: () => openChar(c) })));
  if (cs.length) openChar(cs.includes(P.ch) ? P.ch : cs[0]);
}
$('copyText').addEventListener('input', (e) => { if (!e.isComposing) copyChars(); });
$('copyText').addEventListener('compositionend', copyChars);
radio($('copyStyles'), STYLES.filter((s) => s.mode === 'ref').map((s) => [s.id, el('button', { textContent: s.name })]), () => P.style, (id) => { P.style = id; openChar(P.ch); });
$('demo').onclick = () => practice.demo(); $('undo').onclick = () => practice.undo();
$('clear').onclick = () => { askCtrl?.abort(); $('critic').textContent = ''; practice.clear(); };
$('ghost').onchange = (e) => { practice.ghost = e.target.checked; practice.redraw(); };
$('ask').onclick = async () => {
  if (!C.hasKey()) { openKey(() => $('ask').click()); return; }
  const s = practice.score(), out = $('critic'); askCtrl = new AbortController(); const my = askCtrl;
  $('ask').disabled = true; $('ask').textContent = '老师在看…'; out.textContent = '';
  try {
    await C.critique({ image: practice.compare(), ch: practice.glyph.char, style: F.styleInfo(P.style).name, facts: `应写 ${s.need} 笔，实写 ${s.wrote} 笔；覆盖范字 ${Math.round(s.full * 100)}%，落在范字之内 ${Math.round(s.exact * 100)}%` }, {
      signal: my.signal,
      onText: (t) => { if (my !== askCtrl) return; const m = t.match(/^\s*(\d{1,3})\s*\n+([\s\S]*)/); if (m) out.replaceChildren(el('b', { textContent: `老师给 ${m[1]} 分` }), m[2].trim()); },
    });
  } catch (e) { const m = C.explain(e); if (m) out.textContent = m; }
  finally { if (my === askCtrl) askCtrl = null; $('ask').textContent = '请 Claude 点评'; practice.cb.stroke(); }
};

// ---------- 页签 ----------
for (const b of $('tabs').children) b.onclick = () => {
  S.tab = b.dataset.tab; $('app').dataset.tab = S.tab;
  for (const x of $('tabs').children) x.setAttribute('aria-selected', x === b);
  practice.active = S.tab === 'copy';
  if (practice.active) { stage.pause(); if (!practice.glyph) copyChars(); else practice.resize(); } else { practice.stopDemo(); stage.resize(); }
};

// ---------- 启动 ----------
(async () => {
  keyState(); setMode(S.mode); playState();
  try { await F.loadIndex(); } catch (e) { toast(e.message + '，请刷新重试', 8000); return; }
  about();
  const m = location.hash.match(/^#w=(.+)/);
  if (m) {
    try { const w = await decode(m[1]); showDemo({ ...w, style: styleOf(w.style).id }); await syncHash(true); window.ready = true; return; } catch { toast('链接里的作品读不出来，先看一幅示例'); }
  }
  const mine = saved.exact, mode = S.mode;
  showDemo({ ...DEMOS[0], dirs: DEMOS[0].dirs.map(unpack) });
  if (mine || mode === 'theme') { if (mine) S.exact = mine; setMode(mode); }
  window.ready = true;
})();
