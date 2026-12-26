const num = (v, a, b, d) => (Number.isFinite(+v) ? Math.min(b, Math.max(a, +v)) : d);
/** 一行 ["字",…] → 舞台参数 */
export function parseChar(a) {
  if (!Array.isArray(a) || typeof a[0] !== 'string') return null;
  const s = num(a[6], 0, 100, 90), e = num(a[7], 0, 100, 70);
  return { ch: a[0], size: num(a[1], 0.7, 1.35, 1), x: num(a[2], -10, 10, 0), y: num(a[3], -10, 10, 0), rot: num(a[4], -8, 8, 0), w: num(a[5], -3, 3, 0), ink: [s, e], pace: num(a[8], 0.6, 1.6, 1), lead: num(a[9], 0, 40, 0) | 0, note: String(a[10] || '').slice(0, 40) };
}
