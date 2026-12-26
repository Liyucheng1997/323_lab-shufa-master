/** 把整幅作品（含每字安排）压进链接 */
const b64 = (u) => btoa(String.fromCharCode(...u)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const un = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const pipe = async (data, T) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(T)).arrayBuffer());

export const pack = (d) => [d.size, d.x, d.y, d.rot, d.w, ...d.ink, d.pace].map((v) => Math.round(v * 100) / 100).concat(d.lead || 0, d.note || '');
export const unpack = (a) => ({ size: a[0], x: a[1], y: a[2], rot: a[3], w: a[4], ink: [a[5], a[6]], pace: a[7], lead: a[8], note: a[9] });

export async function encode(work, cells) {
  const o = { t: work.text, s: work.style, f: work.format, p: work.paper, n: work.tone, d: work.dry, w: work.wet, m: work.tempo, g: work.sign, e: work.seal, o: work.source, y: work.why, c: cells.filter((c) => !c.sign).map((c) => pack(c.dir)) };
  return b64(await pipe(new TextEncoder().encode(JSON.stringify(o)), new CompressionStream('deflate-raw')));
}
export async function decode(s) {
  const o = JSON.parse(new TextDecoder().decode(await pipe(un(s), new DecompressionStream('deflate-raw'))));
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const num = (v, a, b, d) => (Number.isFinite(v) ? Math.min(b, Math.max(a, v)) : d);
  return {
    text: str(o.t, 400), style: str(o.s, 20), format: str(o.f, 20), paper: str(o.p, 20), tone: num(o.n, 0.25, 1, 0.95), dry: o.d == null ? null : num(o.d, 0, 1, 0.2), wet: o.w == null ? null : num(o.w, 0, 1, 0.3), tempo: num(o.m, 0.5, 2, 1),
    sign: str(o.g, 24), seal: str(o.e, 4), source: str(o.o, 60), why: str(o.y, 120),
    dirs: (Array.isArray(o.c) ? o.c : []).map((a) => { const d = unpack(a); return { size: num(d.size, 0.6, 1.4, 1), x: num(d.x, -12, 12, 0), y: num(d.y, -12, 12, 0), rot: num(d.rot, -10, 10, 0), w: num(d.w, -3, 3, 0), ink: d.ink.map((v) => num(v, 0, 100, 80)), pace: num(d.pace, 0.5, 2, 1), lead: num(d.lead, 0, 40, 0), note: str(d.note, 40) }; }),
  };
}
