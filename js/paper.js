/** 纸、装裱、印章。全部程序生成，不用图片。 */
import * as F from './fonts.js';
import { N } from './analyze.js';

export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const hash = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

const tiles = new Map();
function tile(p) { // 可平铺的纸纹
  if (tiles.has(p.id)) return tiles.get(p.id);
  const S = 384, c = document.createElement('canvas'); c.width = c.height = S;
  const x = c.getContext('2d'), r = rng(hash(p.id));
  const layers = [[8, 5], [24, 4], [96, 3.2]].map(([g, a]) => ({ g, a, v: Float32Array.from({ length: g * g }, () => r() - 0.5) }));
  const im = x.createImageData(S, S);
  const smooth = (t) => t * t * (3 - 2 * t);
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    let v = (r() - 0.5) * 3.2;
    for (const { g, a, v: V } of layers) {
      const u = (i / S) * g, w = (j / S) * g, x0 = u | 0, y0 = w | 0, fx = smooth(u - x0), fy = smooth(w - y0), x1 = (x0 + 1) % g, y1 = (y0 + 1) % g;
      v += a * ((V[y0 * g + x0] * (1 - fx) + V[y0 * g + x1] * fx) * (1 - fy) + (V[y1 * g + x0] * (1 - fx) + V[y1 * g + x1] * fx) * fy);
    }
    const o = (j * S + i) * 4;
    im.data[o] = p.base[0] + v; im.data[o + 1] = p.base[1] + v; im.data[o + 2] = p.base[2] + v * 1.15; im.data[o + 3] = 255;
  }
  x.putImageData(im, 0, 0);
  const light = p.base[0] + p.base[1] + p.base[2] > 380;
  for (let k = 0; k < 130 * p.fibre; k++) { // 纤维
    const fx = r() * S, fy = r() * S, an = r() * 6.28, l = 8 + r() * 26;
    x.strokeStyle = light ? `rgba(120,90,50,${0.03 + r() * 0.06})` : `rgba(255,240,210,${0.02 + r() * 0.04})`;
    x.lineWidth = 0.4 + r() * 0.5;
    for (const ox of [0, -S, S]) for (const oy of [0, -S, S]) {
      x.beginPath(); x.moveTo(fx + ox, fy + oy);
      x.quadraticCurveTo(fx + ox + Math.cos(an) * l * 0.5 + (r() - 0.5) * 0.01, fy + oy + Math.sin(an) * l * 0.5 + 4, fx + ox + Math.cos(an) * l, fy + oy + Math.sin(an) * l); x.stroke();
    }
  }
  tiles.set(p.id, c);
  return c;
}

export function drawSheet(x, p, s, u, dpr) {
  const X = s.x * u, Y = s.y * u, W = s.w * u, H = s.h * u;
  x.save();
  const pat = x.createPattern(tile(p), 'repeat');
  pat.setTransform(new DOMMatrix().scale(dpr * 0.8));
  x.fillStyle = pat; x.fillRect(X, Y, W, H);
  if (p.flecks) { // 洒金
    const r = rng(hash('fleck' + W.toFixed(0))), n = Math.min(900, (s.w * s.h) * 26);
    for (let i = 0; i < n; i++) {
      const fx = X + r() * W, fy = Y + r() * H, q = (0.006 + r() ** 3 * 0.034) * u;
      x.fillStyle = `rgba(${214 + r() * 30 | 0},${168 + r() * 40 | 0},${82 + r() * 30 | 0},${0.35 + r() * 0.5})`;
      x.beginPath(); const k = 3 + (r() * 3 | 0); for (let j = 0; j < k; j++) { const a = (j / k) * 6.28 + r(), d = q * (0.5 + r() * 0.7); x.lineTo(fx + Math.cos(a) * d, fy + Math.sin(a) * d); } x.fill();
    }
  }
  x.restore();
}

/** 印章：白文，篆字入印，边缘剥蚀 */
export async function makeSeal(chars, px, color) {
  const cs = F.convert(chars.join(''), 't');
  const wide = cs.length > 2;
  const cellW = wide ? 0.5 : 1, rows = Math.ceil(cs.length / (wide ? 2 : 1));
  const W = Math.round(px), H = Math.round(wide ? px : (px * 0.92 * rows));
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d'), r = rng(hash(cs.join('')));
  x.fillStyle = color;
  const j = () => (r() - 0.5) * W * 0.018, R = W * 0.07;
  x.beginPath(); x.moveTo(R, j() + W * 0.01); x.lineTo(W / 2, j() + W * 0.01); x.lineTo(W - R, W * 0.012); x.quadraticCurveTo(W, 0, W - W * 0.01, R); x.lineTo(W - W * 0.014 + j(), H / 2); x.lineTo(W - W * 0.01, H - R);
  x.quadraticCurveTo(W, H, W - R, H - W * 0.01); x.lineTo(W / 2, H - W * 0.012 + j()); x.lineTo(R, H - W * 0.01); x.quadraticCurveTo(0, H, W * 0.01, H - R); x.lineTo(W * 0.014 + j(), H / 2); x.lineTo(W * 0.01, R); x.quadraticCurveTo(0, 0, R, W * 0.01); x.fill();
  const pad = W * 0.09;
  const cw = (W - pad * 2) * cellW, ch = (H - pad * 2) / rows;
  x.globalCompositeOperation = 'destination-out';
  await Promise.all(cs.map(async (k, i) => {
    const res = F.resolve('xiaozhuan', k, chars[i]); if (!res) return;
    const a = F.raster(await F.family(res), res.ch);
    // 收紧到字的外框再撑满印格
    let x0 = N, y0 = N, x1 = 0, y1 = 0;
    for (let q = 0; q < a.length; q++) if (a[q] > 90) { const u = q % N, v = (q / N) | 0; if (u < x0) x0 = u; if (u > x1) x1 = u; if (v < y0) y0 = v; if (v > y1) y1 = v; }
    const g = document.createElement('canvas'); g.width = g.height = N;
    const gx = g.getContext('2d'), im = gx.createImageData(N, N);
    for (let q = 0; q < a.length; q++) im.data[q * 4 + 3] = a[q];
    gx.putImageData(im, 0, 0);
    const col = wide ? (i < rows ? 1 : 0) : 0, row = wide ? i % rows : i;
    const bx = pad + col * cw + cw * 0.06, by = pad + row * ch + ch * 0.05, bw = cw * 0.88, bh = ch * 0.9;
    const sw = x1 - x0 + 1, sh = y1 - y0 + 1, fit = Math.min(bw / sw, bh / sh);
    const kx = Math.min(bw / sw, fit * 1.5), ky = Math.min(bh / sh, fit * 1.35);
    x.lineWidth = 1;
    for (const o of [0, W * 0.007]) x.drawImage(g, x0, y0, sw, sh, bx + (bw - sw * kx) / 2 + o, by + (bh - sh * ky) / 2, sw * kx, sh * ky);
  }));
  for (let i = 0; i < 260; i++) { // 印泥不匀
    const e = r() < 0.35; const u = e ? (r() < 0.5 ? r() * W * 0.05 : W - r() * W * 0.05) : r() * W, v = r() * H;
    x.globalAlpha = 0.15 + r() * 0.6; x.beginPath(); x.arc(u, v, W * (0.002 + r() ** 4 * 0.022), 0, 7); x.fill();
  }
  return c;
}
