/**
 * 字形分析：把一张字形灰度图变成"会写字"的数据。
 *
 * 输入  真实毛笔字形的 N×N 灰度图，以及（可选的）规范笔顺中线
 * 输出  笔画路径（位置、半径、时间）+ 每个墨点的四个量：
 *         sdf  到轮廓的距离（正在笔画内）
 *         t    笔锋扫到它的时刻（秒）
 *         s    沿笔画方向走了多远（em）
 *         v    在笔画横截面上的位置（-1..1）
 *       渲染时只要比较 t 与当前时间，字就会按笔顺长出来；s、v 用来生成顺着笔势的飞白。
 *
 * 不依赖 DOM，浏览器 Worker 与 Node 都能跑。
 */

export const N = 384;          // 分析分辨率
export const BOX = 1.28;       // 图幅覆盖多少 em（四周留白给出锋和晕墨）
const PX = N / BOX;            // 每 em 像素数

const INF = 1e20;

/** Float32 → 半精度，字形数据省一半内存和上传带宽 */
const fb = new Float32Array(1), ib = new Uint32Array(fb.buffer);
function toHalf(v) {
  fb[0] = v; const x = ib[0], s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 255) - 112, m = x & 0x7fffff;
  if (e <= 0) return e < -10 ? s : s | (((m | 0x800000) >> (14 - e)));
  return e >= 31 ? s | 0x7bff : s | (e << 10) | (m >> 13);
}
export function fromHalf(h) {
  const e = (h >> 10) & 31, m = h & 1023, v = e ? (1 + m / 1024) * 2 ** (e - 15) : (m / 1024) * 2 ** -14;
  return h & 0x8000 ? -v : v;
}

// ---------- 距离变换（Felzenszwalb），可返回最近种子 ----------
function edt1d(f, d, arg, v, z, n) {
  let k = 0;
  v[0] = 0; z[0] = -INF; z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s;
    do {
      const r = v[k];
      s = (f[q] - f[r] + q * q - r * r) / (2 * (q - r));
    } while (s <= z[k] && --k > -1);
    k++;
    v[k] = q; z[k] = s; z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const r = v[k];
    d[q] = (q - r) * (q - r) + f[r];
    arg[q] = r;
  }
}

function edt2d(grid, n, wantArg) {
  const f = new Float64Array(n), d = new Float64Array(n), z = new Float64Array(n + 1);
  const v = new Int32Array(n), a = new Int32Array(n);
  const argY = wantArg ? new Int32Array(n * n) : null;
  const out = wantArg ? new Int32Array(n * n) : null;
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) f[y] = grid[y * n + x];
    edt1d(f, d, a, v, z, n);
    for (let y = 0; y < n; y++) { grid[y * n + x] = d[y]; if (argY) argY[y * n + x] = a[y]; }
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) f[x] = grid[y * n + x];
    edt1d(f, d, a, v, z, n);
    for (let x = 0; x < n; x++) {
      grid[y * n + x] = d[x];
      if (out) out[y * n + x] = argY[y * n + a[x]] * n + a[x];
    }
  }
  return out;
}

function signedDistance(alpha, n) {
  const outer = new Float64Array(n * n), inner = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) {
    const a = alpha[i] / 255;
    if (a >= 0.996) { outer[i] = 0; inner[i] = INF; }
    else if (a <= 0.004) { outer[i] = INF; inner[i] = 0; }
    else {
      const d = 0.5 - a;
      outer[i] = d > 0 ? d * d : 0;
      inner[i] = d < 0 ? d * d : 0;
    }
  }
  edt2d(outer, n); edt2d(inner, n);
  const sdf = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) sdf[i] = Math.sqrt(inner[i]) - Math.sqrt(outer[i]);
  return sdf;
}

// ---------- 细化 ----------
function thin(mask, n) {
  const D = [-n, -n + 1, 1, n + 1, n, n - 1, -1, -n - 1]; // N NE E SE S SW W NW
  const img = Uint8Array.from(mask);
  let list = [];
  for (let y = 1; y < n - 1; y++) for (let x = 1; x < n - 1; x++) if (img[y * n + x]) list.push(y * n + x);
  const p = new Uint8Array(8);
  let changed = true;
  while (changed) {
    changed = false;
    for (let step = 0; step < 2; step++) {
      const del = [];
      for (const i of list) {
        let b = 0, a = 0;
        for (let k = 0; k < 8; k++) { p[k] = img[i + D[k]]; b += p[k]; }
        if (b < 2 || b > 6) continue;
        for (let k = 0; k < 8; k++) if (!p[k] && p[(k + 1) & 7]) a++;
        if (a !== 1) continue;
        if (step === 0 ? (p[0] && p[2] && p[4]) || (p[2] && p[4] && p[6]) : (p[0] && p[2] && p[6]) || (p[0] && p[4] && p[6])) continue;
        del.push(i);
      }
      if (del.length) {
        changed = true;
        for (const i of del) img[i] = 0;
        list = list.filter((i) => img[i]);
      }
    }
  }
  // 去掉楼梯状的多余像素，保证每个普通点恰好两个邻居
  for (const i of list) {
    let b = 0;
    for (let k = 0; k < 8; k++) { p[k] = img[i + D[k]]; b += p[k]; }
    if (b < 2) continue;
    if (connectivity(p) === 1 && !isTip(p)) img[i] = 0;
  }
  return img;
}
/** 8 连通意义下邻域里有几段相连的前景 */
function connectivity(p) {
  let c = 0;
  for (let k = 0; k < 8; k += 2) {
    const a = p[k], b = p[(k + 1) & 7], d = p[(k + 2) & 7];
    c += (1 - a) - (1 - a) * (1 - b) * (1 - d);
  }
  return c;
}
function isTip(p) {
  let runs = 0, b = 0;
  for (let k = 0; k < 8; k++) { b += p[k]; if (!p[k] && p[(k + 1) & 7]) runs++; }
  return runs === 1 && b <= 2;
}

// ---------- 骨架 → 图 ----------
function buildGraph(skel, n) {
  const D = [-n, 1, n, -1, -n + 1, n + 1, n - 1, -n - 1]; // 先四邻后对角
  const nb = (i) => { const r = []; for (const d of D) if (skel[i + d]) r.push(i + d); return r; };
  const px = [];
  for (let i = 0; i < n * n; i++) if (skel[i]) px.push(i);
  const nodeOf = new Map();
  const nodes = [];
  const ring = [-n, -n + 1, 1, n + 1, n, n - 1, -1, -n - 1];
  const degree = (i) => {
    let runs = 0;
    for (let k = 0; k < 8; k++) if (!skel[i + ring[k]] && skel[i + ring[(k + 1) & 7]]) runs++;
    return runs;
  };
  const isNode = new Set();
  for (const i of px) {
    const m = nb(i).length, r = degree(i);
    if (m === 0 || r >= 3 || (r === 1 && m <= 2) || m >= 4) isNode.add(i);
  }
  for (const i of isNode) {
    if (nodeOf.has(i)) continue;
    const id = nodes.length, cl = [], q = [i];
    nodeOf.set(i, id);
    while (q.length) {
      const j = q.pop(); cl.push(j);
      for (const k of nb(j)) if (isNode.has(k) && !nodeOf.has(k)) { nodeOf.set(k, id); q.push(k); }
    }
    let x = 0, y = 0;
    for (const j of cl) { x += j % n; y += (j / n) | 0; }
    nodes.push({ x: x / cl.length, y: y / cl.length, px: cl, edges: [] });
  }
  const seen = new Uint8Array(n * n);
  const edges = [];
  const addEdge = (a, b, pts) => {
    const e = { a, b, px: pts, id: edges.length };
    edges.push(e); nodes[a].edges.push(e); nodes[b].edges.push(e);
  };
  const walk = (a, from, start) => {
    const pts = [start]; seen[start] = 1;
    let prev = from, cur = start;
    for (;;) {
      let next = -1, end = -1;
      for (const j of nb(cur)) {
        if (j === prev) continue;
        if (nodeOf.has(j)) { if (nodeOf.get(j) !== a || pts.length > 2) { end = nodeOf.get(j); break; } continue; }
        if (!seen[j] && next < 0) next = j;
      }
      if (end >= 0) { addEdge(a, end, pts); return; }
      if (next < 0) { // 断头：补一个端点
        const id = nodes.length;
        nodes.push({ x: cur % n, y: (cur / n) | 0, px: [cur], edges: [] });
        addEdge(a, id, pts); return;
      }
      seen[next] = 1; pts.push(next); prev = cur; cur = next;
    }
  };
  for (let a = 0, m = nodes.length; a < m; a++) {
    for (const i of nodes[a].px) for (const j of nb(i)) if (!nodeOf.has(j) && !seen[j]) walk(a, i, j);
  }
  // 没有端点也没有岔口的闭环
  for (const i of px) {
    if (seen[i] || nodeOf.has(i)) continue;
    const id = nodes.length;
    nodes.push({ x: i % n, y: (i / n) | 0, px: [i], edges: [] });
    nodeOf.set(i, id); seen[i] = 1;
    const m = nb(i).filter((j) => !seen[j]);
    if (m.length) walk(id, i, m[0]);
  }
  return { nodes, edges };
}

/** 剪掉顿笔方头处细化产生的毛刺 */
function pruneSpurs(skel, n, rad) {
  for (let pass = 0; pass < 3; pass++) {
    const g = buildGraph(skel, n);
    let cut = 0;
    for (const e of g.edges) {
      const la = g.nodes[e.a].edges.length, lb = g.nodes[e.b].edges.length;
      if ((la === 1) === (lb === 1)) continue;
      const leaf = g.nodes[la === 1 ? e.a : e.b], root = g.nodes[la === 1 ? e.b : e.a];
      let r = 0;
      for (const i of root.px) r = Math.max(r, rad[i]);
      const tip = rad[leaf.px[0]];
      const len = Math.hypot(leaf.x - root.x, leaf.y - root.y);
      if (len < Math.max(3, r * 1.18 - tip * 0.25)) {
        for (const i of e.px) skel[i] = 0;
        for (const i of leaf.px) skel[i] = 0;
        cut++;
      }
    }
    if (!cut) break;
    skel.set(thin(skel, n));
  }
  return buildGraph(skel, n);
}

// ---------- 规范笔顺对位 ----------
function prepareRef(ref, box) {
  let x0 = INF, y0 = INF, x1 = -INF, y1 = -INF;
  for (const m of ref) for (let i = 0; i < m.length; i += 2) {
    x0 = Math.min(x0, m[i]); x1 = Math.max(x1, m[i]); y0 = Math.min(y0, m[i + 1]); y1 = Math.max(y1, m[i + 1]);
  }
  const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
  const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
  // 一、丨 这类字某个方向几乎没有尺寸，不能拉伸
  const sc = Math.max(bw / w, bh / h) === bw / w ? bw / w : bh / h;
  const sx = w > 260 ? bw / w : Math.min(sc, bw / w || sc), sy = h > 260 ? bh / h : Math.min(sc, bh / h || sc);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, ox = (box.x0 + box.x1) / 2, oy = (box.y0 + box.y1) / 2;
  const S = [];
  ref.forEach((m, k) => {
    const pts = [];
    for (let i = 0; i < m.length; i += 2) pts.push([(m[i] - cx) * sx + ox, (m[i + 1] - cy) * sy + oy]);
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    const count = Math.max(3, Math.round(len / 4));
    let seg = 1, acc = 0;
    let L = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
    for (let c = 0; c < count; c++) {
      const target = (len * c) / (count - 1);
      while (seg < pts.length - 1 && acc + L < target) {
        acc += L; seg++;
        L = Math.hypot(pts[seg][0] - pts[seg - 1][0], pts[seg][1] - pts[seg - 1][1]);
      }
      const u = L ? Math.min(1, (target - acc) / L) : 0;
      const a = pts[seg - 1], b = pts[seg];
      const dl = L || 1;
      S.push({ k, u: c / (count - 1), x: a[0] + (b[0] - a[0]) * u, y: a[1] + (b[1] - a[1]) * u, dx: (b[0] - a[0]) / dl, dy: (b[1] - a[1]) / dl });
    }
  });
  return S;
}

/** 非刚性配准：让规范中线逐步贴到真实字形的骨架上 */
function register(S, P, em) {
  const sig = [0.22, 0.17, 0.13, 0.1, 0.075, 0.06];
  for (const g of sig) {
    const s2 = 2 * (g * em) ** 2;
    const mv = S.map((q) => {
      let best = INF, bx = 0, by = 0;
      for (const p of P) {
        const dx = p.x - q.x, dy = p.y - q.y;
        const c = Math.abs(p.dx * q.dx + p.dy * q.dy);
        const d = (dx * dx + dy * dy) * (1 + 6 * (1 - c));
        if (d < best) { best = d; bx = dx; by = dy; }
      }
      const cap = g * em * 1.4, l = Math.hypot(bx, by);
      const wt = l > cap ? 0.15 : 1;
      return [bx, by, wt];
    });
    const out = S.map((q) => {
      let wx = 0, wy = 0, w = 1e-6;
      for (let j = 0; j < S.length; j++) {
        const o = S[j];
        const d = (o.x - q.x) ** 2 + (o.y - q.y) ** 2;
        const wt = Math.exp(-d / s2) * mv[j][2] * (o.k === q.k ? 3 : 1);
        wx += mv[j][0] * wt; wy += mv[j][1] * wt; w += wt;
      }
      return [wx / w, wy / w];
    });
    for (let i = 0; i < S.length; i++) { S[i].x += out[i][0] * 0.85; S[i].y += out[i][1] * 0.85; }
    for (let i = 0; i < S.length; i++) {
      const a = i && S[i - 1].k === S[i].k ? S[i - 1] : S[i], b = i + 1 < S.length && S[i + 1].k === S[i].k ? S[i + 1] : S[i];
      const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      S[i].dx = (b.x - a.x) / l; S[i].dy = (b.y - a.y) / l;
    }
  }
}

function edgePoints(g, n) {
  for (const e of g.edges) {
    const A = g.nodes[e.a], B = g.nodes[e.b];
    const raw = [[A.x, A.y], ...e.px.map((i) => [i % n, (i / n) | 0]), [B.x, B.y]];
    // 五点平滑，去掉像素锯齿
    const m = raw.length;
    e.pts = raw.map((p, i) => {
      const h = Math.min(3, i, m - 1 - i);
      let x = 0, y = 0;
      for (let k = -h; k <= h; k++) { x += raw[i + k][0]; y += raw[i + k][1]; }
      return { x: x / (2 * h + 1), y: y / (2 * h + 1) };
    });
    for (let i = 0; i < m; i++) {
      const a = e.pts[Math.max(0, i - 3)], b = e.pts[Math.min(m - 1, i + 3)];
      const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      e.pts[i].dx = (b.x - a.x) / l; e.pts[i].dy = (b.y - a.y) / l;
    }
  }
}

/** 有规范笔顺：沿骨架做 Viterbi，把每一段骨架划给某一笔 */
function strokesByRef(g, S, K, em) {
  const norm = 1 / (0.05 * em) ** 2;
  const runs = Array.from({ length: K }, () => []);
  let total = 0, bad = 0;
  for (const e of g.edges) {
    const m = e.pts.length;
    const cost = new Float32Array(m * K).fill(60), arg = new Float32Array(m * K);
    for (let i = 0; i < m; i++) {
      const p = e.pts[i];
      for (const q of S) {
        const d = ((p.x - q.x) ** 2 + (p.y - q.y) ** 2) * norm;
        const c = Math.abs(p.dx * q.dx + p.dy * q.dy);
        const v = d + 2.2 * (1 - c);
        const at = i * K + q.k;
        if (v < cost[at]) { cost[at] = v; arg[at] = q.u; }
      }
    }
    const SWITCH = 16;
    const back = new Int16Array(m * K);
    let cur = cost.slice(0, K);
    for (let i = 1; i < m; i++) {
      let bk = 0;
      for (let k = 1; k < K; k++) if (cur[k] < cur[bk]) bk = k;
      const nx = new Float32Array(K);
      for (let k = 0; k < K; k++) {
        const stay = cur[k], sw = cur[bk] + SWITCH;
        if (stay <= sw) { nx[k] = stay; back[i * K + k] = k; } else { nx[k] = sw; back[i * K + k] = bk; }
        nx[k] += cost[i * K + k];
      }
      cur = nx;
    }
    let k = 0;
    for (let j = 1; j < K; j++) if (cur[j] < cur[k]) k = j;
    const lab = new Int16Array(m);
    for (let i = m - 1; i >= 0; i--) { lab[i] = k; if (i) k = back[i * K + k]; }
    for (let i = 0, j; i < m; i = j) {
      for (j = i; j < m && lab[j] === lab[i]; j++);
      const seg = e.pts.slice(Math.max(0, i - (i ? 1 : 0)), j);
      if (seg.length < 2) continue;
      const kk = lab[i];
      let u = 0, dir = 0, cc = 0;
      for (let q = i; q < j; q++) { u += arg[q * K + kk]; cc += cost[q * K + kk]; }
      const h = (j - i) >> 1;
      for (let q = i; q < j; q++) dir += (q - i < h ? -1 : 1) * arg[q * K + kk];
      // 参数变化不明显时看切线方向
      if (Math.abs(dir) < 0.02 * (j - i)) {
        dir = 0;
        for (let q = i; q < j; q++) {
          const sm = S.find((z) => z.k === kk && z.u >= arg[q * K + kk] - 1e-6) || S[0];
          dir += e.pts[q].dx * sm.dx + e.pts[q].dy * sm.dy;
        }
      }
      if (dir < 0) seg.reverse();
      runs[kk].push({ u: u / (j - i), pts: seg });
      total += j - i; if (cc / (j - i) > 9) bad += j - i;
    }
  }
  const strokes = [];
  runs.forEach((rs, k) => {
    if (!rs.length) return;
    rs.sort((a, b) => a.u - b.u);
    strokes.push({ ref: k, runs: rs.map((r) => r.pts) });
  });
  return { strokes, bad: total ? bad / total : 1 };
}

/** 没有可用笔顺（草书、篆书）：在岔口处顺势续接成笔，再排先后 */
function strokesByFlow(g, S, em, opts) {
  const nEnds = new Map(); // edge.id*2+(0|1) → 对端
  const tangent = (e, end) => { // 指向岔口之外的方向
    const p = e.pts, m = p.length, h = Math.min(m - 1, Math.max(3, Math.round(0.07 * em)));
    const a = end ? p[m - 1] : p[0], b = end ? p[m - 1 - h] : p[h];
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return [(b.x - a.x) / l, (b.y - a.y) / l];
  };
  for (const nd of g.nodes) {
    const ends = [];
    for (const e of new Set(nd.edges)) {
      if (g.nodes[e.a] === nd) ends.push([e, 0]);
      if (g.nodes[e.b] === nd) ends.push([e, 1]);
    }
    const pairs = [];
    for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) {
      if (ends[i][0] === ends[j][0] && ends.length > 2) continue;
      const a = tangent(...ends[i]), b = tangent(...ends[j]);
      pairs.push([-(a[0] * b[0] + a[1] * b[1]), i, j]);
    }
    pairs.sort((x, y) => y[0] - x[0]);
    const used = new Set();
    const need = ends.length === 2 ? -0.6 : opts.turn;
    for (const [c, i, j] of pairs) {
      if (c < need || used.has(i) || used.has(j)) continue;
      used.add(i); used.add(j);
      const A = ends[i][0].id * 2 + ends[i][1], B = ends[j][0].id * 2 + ends[j][1];
      nEnds.set(A, B); nEnds.set(B, A);
    }
  }
  const seen = new Set(), chains = [];
  const follow = (e, end) => { // 从 e 的 end 端进入，走到头
    const out = [];
    let id = e.id * 2 + end;
    for (;;) {
      const ed = g.edges[id >> 1];
      if (seen.has(ed.id)) break;
      seen.add(ed.id);
      out.push((id & 1) ? ed.pts.slice().reverse() : ed.pts);
      const nx = nEnds.get(id ^ 1);
      if (nx === undefined) break;
      id = nx;
    }
    return out;
  };
  for (const e of g.edges) for (const end of [0, 1]) if (!seen.has(e.id) && !nEnds.has(e.id * 2 + end)) chains.push(follow(e, end));
  for (const e of g.edges) if (!seen.has(e.id)) chains.push(follow(e, 0));

  const strokes = chains.filter((c) => c.length).map((runs) => {
    const f = runs[0][0], lr = runs[runs.length - 1], l = lr[lr.length - 1];
    const closed = Math.hypot(f.x - l.x, f.y - l.y) < 0.05 * em;
    let go = (l.x - f.x) + 1.25 * (l.y - f.y);
    if (closed) go = runs[0][Math.min(runs[0].length - 1, 8)].y - f.y;
    if (go < 0) runs = runs.map((r) => r.slice().reverse()).reverse();
    let t = 0, c = 0, y0 = INF, x0 = INF;
    for (const r of runs) for (let i = 0; i < r.length; i += 3) {
      let b = INF, bu = 0;
      if (S) for (const q of S) { const d = (q.x - r[i].x) ** 2 + (q.y - r[i].y) ** 2; if (d < b) { b = d; bu = q.t; } }
      t += bu; c++; y0 = Math.min(y0, r[i].y); x0 = Math.min(x0, r[i].x);
    }
    const s = runs[0][0];
    const pos = (s.y + y0) / 2 / em * 0.75 + (s.x + x0) / 2 / em * 0.5;
    return { runs, key: (S ? 0.62 * (t / c) : 0) + (S ? 0.38 : 1) * pos };
  });
  strokes.sort((a, b) => a.key - b.key);
  return { strokes };
}

// ---------- 主入口 ----------
/**
 * @param {Uint8Array|Uint8ClampedArray} alpha N×N 灰度
 * @param {number[][]|null} ref 规范笔顺中线，每笔 [x,y,x,y…]，1000 坐标系
 * @param {{mode:'ref'|'flow', turn?:number, tempo?:number}} opts
 */
export function analyze(alpha, ref, opts = {}) {
  const n = N;
  const sdf = signedDistance(alpha, n);
  const h = n >> 1;
  const mask = new Uint8Array(h * h), rad = new Float32Array(h * h);
  let any = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < h - 1; x++) {
    const i = y * 2 * n + x * 2;
    const d = (sdf[i] + sdf[i + 1] + sdf[i + n] + sdf[i + n + 1]) / 4;
    if (d > 0 || (sdf[i] > 0 && d > -0.35)) { mask[y * h + x] = 1; rad[y * h + x] = Math.max(0.5, d / 2); any++; }
  }
  if (any < 6) return null;
  // 填掉一两个像素的针孔，否则细化会绕着它打圈
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < h - 1; x++) {
    const i = y * h + x;
    if (!mask[i] && mask[i - 1] + mask[i + 1] + mask[i - h] + mask[i + h] >= 4) mask[i] = 1;
  }
  const skel = thin(mask, h);
  const g = pruneSpurs(skel, h, rad);
  edgePoints(g, h);
  const em = PX / 2;
  // 独立的小点细化后只剩一个像素：补成一小段
  for (const nd of g.nodes) {
    if (nd.edges.length) continue;
    const r = Math.max(1, rad[nd.px[0]] || 1) * 0.5;
    const pts = [-1, -0.5, 0, 0.5, 1].map((u) => ({ x: nd.x + u * r * 0.7, y: nd.y + u * r, dx: 0.57, dy: 0.82 }));
    const e = { a: 0, b: 0, px: [], pts, id: g.edges.length, dot: true };
    g.edges.push(e);
  }
  const P = [];
  const box = { x0: INF, y0: INF, x1: -INF, y1: -INF };
  for (const e of g.edges) for (const p of e.pts) {
    P.push(p);
    box.x0 = Math.min(box.x0, p.x); box.x1 = Math.max(box.x1, p.x);
    box.y0 = Math.min(box.y0, p.y); box.y1 = Math.max(box.y1, p.y);
  }
  let S = null, res = null, mode = 'flow';
  if (ref && ref.length) {
    S = prepareRef(ref, box);
    S.forEach((q) => { q.t = (q.k + q.u) / ref.length; });
    if (opts.mode !== 'flow') {
      register(S, P.filter((_, i) => i % 2 === 0), em);
      res = strokesByRef(g, S, ref.length, em);
      mode = 'ref';
      if (res.bad > 0.34) { res = null; mode = 'flow'; } // 字形和规范写法差得太远，改用顺势法
    }
  }
  if (!res) res = strokesByFlow(g, S, em, { turn: opts.turn ?? 0.5 });
  return finish(res.strokes, sdf, n, mode, opts);
}

/** 由笔画折线得到带时间的路径，再把路径"刷"到每个墨点上 */
function finish(strokes, sdf, n, mode, opts) {
  const tempo = opts.tempo ?? 1;
  const at = (x, y) => sdf[Math.max(0, Math.min(n - 1, Math.round(y))) * n + Math.max(0, Math.min(n - 1, Math.round(x)))];
  const out = [];
  let clock = 0, prev = null;
  for (const st of strokes) {
    // 1) 串成等距点（≈1px）
    const pts = [];
    let gapS = 0;
    for (const run of st.runs) for (let i = 0; i < run.length; i++) {
      const x = run[i].x * 2 + 0.5, y = run[i].y * 2 + 0.5;
      const q = pts[pts.length - 1];
      if (!q) { pts.push({ x, y, s: 0 }); continue; }
      const d = Math.hypot(x - q.x, y - q.y);
      if (d < 0.7) continue;
      const jump = i === 0 && d > 0.09 * PX;
      if (jump) { gapS = Math.min(d, 0.12 * PX); pts.push({ x, y, s: q.s + gapS, jump: true }); continue; }
      const k = Math.max(1, Math.round(d));
      for (let j = 1; j <= k; j++) pts.push({ x: q.x + ((x - q.x) * j) / k, y: q.y + ((y - q.y) * j) / k, s: q.s + (d * j) / k });
    }
    if (!pts.length) continue;
    const m = pts.length;
    // 2) 平滑 + 半径 + 方向
    const sm = pts.map((p, i) => {
      let x = 0, y = 0, c = 0;
      const w = Math.min(5, i, m - 1 - i);
      for (let k = -w; k <= w; k++) { const q = pts[i + k]; if (Math.hypot(q.x - p.x, q.y - p.y) < 12) { x += q.x; y += q.y; c++; } }
      return { x: x / c, y: y / c, s: p.s, jump: p.jump };
    });
    for (let i = 0; i < m; i++) {
      const a = sm[Math.max(0, i - 5)], b = sm[Math.min(m - 1, i + 5)];
      const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      sm[i].dx = (b.x - a.x) / l; sm[i].dy = (b.y - a.y) / l;
      sm[i].r = Math.max(1.2, at(sm[i].x, sm[i].y));
    }
    // 3) 速度：起收笔慢、转折慢、细处快
    const len = sm[m - 1].s;
    const base = (1.15 + 0.75 * Math.min(1.4, len / PX)) * PX * tempo; // px/s，长笔画写得更快
    let t = 0;
    for (let i = 0; i < m; i++) {
      const p = sm[i];
      const a = sm[Math.max(0, i - 9)], b = sm[Math.min(m - 1, i + 9)];
      const bend = 1 - Math.max(0, a.dx * b.dx + a.dy * b.dy);
      const e0 = Math.min(1, (p.s + 2) / (0.11 * PX)), e1 = Math.min(1, (len - p.s + 4) / (0.09 * PX));
      const heavy = Math.min(1, p.r / (0.07 * PX));
      p.vel = Math.max(0.2, (0.36 + 0.64 * e0) * (0.45 + 0.55 * e1) * (1 - 0.62 * bend) * (1.28 - 0.42 * heavy));
      if (i) t += (p.s - sm[i - 1].s) / (base * p.vel);
      p.t = t;
    }
    const landing = 0.07 / tempo;
    const f = sm[0];
    const air = prev ? Math.hypot(f.x - prev.x, f.y - prev.y) / PX : 0;
    clock += prev ? (0.09 + 0.2 * air) / tempo : 0;
    const t0 = clock;
    for (const p of sm) p.t += t0 + landing;
    const last = sm[m - 1];
    clock = last.t + 0.03 / tempo;
    prev = last;
    out.push({ ref: st.ref ?? -1, t0, t1: clock, len: len / PX, pts: sm });
  }
  if (!out.length) return null;

  // 4) 加权最近点：每个像素归到覆盖它的那段笔画
  const seeds = new Float64Array(n * n).fill(INF);
  const own = new Int32Array(n * n).fill(-1);
  const flat = [];
  out.forEach((s, k) => s.pts.forEach((p, i) => { p.k = k; p.i = i; flat.push(p); }));
  flat.forEach((p, id) => {
    const x = Math.round(p.x), y = Math.round(p.y);
    if (x < 0 || y < 0 || x >= n || y >= n) return;
    const i = y * n + x, w = -(p.r * p.r) * 0.8;
    if (w < seeds[i]) { seeds[i] = w; own[i] = id; }
  });
  const arg = edt2d(seeds, n, true);
  const f1 = new Float32Array(n * n * 4), f2 = new Uint8Array(n * n * 4);
  const lim = -0.075 * PX;
  const put = (i, x, y, p, tt) => {
    const ox = x - p.x, oy = y - p.y;
    const lat = ox * -p.dy + oy * p.dx, along = ox * p.dx + oy * p.dy;
    f1[i * 4 + 1] = tt;
    f1[i * 4 + 2] = (p.s + along) / PX;
    f1[i * 4 + 3] = Math.max(-1.6, Math.min(1.6, lat / p.r));
    f2[i * 4] = p.k;
    f2[i * 4 + 1] = Math.min(255, p.vel * 160);
    f2[i * 4 + 2] = Math.min(255, (p.r / PX) * 1600);
    f2[i * 4 + 3] = Math.min(255, (p.s / Math.max(1, out[p.k].len * PX)) * 255);
  };
  for (let y = 0, i = 0; y < n; y++) for (let x = 0; x < n; x++, i++) {
    const d = sdf[i];
    f1[i * 4] = d / PX;
    if (d < lim) { f1[i * 4 + 1] = 6e4; continue; }
    const p = flat[own[arg[i]]], s = out[p.k], pts = s.pts;
    const ox = x - p.x, oy = y - p.y;
    const lat = ox * -p.dy + oy * p.dx, along = ox * p.dx + oy * p.dy;
    // 笔锋是圆的：同一截面上，中间先到、两侧后到
    const lead = 0.62 * Math.sqrt(Math.max(0, p.r * p.r - lat * lat));
    const j = p.i + Math.round(along - lead);
    const tt = j <= 0 ? s.t0 + Math.min(1.2, Math.hypot(ox, oy) / p.r) * (pts[0].t - s.t0) * 0.9 : pts[Math.min(pts.length - 1, j)].t;
    put(i, x, y, p, tt);
  }
  // 5) 笔画交叉处：先写的那一笔应当完整经过，不能给后写的笔画留缺口。
  //    按书写顺序盖一遍笔触，凡是更早被覆盖的墨点都改归先写的笔画。
  for (const st of out) {
    const pts = st.pts, m = pts.length;
    const sorted = pts.map((p) => p.r).sort((a, b) => a - b);
    const w = Math.max(3, Math.round(sorted[m >> 1] * 1.5));
    // 开运算：抹掉岔口处虚高的半径
    const lo = pts.map((_, i) => { let v = INF; for (let k = Math.max(0, i - w); k <= Math.min(m - 1, i + w); k++) v = Math.min(v, pts[k].r); return v; });
    for (let i = 0; i < m; i++) {
      const p = pts[i];
      let r = 0;
      for (let k = Math.max(0, i - w); k <= Math.min(m - 1, i + w); k++) r = Math.max(r, lo[k]);
      r = Math.min(r * 1.05, p.r) + 0.7;
      const r2 = r * r;
      for (let y = Math.max(0, Math.ceil(p.y - r)); y <= Math.min(n - 1, p.y + r); y++) for (let x = Math.max(0, Math.ceil(p.x - r)); x <= Math.min(n - 1, p.x + r); x++) {
        if ((x - p.x) ** 2 + (y - p.y) ** 2 > r2) continue;
        const q = y * n + x;
        if (f1[q * 4 + 1] > p.t + (f2[q * 4] === p.k ? 0.22 : 0.02)) put(q, x, y, p, p.t);
      }
    }
  }
  const strokesOut = out.map((s) => {
    const step = Math.max(1, Math.floor(s.pts.length / 48));
    const path = [];
    for (let i = 0; i < s.pts.length; i += step) { const p = s.pts[i]; path.push(p.x / n, p.y / n, p.r / n, p.t); }
    const p = s.pts[s.pts.length - 1];
    path.push(p.x / n, p.y / n, p.r / n, p.t);
    return { ref: s.ref, t0: s.t0, t1: s.t1, len: s.len, path: Float32Array.from(path) };
  });
  const half = new Uint16Array(f1.length);
  for (let i = 0; i < f1.length; i++) half[i] = toHalf(f1[i]);
  return { n, f1: half, f2, strokes: strokesOut, duration: clock, mode };
}

// ---------- 笔画命名（由中线走向判断） ----------
const DIR = (dx, dy) => {
  const a = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (a > -24 && a <= 22) return 'h';
  if (a > 22 && a <= 72) return 'n';      // 捺向
  if (a > 72 && a <= 108) return 's';
  if (a > 108 && a <= 178) return 'p';    // 撇向
  if (a > -80 && a <= -24) return 'u';    // 上挑
  return 'l';                             // 左上，钩
};
export function strokeName(m) {
  let pts = [];
  for (let i = 0; i < m.length; i += 2) pts.push([m[i], m[i + 1]]);
  const L = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const sum = (p) => p.slice(1).reduce((a, q, i) => a + L(p[i], q), 0);
  // 中线开头常带一小段入笔的顿势，不算笔画走向
  const first = L(pts[0], pts[1]);
  if (pts.length > 2 && first < 105 && first < sum(pts) * 0.36) pts = pts.slice(1);
  const total = sum(pts), seq = [];
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1], l = Math.hypot(dx, dy), d = DIR(dx, dy);
    const q = seq[seq.length - 1];
    if (q && q.d === d) { q.l += l; q.dx += dx; q.dy += dy; } else seq.push({ d, l, dx, dy });
  }
  const end = seq[seq.length - 1];
  const main = seq.filter((q) => q.l > total * 0.17 || (q === end && seq.length > 1 && q.l > 30 && (q.d === 'l' || q.d === 'u')));
  let c = (main.length ? main : [end]).map((q) => q.d).join('').replace(/(.)\1+/g, '$1');
  const [a, b] = [pts[0], pts[pts.length - 1]], span = L(a, b);
  const whole = DIR(b[0] - a[0], b[1] - a[1]);
  const straight = span > total * 0.93;
  if (c.length === 1 || straight) {
    const d = c.length === 1 ? c : whole;
    if (d === 'h') return total < 230 ? '短横' : '横';
    if (d === 'u') return '提';
    if (d === 's') return total < 170 ? '点' : '竖';
    if (d === 'p') return total < 170 ? '点' : total < 300 ? '短撇' : '撇';
    if (d === 'n') return total < 260 ? '点' : '捺';
    return '点';
  }
  if (total < 190) return '点';
  const hook = /[lu]$/.test(c) && c.length > 1;
  if (c[0] === 'h' || c[0] === 'u') {
    const rest = c.slice(1).replace(/[lu]$/, '');
    if (/[hu].*[spn]/.test(rest)) return hook ? '横折折折钩' : '横折折撇';
    if (/^n/.test(rest)) return hook ? '横斜钩' : '横折';
    if (/^[sp]n?h/.test(rest)) return hook ? '横折弯钩' : '横折弯';
    if (/^p/.test(rest)) return hook ? '横折钩' : '横撇';
    if (!rest) return '横钩';
    return hook ? '横折钩' : '横折';
  }
  if (c[0] === 'n') return hook ? '斜钩' : /h/.test(c) ? '捺' : /p/.test(c) ? '弯钩' : '捺';
  if (/^[sp]+h[sp]/.test(c)) return hook ? '竖折折钩' : '竖折折';
  if (/^p[sn]*h?$/.test(c) || /^p.*n$/.test(c)) return /n$/.test(c) ? '撇点' : /h$/.test(c) ? '撇折' : '撇';
  if (/^pu$/.test(c)) return '撇折';
  if (/^s?n[hlu]*$/.test(c)) return hook ? (/h/.test(c) ? '竖弯钩' : '斜钩') : '捺';
  if (/^sn?hu?$|^sn?h[lu]$/.test(c)) return hook ? '竖弯钩' : '竖折';
  if (/^su$/.test(c)) return '竖提';
  if (/l$/.test(c)) return '竖钩';
  if (/^sp|^ps/.test(c)) return '撇';
  return whole === 'p' ? '撇' : whole === 'n' ? '捺' : '竖';
}
