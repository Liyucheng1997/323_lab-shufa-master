/**
 * 舞台：一幅作品的数据、时间轴与绘制。
 *
 * 时间轴按字排布；每个字的书写数据是边写边解析的，Claude 的安排也可以在书写途中到达，
 * 只影响还没动笔的字。画面 = 纸（缓存）+ 已干的字（缓存）+ 正在写和刚写完的字（实时）。
 */
import * as F from './fonts.js';
import { getGlyph } from './glyphs.js';
import { Ink } from './ink.js';
import { BOX, strokeName } from './analyze.js';
import { layout, parseLines } from './layout.js';
import { paperOf } from './catalog.js';
import { drawSheet, makeSeal, rng, hash } from './paper.js';
import { drawBrush } from './brush.js';
import { brushSound, thud } from './sound.js';

const DRY_TIME = 3.2; // 写完多久后视为墨干，转入缓存
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** 没有 Claude 时的自动章法：蘸墨起伏 + 按书体收放 */
export function localDirection(chars, script, seed) {
  const r = rng(hash(chars.join('') + seed));
  const loose = { 篆书: 0.15, 隶书: 0.2, 楷书: 0.3, 行书: 0.8, 草书: 1.15 }[script] ?? 0.4;
  let ink = 96, left = 3 + Math.floor(r() * 3);
  let tilt = 0;
  return chars.map(() => {
    if (left-- <= 0) { ink = 92 + r() * 6; left = 3 + Math.floor(r() * 4); }
    const a = ink; ink = Math.max(30, ink - 9 - r() * 9);
    tilt = -tilt * 0.5 + (r() - 0.5) * 5 * loose;
    return { size: 1 + (r() - 0.5) * 0.26 * loose, x: (r() - 0.5) * 7 * loose, y: (r() - 0.5) * 4 * loose, rot: tilt, w: (r() - 0.5) * 2 * loose, ink: [a, ink], pace: 1 + (r() - 0.5) * 0.3, lead: 0, note: '' };
  });
}

export class Stage {
  constructor(canvas, host) {
    this.canvas = canvas; this.host = host; this.x = canvas.getContext('2d');
    this.ink = new Ink();
    this.ink.onrestore = () => this.invalidate();
    this.work = null; this.cells = []; this.now = 0; this.playing = false; this.speed = 1; this.showBrush = true;
    this.listeners = {}; this.gen = 0;
    this.paperC = document.createElement('canvas'); this.dryC = document.createElement('canvas');
    this.user = { weight: 0, dry: 0, tone: 0, wet: 0 };
    new ResizeObserver(() => this.resize()).observe(host);
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }
  on(k, f) { this.listeners[k] = f; return this; }
  emit(k, v) { this.listeners[k]?.(v); }

  /** 载入一幅作品并从头书写。dir: 每字安排（可空） */
  load(work, { play = true, seed = 0 } = {}) {
    const gen = ++this.gen;
    const st = F.styleInfo(work.style);
    const lines = parseLines(work.text);
    this.work = { tone: 0.95, dry: null, wet: null, tempo: 1, ...work, seed };
    const L = this.L = layout(lines, { format: work.format, script: st.script, sign: work.sign, seal: work.seal });
    const orig = L.cells.map((c) => c.ch);
    // 换列处断开再转换，避免跨行误认成词
    let conv = [];
    const byLine = lines.map((l) => (st.form ? F.convert(l.join(''), st.form) : l));
    conv = byLine.flat();
    const dirs = localDirection(orig, st.script, seed);
    this.cells = L.cells.map((c, i) => ({ ...c, i, ch: conv[i], orig: orig[i], size: 1, dir: { ...dirs[i], ...(work.dirs?.[i] || {}) }, style: work.style, seed: (hash(orig[i] + i) % 997) / 10 + seed }));
    const signConv = F.convert(L.signs.map((s) => s.ch).join(''), 't');
    const signStyle = ['xiaozhuan', 'hanli', 'yankai', 'weibei', 'zhengkai', 'bangshu', 'custom'].includes(work.style) ? 'xingkai' : 'xingshu';
    L.signs.forEach((s, k) => {
      if (!F.isHan(s.ch)) return;
      this.cells.push({ x: s.x, y: s.y, ch: signStyle === 'xingkai' ? s.ch : signConv[k], orig: s.ch, size: s.size, sign: true, i: this.cells.length, style: signStyle, seed: k * 3.7 + seed,
        dir: { size: 1.02, x: 0, y: 0, rot: 0, w: 1.6, ink: [92 - k * 3, 88 - k * 3], pace: 1.35, lead: 0, note: '' } });
    });
    this.seal = null; this.sealHit = false;
    if (L.sealBox) {
      const chars = [...work.seal].filter(F.isHan).slice(0, 4);
      makeSeal(chars, 320, this.work.paper === 'gold' ? 'rgb(232,190,104)' : 'rgb(182,38,28)').then((c) => { if (gen === this.gen) { this.seal = c; this.dirty = true; } }).catch(() => {});
    }
    this.now = 0; this.playing = play; this.lastInfo = '';
    this.schedule();
    this.resize(true);
    this.prepare(gen);
    this.emit('load', this.work);
    this.emit('state');
  }

  async prepare(gen) {
    // 先保证第一个字最快出来，其余并行
    const one = async (c) => {
      const res = F.resolve(c.style, c.ch, c.orig);
      if (!res) { c.skip = true; c.missing = true; }
      else {
        try {
          const g = await getGlyph(c.style, res);
          if (gen !== this.gen) return;
          c.res = res; c.glyph = g; c.dur = g.duration; c.strokes = g.strokes;
          c.names = g.strokes.map((s) => (s.ref >= 0 && g.medians ? strokeName(g.medians[s.ref]) : ''));
        } catch (e) { if (gen !== this.gen) return; c.skip = true; c.missing = true; c.err = e.message; }
      }
      if (gen !== this.gen) return;
      this.schedule(); this.dirty = true;
    };
    const q = this.cells.slice();
    const work = async () => { while (q.length && gen === this.gen) await one(q.shift()); };
    await Promise.all(Array.from({ length: 6 }, work));
    if (gen !== this.gen) return;
    const miss = this.cells.filter((c) => c.missing && !c.sign).map((c) => c.orig);
    const sub = this.cells.filter((c) => c.res && !c.res.exact && !c.sign).map((c) => c.orig);
    this.emit('ready', { missing: miss, substituted: sub });
  }

  /** Claude 的安排逐字到达；已动笔的字不再改 */
  direct(i, d) {
    const c = this.cells[i];
    if (!c || c.sign) return;
    c.dir = { ...c.dir, ...d };
    c.final = null; c.directed = true;
    this.schedule();
    this.dirty = true;
  }
  /** 整体笔墨参数 */
  repaper(id) {
    const gold = (v) => v === 'gold', flip = gold(this.work.paper) !== gold(id);
    this.work.paper = id; this.resize(true);
    if (flip && this.L.sealBox) makeSeal([...this.work.seal].filter(F.isHan).slice(0, 4), 320, gold(id) ? 'rgb(232,190,104)' : 'rgb(182,38,28)').then((c) => { this.seal = c; this.dirty = true; }).catch(() => {});
  }
  tune(p) { Object.assign(this.work, p); this.invalidate(); this.schedule(); }

  schedule() {
    let t = 0.25, known = true;
    let prev = null;
    for (const c of this.cells) {
      if (c.skip) { c.start = c.end = t; continue; }
      const dip = prev && c.dir.ink[0] - prev.dir.ink[1] > 18;
      if (prev) t += (c.sign && !prev.sign ? 0.7 : dip ? 0.75 : 0.26) / this.work.tempo;
      c.rate = this.work.tempo * c.dir.pace;
      if (c.started) { t = Math.max(t, c.start); } // 已动笔的字不挪动
      c.start = t;
      if (!c.glyph) { known = false; c.end = Infinity; t += 2.5; } else { t += c.dur / c.rate; c.end = t; }
      prev = c;
    }
    this.known = known;
    this.sealAt = t + 0.55;
    this.total = this.L?.sealBox ? this.sealAt + 0.5 : t + 0.2;
  }

  fit() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    const pad = Math.min(w, h) < 500 ? 14 : 34, m = 0.34; // m: 装裱留边
    const u = Math.max(8, Math.min((w - pad * 2) / (this.L.W + m * 2), (h - pad * 2) / (this.L.H + m * 2), 340));
    return { u, m };
  }
  resize(force) {
    if (!this.L || !this.host.clientWidth || this.big) return;
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const { u, m } = this.fit();
    const W = Math.round((this.L.W + m * 2) * u), H = Math.round((this.L.H + m * 2) * u);
    if (!force && this.u === u * dpr && this.canvas.width === Math.round(W * dpr)) return;
    this.canvas.style.width = W + 'px'; this.canvas.style.height = H + 'px';
    this.setScale(u * dpr, m, Math.round(W * dpr), Math.round(H * dpr), dpr);
  }
  setScale(u, m, W, H, dpr) {
    this.u = u; this.m = m;
    for (const c of [this.canvas, this.paperC, this.dryC]) { c.width = W; c.height = H; }
    this.drawPaper(dpr); this.invalidate();
  }
  drawPaper(dpr) {
    const x = this.paperC.getContext('2d'), u = this.u, p = paperOf(this.work.paper);
    x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, this.paperC.width, this.paperC.height);
    if (this.backdrop) { x.fillStyle = p.mode ? '#2a2927' : '#e9e6df'; x.fillRect(0, 0, this.paperC.width, this.paperC.height); } // 视频没有透明通道
    x.translate(this.m * u, this.m * u);
    for (const s of this.L.sheets) {
      const e = 0.13, ev = this.L.fmt === 'scroll' || this.L.fmt === 'couplet' ? 0.3 : 0.13;
      x.save(); x.shadowColor = 'rgba(40,28,12,.22)'; x.shadowBlur = u * 0.16; x.shadowOffsetY = u * 0.05;
      x.fillStyle = p.mode ? '#3b3a37' : p.flecks ? '#efe2c6' : '#ddd5c2'; // 绫边
      x.fillRect((s.x - e) * u, (s.y - ev) * u, (s.w + e * 2) * u, (s.h + ev * 2) * u); x.restore();
      drawSheet(x, p, s, u, dpr);
      x.strokeStyle = 'rgba(80,60,30,.16)'; x.lineWidth = 1; x.strokeRect(s.x * u + 0.5, s.y * u + 0.5, s.w * u - 1, s.h * u - 1);
    }
  }
  invalidate() { for (const c of this.cells) { c.final = null; c.baked = false; } this.rebake = true; this.dirty = true; }

  inkOpts(c, now) {
    const w = this.work, st = F.styleInfo(c.style).render, p = paperOf(w.paper), us = this.user;
    const lead = c.dir.lead ? (c.strokes || []).findIndex((s) => s.ref === c.dir.lead - 1) : -1;
    return {
      now, seed: c.seed, ink: p.ink, mode: p.mode, lead,
      weight: st.weight + c.dir.w * 0.0035 + us.weight * 0.012,
      rough: st.rough, dry: clamp((w.dry ?? st.dry) + us.dry * 0.5, 0, 1), wet: clamp((w.wet ?? st.wet) + us.wet * 0.5, 0, 1),
      tone: clamp(w.tone + us.tone * 0.35, 0.25, 1), load: [c.dir.ink[0] / 100, c.dir.ink[1] / 100],
    };
  }
  place(c) { // 字在画布上的位置（像素）
    const u = this.u, k = c.sign ? c.size : 1;
    return { X: (this.m + c.x + (c.dir.x / 100) * k) * u, Y: (this.m + c.y + (c.dir.y / 100) * k) * u, S: u * c.size * c.dir.size * BOX * (c.sign ? 1 : 0.93), R: (c.dir.rot * Math.PI) / 180 };
  }
  blit(x, img, p) { x.save(); x.translate(p.X, p.Y); x.rotate(p.R); x.drawImage(img, -p.S / 2, -p.S / 2, p.S, p.S); x.restore(); }

  finalOf(c) {
    if (!c.final) {
      const p = this.place(c), src = this.ink.render(c.glyph, p.S, this.inkOpts(c, 1e4));
      c.final = document.createElement('canvas'); c.final.width = src.width; c.final.height = src.height;
      c.final.getContext('2d').drawImage(src, 0, 0);
    }
    return c.final;
  }

  draw(t = this.now, { brush = this.showBrush && this.playing } = {}) {
    if (!this.L || this.ink.lost) return;
    const x = this.x, dx = this.dryC.getContext('2d');
    if (this.rebake) { dx.clearRect(0, 0, this.dryC.width, this.dryC.height); for (const c of this.cells) c.baked = false; this.rebake = false; }
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, this.canvas.width, this.canvas.height);
    x.drawImage(this.paperC, 0, 0);
    const live = [];
    for (const c of this.cells) {
      if (!c.glyph || t <= c.start) continue;
      const g = (t - c.start) * c.rate;
      if (g > c.dur + DRY_TIME) { if (!c.baked) { this.blit(dx, this.finalOf(c), this.place(c)); c.baked = true; } }
      else live.push([c, g]);
    }
    x.drawImage(this.dryC, 0, 0);
    for (const [c, g] of live) { const p = this.place(c); this.blit(x, this.ink.render(c.glyph, p.S, this.inkOpts(c, g)), p); }
    if (this.seal && t > this.sealAt) this.drawSeal(x, clamp((t - this.sealAt) / 0.22, 0, 1));
    if (brush) this.drawPen(x, t);
  }
  drawSeal(x, k) {
    const b = this.L.sealBox, u = this.u, s = 1 + 0.28 * (1 - k) ** 2;
    x.save(); x.translate((b.x + this.m) * u, (b.y + this.m) * u); x.scale(s, s); x.rotate(-0.012); x.globalAlpha = 0.25 + 0.7 * k;
    x.drawImage(this.seal, (-b.w / 2) * u, (-b.h / 2) * u, b.w * u, b.h * u); x.restore();
  }

  /** 笔尖此刻在哪（字内路径 + 空中移动） */
  pen(t) {
    let last = null, next = null, ahead = null;
    for (const c of this.cells) {
      if (!c.glyph) continue;
      const place = this.place(c), cos = Math.cos(place.R), sin = Math.sin(place.R);
      const map = (px, py) => { const a = (px - 0.5) * place.S, b = (py - 0.5) * place.S; return [place.X + a * cos - b * sin, place.Y + a * sin + b * cos]; };
      const g = (t - c.start) * c.rate;
      for (const s of c.strokes) {
        const P = s.path, m = P.length / 4;
        if (g < s.t0) { ahead = c; next = [...map(P[0], P[1]), c.start + s.t0 / c.rate]; break; }
        if (g <= s.t1) {
          let i = 1; while (i < m - 1 && P[i * 4 + 3] < g) i++;
          const a = (i - 1) * 4, b = i * 4, k = clamp((g - P[a + 3]) / (P[b + 3] - P[a + 3] || 1), 0, 1);
          const [X, Y] = map(P[a] + (P[b] - P[a]) * k, P[a + 1] + (P[b + 1] - P[a + 1]) * k);
          const v = Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1]) * BOX / (P[b + 3] - P[a + 3] || 1);
          return { X, Y, down: true, cell: c, stroke: c.strokes.indexOf(s), press: clamp((P[a + 2] * BOX) / 0.075, 0.1, 1), dir: Math.sign(P[b] - P[a]) * Math.min(1, Math.abs(P[b] - P[a]) * 30), v, u: this.u * c.size };
        }
        last = [...map(P[(m - 1) * 4], P[(m - 1) * 4 + 1]), c.start + s.t1 / c.rate, c];
      }
      if (next) break;
    }
    if (!next && !last) return null;
    if (!next) return { X: last[0], Y: last[1], up: true, lift: clamp((t - last[2]) * 2.2, 0, 1), out: true, cell: last[3], u: this.u * last[3].size, gone: t - last[2] };
    if (!last) return { X: next[0], Y: next[1], up: true, lift: clamp((next[2] - t) * 4, 0, 1), u: this.u, cell: ahead };
    const span = next[2] - last[2] || 1, k = clamp((t - last[2]) / span, 0, 1), e = k * k * (3 - 2 * k);
    return { X: last[0] + (next[0] - last[0]) * e, Y: last[1] + (next[1] - last[1]) * e, up: true, lift: Math.sin(Math.PI * k) * clamp(span * 1.6, 0.12, 1), cell: last[3], u: this.u * last[3].size };
  }
  drawPen(x, t) {
    const p = this.pen(t); if (!p) return;
    const alpha = p.out ? clamp(1.1 - p.gone * 1.6, 0, 1) : clamp(t * 5, 0, 1);
    if (alpha > 0) drawBrush(x, p.X, p.Y, Math.max(p.u * 0.9, this.u * 0.5), { press: p.press ?? 0.2, lift: p.lift ?? 0, dir: p.dir ?? 0, alpha });
  }

  loop(ts) {
    requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, (ts - (this.ts || ts)) / 1000); this.ts = ts;
    if (!this.L) return;
    if (this.playing) {
      let t = this.now + dt * this.speed;
      // 前方的字还没解析好就停笔等一下
      const cur = this.cells.find((c) => !c.skip && !c.glyph);
      if (cur && t > cur.start) t = Math.max(this.now, cur.start);
      this.now = t;
      for (const c of this.cells) if (c.glyph && t > c.start) c.started = true;
      if (this.seal && !this.sealHit && t > this.sealAt) { this.sealHit = true; thud(); }
      const p = this.pen(t);
      brushSound(p?.down ? p.v * this.speed * this.work.tempo : 0, p?.press || 0);
      this.info(p);
      this.draw();
      if (this.known && t >= this.total + 0.3) { this.now = this.total + 0.3; this.playing = false; brushSound(0, 0); this.settle = 4; this.emit('state'); this.emit('done'); }
      this.emit('time');
    } else if (this.dirty) { this.dirty = false; this.draw(this.known && this.now >= this.total ? 1e5 : this.now); }
    else if (this.settle > 0) { this.settle -= dt; this.draw(this.now + (4 - this.settle)); if (this.settle <= 0) this.now = Math.max(this.now, this.total + 0.3); }
  }
  info(p) {
    if (!p || !p.cell) return;
    const k = p.cell.i + ':' + (p.down ? p.stroke : 'x') + p.cell.dir.note;
    if (k === this.lastInfo) return;
    this.lastInfo = k; this.emit('pen', p);
  }

  play() { if (this.now >= this.total) this.seek(0); this.playing = true; this.settle = 0; this.emit('state'); }
  pause() { this.playing = false; brushSound(0, 0); this.dirty = true; this.emit('state'); }
  seek(t) {
    this.now = clamp(t, 0, this.total + 0.3); this.settle = 0;
    for (const c of this.cells) { if (c.baked) { this.rebake = true; } c.started = !!c.glyph && this.now > c.start; }
    this.sealHit = this.now > this.sealAt;
    this.lastInfo = ''; const p = this.pen(this.now); if (p) this.info(p);
    this.dirty = true; this.emit('time');
  }
  replay() { for (const c of this.cells) c.started = false; this.schedule(); this.seek(0); this.play(); }
  /** 跳到下一笔的末尾 */
  step() {
    this.pause();
    for (const c of this.cells) if (c.glyph) for (const s of c.strokes) { const e = c.start + s.t1 / c.rate; if (e > this.now + 0.02) { this.seek(e); return; } }
    this.seek(this.total);
  }
  cellAt(cx, cy) {
    const r = this.canvas.getBoundingClientRect(), k = this.canvas.width / r.width;
    const X = (cx - r.left) * k / this.u - this.m, Y = (cy - r.top) * k / this.u - this.m;
    return this.cells.find((c) => !c.sign && Math.abs(X - c.x) < 0.5 && Math.abs(Y - c.y) < 0.5);
  }

  /** 录像时换成固定的大尺寸画布（只改像素，不改页面上的大小）；传 0 复原 */
  enlarge(longSide) {
    this.big = false; this.backdrop = !!longSide;
    if (!longSide) { this.resize(true); return; }
    const m = 0.34, u = longSide / (Math.max(this.L.W, this.L.H) + m * 2), even = (v) => Math.round(v / 2) * 2;
    this.setScale(u, m, even((this.L.W + m * 2) * u), even((this.L.H + m * 2) * u), u / this.fit().u);
    this.big = true;
  }

  /** 导出高清成品图 */
  exportPNG(longSide = 3200) {
    const keep = { u: this.u, m: this.m, W: this.canvas.width, H: this.canvas.height, css: [this.canvas.style.width, this.canvas.style.height] };
    const m = 0.34, u = Math.min(longSide / (Math.max(this.L.W, this.L.H) + m * 2), 900);
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    this.setScale(u, m, Math.round((this.L.W + m * 2) * u), Math.round((this.L.H + m * 2) * u), u / (keep.u / dpr));
    this.draw(1e5, { brush: false });
    const out = document.createElement('canvas'); out.width = this.canvas.width; out.height = this.canvas.height;
    const x = out.getContext('2d'); x.fillStyle = paperOf(this.work.paper).mode ? '#2a2927' : '#efece6'; x.fillRect(0, 0, out.width, out.height); x.drawImage(this.canvas, 0, 0);
    this.setScale(keep.u, keep.m, keep.W, keep.H, dpr);
    this.draw();
    return new Promise((r) => out.toBlob(r, 'image/png'));
  }
}
