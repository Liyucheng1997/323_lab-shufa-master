/** 临帖：米字格里跟着范字写，本地即时打分，也可请 Claude 点评。 */
import * as F from './fonts.js';
import { getGlyph } from './glyphs.js';
import { strokeName, BOX, fromHalf } from './analyze.js';

export class Practice {
  constructor(canvas, host, ink) {
    this.c = canvas; this.host = host; this.ink = ink; this.x = canvas.getContext('2d');
    this.layer = document.createElement('canvas');
    this.strokes = []; this.ghost = true; this.cb = {};
    new ResizeObserver(() => this.active && this.resize()).observe(host);
    const pos = (e) => { const r = this.c.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
    canvas.addEventListener('pointerdown', (e) => {
      if (!this.glyph || e.button) return;
      e.preventDefault(); canvas.setPointerCapture(e.pointerId); this.stopDemo();
      this.cur = { pts: [], pen: e.pointerType === 'pen' }; this.strokes.push(this.cur); this.add(pos(e), e);
    });
    canvas.addEventListener('pointermove', (e) => { if (!this.cur) return; for (const q of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) this.add(pos(q), q); });
    const up = () => { if (!this.cur) return; this.taper(this.cur); if (this.cur.pts.length < 2) this.strokes.pop(); this.cur = null; this.redraw(); this.cb.stroke?.(); };
    canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  }
  async load(ch, style) {
    this.stopDemo(); this.strokes = []; this.glyph = null;
    const st = F.styleInfo(style), [conv] = st.form ? F.convert(ch, st.form) : [ch];
    const token = this.token = {};
    const res = F.resolve(style, conv, ch);
    if (!res) throw new Error(`字库里没有「${ch}」`);
    const g = await getGlyph(style, res);
    if (token !== this.token) return;
    this.glyph = g; this.style = style; this.ch = ch;
    // 笔的粗细随范字：取骨架半径的均值
    let rs = 0, rn = 0; for (const s of g.strokes) for (let i = 2; i < s.path.length; i += 4) { rs += s.path[i]; rn++; }
    this.bw = Math.min(0.09, Math.max(0.022, (rs / rn) * 1.75));
    this.names = g.strokes.map((s) => (s.ref >= 0 && g.medians ? strokeName(g.medians[s.ref]) : ''));
    this.resize(); this.cb.stroke?.();
  }
  resize() {
    const s = Math.max(200, Math.min(this.host.clientWidth - 28, this.host.clientHeight - 28, 720)), d = Math.min(2.5, devicePixelRatio || 1);
    this.c.style.width = this.c.style.height = s + 'px';
    this.S = this.c.width = this.c.height = this.layer.width = this.layer.height = Math.round(s * d);
    this.redraw();
  }
  // 坐标 0..1 对应整个格子；字形图幅正好铺满
  add([x, y], e) {
    const P = this.cur.pts, q = P[P.length - 1], t = e.timeStamp;
    if (!q) { P.push({ x, y, t, w: this.bw * 0.35 }); return; }
    const d = Math.hypot(x - q.x, y - q.y); if (d < 0.0018) return;
    const v = d / Math.max(1, t - q.t) * 1000;
    const want = this.cur.pen && e.pressure ? this.bw * (0.25 + e.pressure * 1.15) : (this.bw * 1.15) / (1 + v * 0.6);
    P.push({ x, y, t, w: q.w + (Math.min(this.bw * 1.4, want) - q.w) * Math.min(1, d * 26) });
    this.seg(this.layer.getContext('2d'), P, P.length - 1); this.paint();
  }
  taper(s) { const P = s.pts, n = Math.min(P.length - 1, 5); for (let i = 0; i < n; i++) P[P.length - 1 - i].w *= 0.35 + 0.65 * (i / n); }
  seg(x, P, i) {
    const a = P[i - 1], b = P[i], S = this.S, n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * S / 1.5));
    x.fillStyle = '#181514';
    for (let k = 1; k <= n; k++) { const u = k / n; x.beginPath(); x.ellipse((a.x + (b.x - a.x) * u) * S, (a.y + (b.y - a.y) * u) * S, (a.w + (b.w - a.w) * u) * S * 0.62, (a.w + (b.w - a.w) * u) * S * 0.46, -0.7, 0, 7); x.fill(); }
  }
  redraw() {
    if (!this.S) return;
    const x = this.layer.getContext('2d'); x.clearRect(0, 0, this.S, this.S);
    for (const s of this.strokes) for (let i = 1; i < s.pts.length; i++) this.seg(x, s.pts, i);
    this.paint();
  }
  grid(x, S) {
    x.fillStyle = '#f8f3e7'; x.fillRect(0, 0, S, S);
    x.strokeStyle = 'rgba(182,38,28,.62)'; x.lineWidth = S * 0.005; const m = S * 0.03; x.strokeRect(m, m, S - 2 * m, S - 2 * m);
    x.lineWidth = Math.max(1, S * 0.0018); x.setLineDash([S * 0.014, S * 0.011]); x.strokeStyle = 'rgba(182,38,28,.34)';
    x.beginPath(); x.moveTo(m, m); x.lineTo(S - m, S - m); x.moveTo(S - m, m); x.lineTo(m, S - m); x.moveTo(S / 2, m); x.lineTo(S / 2, S - m); x.moveTo(m, S / 2); x.lineTo(S - m, S / 2); x.stroke(); x.setLineDash([]);
  }
  model(x, S, now, color, alpha) { x.globalAlpha = alpha; x.drawImage(this.ink.render(this.glyph, S, { now, ink: color, rough: 0.05, dry: 0, wet: 0, tone: 1, load: [1, 1] }), 0, 0, S, S); x.globalAlpha = 1; }
  paint(demo) {
    const x = this.x, S = this.S; this.grid(x, S);
    if (!this.glyph) return;
    if (this.ghost) this.model(x, S, 1e4, [182, 38, 28], 0.17);
    x.drawImage(this.layer, 0, 0);
    if (demo !== undefined) { this.model(x, S, demo, [24, 21, 20], 0.92); return; }
    // 提示下一笔的走向
    const s = this.glyph.strokes[this.strokes.length - (this.cur ? 1 : 0)];
    if (this.ghost && s && !this.cur) {
      const P = s.path, n = P.length / 4; x.strokeStyle = 'rgba(182,38,28,.85)'; x.fillStyle = 'rgb(182,38,28)'; x.lineWidth = S * 0.006; x.lineCap = x.lineJoin = 'round';
      x.beginPath(); for (let i = 0; i < n; i++) x.lineTo(P[i * 4] * S, P[i * 4 + 1] * S); x.stroke();
      x.beginPath(); x.arc(P[0] * S, P[1] * S, S * 0.017, 0, 7); x.fill();
      x.fillStyle = '#fff'; x.font = `600 ${S * 0.021}px system-ui`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(String(this.strokes.length + 1), P[0] * S, P[1] * S + S * 0.001);
    }
  }
  demo() {
    if (!this.glyph) return; this.stopDemo();
    const t0 = performance.now(), g = this.glyph;
    const f = () => { const t = (performance.now() - t0) / 1000 * 0.8; this.paint(t); if (t < g.duration + 1) this.raf = requestAnimationFrame(f); else { this.raf = 0; this.paint(); } };
    this.raf = requestAnimationFrame(f);
  }
  stopDemo() { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; }
  undo() { this.strokes.pop(); this.redraw(); this.cb.stroke?.(); }
  clear() { this.stopDemo(); this.strokes = []; this.redraw(); this.cb.stroke?.(); }

  /** 本地打分：完整（范字骨架有没有写到）、准确（写的有没有跑出去）、笔顺 */
  score() {
    const g = this.glyph, U = this.strokes; if (!g || !U.length) return null;
    const pts = U.flatMap((s) => s.pts), tol = 0.036;
    let hit = 0, all = 0;
    for (const s of g.strokes) for (let i = 0; i < s.path.length; i += 4) { all++; const X = s.path[i], Y = s.path[i + 1]; if (pts.some((p) => Math.hypot(p.x - X, p.y - Y) < tol + s.path[i + 2] * 0.5)) hit++; }
    let inside = 0;
    for (const p of pts) { const i = Math.round(p.y * (g.n - 1)) * g.n + Math.round(p.x * (g.n - 1)); if (fromHalf(g.f1[i * 4]) / BOX > -0.022) inside++; }
    // 每一笔最像范字的第几笔、方向对不对
    let ord = 0, lastK = -1;
    for (const u of U) {
      const a = u.pts[0], b = u.pts[u.pts.length - 1]; let best = 9, bk = 0;
      g.strokes.forEach((s, k) => { const P = s.path, m = P.length - 4; const d = Math.hypot(P[0] - a.x, P[1] - a.y) + Math.hypot(P[m] - b.x, P[m + 1] - b.y); if (d < best) { best = d; bk = k; } });
      if (bk > lastK) ord++; lastK = Math.max(lastK, bk);
    }
    const full = hit / all, exact = inside / pts.length, order = (ord / U.length) * Math.min(1, U.length / g.strokes.length, g.strokes.length / U.length);
    return { full, exact, order, total: Math.round(100 * (full * 0.4 + exact * 0.4 + order * 0.2)), need: g.strokes.length, wrote: U.length };
  }
  /** 范字 | 习作 对照图（base64 PNG） */
  compare() {
    const S = 480, c = document.createElement('canvas'); c.width = S * 2; c.height = S; const x = c.getContext('2d');
    this.grid(x, S); this.model(x, S, 1e4, [24, 21, 20], 1);
    x.save(); x.translate(S, 0); this.grid(x, S); x.drawImage(this.layer, 0, 0, S, S); x.restore();
    return c.toDataURL('image/png').split(',')[1];
  }
}
