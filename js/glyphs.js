/** 字形服务：栅格化 → Worker 分析 → LRU 缓存 */
import * as F from './fonts.js';

const cap = Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) - 1));
const pool = Array.from({ length: cap }, () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }));
const wait = new Map();
let seq = 0;
pool.forEach((w) => {
  w.onmessage = ({ data }) => { const p = wait.get(data.id); wait.delete(data.id); data.error ? p.reject(new Error(data.error)) : p.resolve(data.r); };
  w.onerror = (e) => { for (const [k, p] of wait) if (p.w === w) { wait.delete(k); p.reject(new Error(e.message || '字形分析失败')); } };
});
const run = (msg) => new Promise((resolve, reject) => {
  const id = ++seq, w = pool[id % cap];
  wait.set(id, { resolve, reject, w });
  w.postMessage({ id, ...msg }, [msg.alpha.buffer]);
});

const cache = new Map();
const LIMIT = 48; // 每个字约 1.8 MB

/** 取得一个字的书写数据。res 来自 fonts.resolve() */
export function getGlyph(styleId, res) {
  const st = F.styleInfo(res.font === 'custom' ? 'custom' : res.font);
  const key = `${res.font}|${res.font === 'custom' ? F.custom.family : ''}|${res.ch}`;
  if (cache.has(key)) { const p = cache.get(key); cache.delete(key); cache.set(key, p); return p; }
  const p = (async () => {
    const [fam, ref] = await Promise.all([F.family(res), F.medians(res.ch).catch(() => null)]);
    const alpha = F.raster(fam, res.ch, st.scale);
    if (!alpha) throw new Error(`字库里没有「${res.ch}」`);
    const g = await run({ alpha, ref, opts: { mode: st.mode, turn: st.turn, tempo: st.tempo } });
    if (!g) throw new Error(`「${res.ch}」无法解析`);
    g.medians = ref; g.char = res.ch; g.key = key;
    return g;
  })();
  p.catch(() => cache.delete(key));
  cache.set(key, p);
  while (cache.size > LIMIT) cache.delete(cache.keys().next().value);
  return p;
}
