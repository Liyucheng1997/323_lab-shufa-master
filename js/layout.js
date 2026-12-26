/** 章法：把正文、落款、印章排到纸上。单位：1 = 一个字格。 */
import { isHan } from './fonts.js';

export function parseLines(text) {
  return text.split(/\n+/).map((l) => [...l].filter(isHan)).filter((l) => l.length);
}

const chunk = (a, n) => { const r = []; for (let i = 0; i < a.length; i += n) r.push(a.slice(i, i + n)); return r; };

/** 选一个行数，使纸的长宽比最接近 want（高/宽） */
function reflow(all, want, pitchX, pitchY, min = 1) {
  let best = null;
  for (let rows = min; rows <= Math.max(min, all.length); rows++) {
    const cols = Math.ceil(all.length / rows);
    const ratio = (rows * pitchY + 1.2) / (cols * pitchX + 1.2);
    const last = all.length - (cols - 1) * rows;
    const lonely = cols > 1 && last < Math.min(2, rows) ? 0.5 : 0; // 末列不留孤字
    const score = Math.abs(Math.log(ratio / want)) + lonely;
    if (!best || score < best.score) best = { score, rows };
  }
  return chunk(all, best.rows);
}

export function resolveFormat(lines, format) {
  if (format && format !== 'auto') return format === 'couplet' && lines.flat().length < 2 ? 'square' : format;
  const n = lines.flat().length;
  if (n <= 1) return 'square';
  if (lines.length === 1) return n <= 4 ? 'banner' : 'scroll';
  if (lines.length === 2 && lines[0].length === lines[1].length && lines[0].length >= 4) return 'couplet';
  return 'poem';
}

export function layout(lines, { format, script, sign = '', seal = '' }) {
  const fmt = resolveFormat(lines, format);
  const all = lines.flat();
  const cursive = script === '行书' || script === '草书';
  const px = cursive ? 1.2 : script === '隶书' ? 1.12 : 1.14;
  const py = script === '草书' ? 1.1 : cursive ? 1.04 : script === '隶书' ? 0.96 : script === '篆书' ? 1.12 : 1.06;
  const signCh = [...sign].filter((c) => isHan(c) || /[·]/.test(c)).slice(0, 16), sealCh = [...seal].filter(isHan).slice(0, 4);
  const cells = [], signs = [], sheets = [];
  let sealBox = null, W, H;
  const mx = 0.52, my = 0.6; // 天地与左右留白

  const putSign = (x, top, bottom, atEnd) => { // x: 落款列中线
    const hSeal = sealCh.length ? (sealCh.length > 2 ? 0.44 : 0.56) : 0;
    const wSeal = sealCh.length > 2 ? 0.44 : 0.3;
    const room = bottom - top - (hSeal ? hSeal + 0.14 : 0);
    let sz = 0.34, per = signCh.length;
    if (per) {
      sz = Math.min(0.34, room / per);
      if (sz < 0.19) { sz = Math.max(0.15, Math.min(0.24, room / Math.ceil(per / 2))); per = Math.max(1, Math.floor(room / sz + 0.01)); }
    }
    const cols = signCh.length ? Math.ceil(signCh.length / per) : 0;
    const len = Math.min(per, signCh.length) * sz;
    const y0 = atEnd ? top : Math.max(top, Math.min(top + (bottom - top) * 0.3, bottom - len - (hSeal ? hSeal + 0.14 : 0)));
    signCh.forEach((c, i) => { const col = Math.floor(i / per); signs.push({ ch: c, x: x + ((cols - 1) / 2 - col) * sz * 1.05, y: y0 + ((i % per) + 0.5) * sz, size: sz * 0.94 }); });
    if (hSeal) {
      const lastLen = signCh.length ? (signCh.length - (cols - 1) * per) * sz : 0;
      const lx = signCh.length ? signs[signs.length - 1].x : x;
      sealBox = { x: lx, y: Math.min(bottom - hSeal / 2, y0 + lastLen + 0.12 + hSeal / 2), w: wSeal, h: hSeal };
    }
  };

  if (fmt === 'couplet') {
    const two = lines.length === 2 ? lines : [all.slice(0, Math.ceil(all.length / 2)), all.slice(Math.ceil(all.length / 2))];
    const rows = Math.max(...two.map((l) => l.length));
    const sw = 1.72, gap = 0.62;
    H = rows * py + my * 2; W = sw * 2 + gap;
    two.forEach((l, k) => {
      const x0 = k === 0 ? sw + gap : 0; // 上联在右
      sheets.push({ x: x0, y: 0, w: sw, h: H });
      l.forEach((ch, i) => cells.push({ ch, x: x0 + sw / 2 + (k ? 0.1 : 0), y: my + (i + 0.5) * py }));
    });
    putSign(0.25, my + 0.4 * py, H - my, false);
    return { fmt, W, H, cells, signs, sealBox, sheets };
  }

  const cols = fmt === 'poem' ? lines.flatMap((l) => chunk(l, 14))
    : fmt === 'scroll' ? reflow(all, all.length <= 7 ? 5 : 2.5, px, py, Math.min(all.length, 4))
    : fmt === 'square' ? reflow(all, 1.0, px, py)
    : reflow(all, all.length <= 6 ? 0.01 : 0.42, px, py);
  const rows = Math.max(...cols.map((c) => c.length));
  const tail = cols[cols.length - 1].length;
  const need = signCh.length * 0.3 + (sealCh.length ? 0.6 : 0);
  const has = signCh.length || sealCh.length;
  const under = has && (rows - tail) * py > need + 0.35;
  const signW = has && !under ? (rows <= 2 && signCh.length > 6 ? 0.85 : 0.6) : 0;
  W = cols.length * px + mx * 2 + signW;
  H = rows * py + my * 2;
  cols.forEach((col, k) => col.forEach((ch, i) => cells.push({ ch, x: W - mx - (k + 0.5) * px, y: my + (i + 0.5) * py })));
  if (has) {
    if (under) putSign(W - mx - (cols.length - 0.5) * px, my + tail * py + 0.32, H - my, true);
    else putSign(mx * 0.75 + signW / 2, my, H - my, rows <= 2);
  }
  if (fmt === 'square') { // 斗方补成正方
    const s = Math.max(W, H), dx = (s - W) / 2, dy = (s - H) / 2;
    for (const c of [...cells, ...signs, ...(sealBox ? [sealBox] : [])]) { c.x += dx; c.y += dy; }
    W = H = s;
  }
  sheets.push({ x: 0, y: 0, w: W, h: H });
  return { fmt, W, H, cells, signs, sealBox, sheets };
}
