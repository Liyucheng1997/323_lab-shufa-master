/** 字库：按字频分组懒加载 woff2 与笔顺，转繁简，把字栅格化成灰度图。 */
import { N, BOX } from './analyze.js';
import { STYLES, styleOf } from './catalog.js';

const base = new URL('../', import.meta.url);
let index = null, pos = null;
const s2t = new Map(), t2s = new Map(), alt = new Map(); // alt: 爲/為 这类异体
const faces = new Map(), strokePacks = new Map();
export const custom = { name: '', family: '' }; // 用户自己导入的字库

const pairs = (s, m) => { const a = [...s]; for (let i = 0; i < a.length; i += 2) m.set(a[i], a[i + 1]); };

export async function loadIndex() {
  if (index) return;
  const r = await fetch(new URL('data/index.json', base));
  if (!r.ok) throw new Error('字库索引加载失败');
  index = await r.json();
  pos = new Map([...index.chars].map((c, i) => [c, i]));
  pairs(index.s2t, s2t); pairs(index.t2s, t2s); pairs(index.variants, alt);
  for (const [a, b] of [...alt]) if (!alt.has(b)) alt.set(b, a);
  for (const f of Object.values(index.fonts)) f.bits = Uint8Array.from(atob(f.cov), (c) => c.charCodeAt(0));
}

export const isHan = (c) => /\p{Script=Han}|〇/u.test(c);

/** 按字体需要转换整段文字；词语优先（皇后/后来、头发/发现） */
export function convert(text, form) {
  const cs = [...text];
  if (form === 's') return cs.map((c) => t2s.get(c) || c);
  const out = [];
  for (let i = 0; i < cs.length;) {
    let hit = null;
    for (let n = 4; n >= 2 && !hit; n--) hit = index.phrases[cs.slice(i, i + n).join('')] ? n : null;
    if (hit) { out.push(...index.phrases[cs.slice(i, i + hit).join('')]); i += hit; }
    else { out.push(s2t.get(cs[i]) || cs[i]); i++; }
  }
  return out;
}

export function covers(fontId, ch) {
  const f = index.fonts[fontId], i = pos.get(ch);
  return !!f && i !== undefined && !!(f.bits[i >> 3] & (1 << (i & 7)));
}

// 缺字时依次改用的字库：先找同类书体，再找字最全的
const FALLBACK = {
  xiaozhuan: ['hanli', 'yankai', 'zhengkai'], hanli: ['yankai', 'weibei', 'zhengkai'],
  yankai: ['zhengkai', 'weibei'], weibei: ['zhengkai', 'yankai'], zhengkai: ['weibei', 'yankai'], bangshu: ['zhengkai', 'yankai'],
  xingkai: ['xingshu', 'zhengkai'], xingshu: ['xingkai', 'zhengkai'], xingcao: ['xingshu', 'xingkai', 'zhengkai'], jincao: ['xingcao', 'xingshu', 'zhengkai'],
};

/** 决定某个字实际用哪个字库、哪个字形 */
export function resolve(styleId, ch, orig) {
  if (styleId === 'custom') return { font: 'custom', ch: orig || ch, exact: true };
  for (const c of [ch, alt.get(ch)]) if (c && covers(styleId, c)) return { font: styleId, ch: c, exact: true };
  for (const f of [styleId, ...FALLBACK[styleId]]) {
    for (const c of [ch, alt.get(ch), orig, s2t.get(ch), t2s.get(ch)]) if (c && covers(f, c)) return { font: f, ch: c, exact: f === styleId };
  }
  return null;
}

async function retry(fn) {
  try { return await fn(); } catch { await new Promise((r) => setTimeout(r, 500)); return fn(); }
}
function face(fontId, ch) {
  const g = Math.floor(pos.get(ch) / index.size), key = `${fontId}-${g}`;
  if (!faces.has(key)) {
    const p = retry(async () => {
      const f = new FontFace(`mo-${key}`, `url(${new URL(`fonts/${fontId}/${g}.woff2`, base)})`);
      await f.load(); document.fonts.add(f);
      return `mo-${key}`;
    });
    p.catch(() => faces.delete(key));
    faces.set(key, p);
  }
  return faces.get(key);
}

export async function medians(ch) {
  const i = pos.get(ch);
  if (i === undefined) return null;
  const g = Math.floor(i / index.size);
  if (!strokePacks.has(g)) {
    const p = retry(async () => {
      const r = await fetch(new URL(`data/strokes/${g}.json`, base));
      if (!r.ok) throw new Error('笔顺数据加载失败');
      return r.json();
    });
    p.catch(() => strokePacks.delete(g));
    strokePacks.set(g, p);
  }
  return (await strokePacks.get(g))[ch] || null;
}

export async function family(res) {
  return res.font === 'custom' ? custom.family : face(res.font, res.ch);
}

export async function useCustomFont(file) {
  const fam = `mo-user-${Date.now()}`;
  const f = new FontFace(fam, await file.arrayBuffer());
  await f.load(); document.fonts.add(f);
  custom.family = fam; custom.name = file.name.replace(/\.\w+$/, '');
}

const cv = document.createElement('canvas');
cv.width = cv.height = N;
const cx = cv.getContext('2d', { willReadFrequently: true });

/** 栅格化一个字：按墨迹外框居中，返回 N×N 灰度 */
export function raster(fam, ch, scale = 1) {
  const em = N / BOX;
  cx.setTransform(1, 0, 0, 1, 0, 0);
  cx.clearRect(0, 0, N, N);
  cx.fillStyle = '#000';
  cx.textBaseline = 'alphabetic';
  let size = em * 1.0 * scale;
  cx.font = `${size}px "${fam}"`;
  let m = cx.measureText(ch);
  let w = m.actualBoundingBoxLeft + m.actualBoundingBoxRight, h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
  if (!w || !h) return null;
  const over = Math.max(w, h) / (em * 1.08);
  if (over > 1) { size /= over; cx.font = `${size}px "${fam}"`; m = cx.measureText(ch); w = m.actualBoundingBoxLeft + m.actualBoundingBoxRight; h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent; }
  cx.fillText(ch, N / 2 - w / 2 + m.actualBoundingBoxLeft, N / 2 - h / 2 + m.actualBoundingBoxAscent);
  const d = cx.getImageData(0, 0, N, N).data, a = new Uint8Array(N * N);
  for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3];
  return a;
}

export function styleInfo(id) {
  if (id === 'custom') return { ...styleOf('bangshu'), id: 'custom', name: custom.name || '自选字库', script: '自选', about: '你导入的字库。', form: null, mode: 'ref', scale: 1 };
  return styleOf(id);
}
export { STYLES };
