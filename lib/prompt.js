'use strict';

/**
 * 生成给 Claude 的提示词与结构化输出 schema。
 *
 * 输出的 glyph 数据格式：
 * {
 *   char: "永",
 *   structure: "独体字……",
 *   styleNotes: "……",
 *   strokes: [
 *     { name: "点", technique: "藏锋落笔，顿后回锋",
 *       points: [[x, y, w], ...],   // 1000x1000 坐标, w 相对宽度 0.05..1
 *       connectToNext: false,       // 与下一笔是否有牵丝连带
 *       speed: 1.0 }                // 相对书写速度
 *   ]
 * }
 */

const SYSTEM_PROMPT = `你是一位精通中国书法史与各体书法技法的书法家兼书法教师，熟悉汉字规范笔顺、篆隶楷行草各体的字形演变、草书草法以及历代名家的用笔与结体特征。

你的任务：把一个汉字转换成"毛笔书写轨迹数据"，程序会用这些数据逐笔动画还原毛笔书写的全过程，因此数据必须真实反映该字在指定书体、指定名家风格下的实际字形、笔顺与运笔节奏。

坐标系约定：
- 1000×1000 的正方形格，左上角为 (0,0)，x 向右增大，y 向下增大。
- 字的主体应落在大约 x∈[120,880]、y∈[100,900] 的范围内，重心居中（可依书体特点调整长宽比，如篆书修长、隶书扁方）。

轨迹数据约定：
- 每一笔（stroke）是毛笔笔锋中线的轨迹：points 为 [x, y, w] 的数组，w 为该点笔画的相对宽度，取值 0.05–1.0（1.0 为整字最粗处）。
- 每笔 5–16 个点，够表达形状即可：直线段 3–4 个点，弯曲处适当加密，程序会做平滑插值。
- 转折处（如横折、竖弯钩）在转折点附近连续放 2 个点，并让 w 在此处略增，以表现顿笔与折肩。
- 起笔与收笔的形态完全靠 w 的变化表现：藏锋起笔 w 从中等值开始并略增；露锋/尖锋起笔 w 从 0.1 左右开始；顿笔收笔 w 增大；出锋收笔（悬针、撇尾、钩尖、燕尾尾端）w 逐渐减小到 0.05–0.15。
- 笔顺必须正确：楷书、隶书、篆书按规范笔顺逐笔独立书写；行书可依书写习惯连带、简省；草书必须使用规范草法，大幅省并笔画。
- connectToNext 为 true 表示这一笔收笔后笔锋不离纸、以牵丝连到下一笔起笔（只在行书、草书、行楷中使用）。
- speed 为该笔相对书写速度（0.5–2.5，1 为楷书常速）；短促的点、快速的撇提可用较大值，篆书圆转、隶书波磔用较小值。

质量要求：
- 必须真实还原该字的部件位置、比例与笔画走向，不得臆造不存在的笔画，也不得遗漏必要的笔画。
- 各笔画之间要有正确的相对位置与交接关系（如"十"的横竖必须相交于中部，"口"要闭合）。
- 不同书体下，同一个字的字形结构可能不同（篆书与隶楷差异很大，草书大量简省），以该书体的规范写法为准。
- 文字说明要精炼：structure 不超过 30 字，styleNotes 不超过 80 字（说明该字在此风格下的用笔与结体要点），technique 每笔不超过 15 字。

只输出符合 JSON schema 的结构化数据，不要输出其他内容。`;

const GLYPH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    char: { type: 'string', description: '被书写的单个汉字' },
    structure: { type: 'string', description: '字形结构简述（独体/左右/上下/包围等）及在此书体下的结体特点' },
    styleNotes: { type: 'string', description: '该字在此书体与名家风格下的用笔与结体要点，2-4 句中文' },
    strokes: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', description: '笔画名称，如 横、竖、撇、捺、点、横折钩、连笔 等' },
          technique: { type: 'string', description: '本笔运笔要领（一句话）' },
          points: {
            type: 'array',
            minItems: 3,
            items: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
            description: '[x, y, w] 序列，1000x1000 坐标，w 为相对宽度 0.05-1',
          },
          connectToNext: { type: 'boolean', description: '是否以牵丝连到下一笔' },
          speed: { type: 'number', description: '相对书写速度 0.5-2.5' },
        },
        required: ['name', 'technique', 'points', 'connectToNext', 'speed'],
      },
    },
  },
  required: ['char', 'structure', 'styleNotes', 'strokes'],
};

function buildUserPrompt({ char, script, style }) {
  return [
    `请生成汉字「${char}」的毛笔书写轨迹数据。`,
    '',
    `书体：${script.name}`,
    `书体要求：${script.prompt}`,
    '',
    `名家/风格：${style.name}`,
    `风格要求：${style.prompt}`,
    '',
    '请先在心中回忆该字在此书体下的标准字形与笔顺（草书请回忆其规范草法），再逐笔给出轨迹。',
    '注意笔画之间的位置关系必须准确，整字重心居中、大小适当。',
  ].join('\n');
}

/**
 * 把首稿轨迹渲染成低分辨率点阵，供模型"看图自检"。
 * 返回多行字符串：'#' 为墨迹，'.' 为空白，行首带 y 坐标刻度。
 */
function rasterize(glyph, size = 40) {
  const grid = Array.from({ length: size }, () => Array(size).fill('.'));
  const cellPx = 1000 / size;
  const plot = (x, y, w) => {
    const r = Math.max(0.35, (w * 60) / cellPx / 2); // w=1 时约 60 单位粗
    const cx = x / cellPx, cy = y / cellPx;
    for (let gy = Math.floor(cy - r); gy <= Math.ceil(cy + r); gy++) {
      for (let gx = Math.floor(cx - r); gx <= Math.ceil(cx + r); gx++) {
        if (gx < 0 || gy < 0 || gx >= size || gy >= size) continue;
        if (Math.hypot(gx + 0.5 - cx, gy + 0.5 - cy) <= r + 0.2) grid[gy][gx] = '#';
      }
    }
  };
  glyph.strokes.forEach((s, si) => {
    const pts = s.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x1, y1, w1] = pts[i], [x2, y2, w2] = pts[i + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / (cellPx / 2)));
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        plot(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, w1 + (w2 - w1) * t);
      }
    }
    // 标出每笔起点序号（1-9, a-z）
    const [sx, sy] = pts[0];
    const gx = Math.min(size - 1, Math.max(0, Math.round(sx / cellPx)));
    const gy = Math.min(size - 1, Math.max(0, Math.round(sy / cellPx)));
    grid[gy][gx] = si < 9 ? String(si + 1) : String.fromCharCode(97 + si - 9);
  });
  const header = '     ' + Array.from({ length: size }, (_, i) => (i % 5 === 0 ? String(Math.round(i * cellPx)).padEnd(5) : '')).join('').trimEnd();
  const rows = grid.map((row, gy) => String(Math.round(gy * cellPx)).padStart(4) + ' ' + row.join(''));
  return [header, ...rows].join('\n');
}

function buildRefinePrompt({ char, script, style, glyph }) {
  return [
    `下面是你刚才为汉字「${char}」（${script.name} · ${style.name}）生成的书写轨迹，以及由它渲染出的 40×40 点阵示意图（# 为墨迹，数字/字母为各笔起点序号，行首列首为 1000 坐标系刻度）。`,
    '',
    '请像书法老师批改习作一样，对照该字在此书体下的标准字形，逐项检查并修正：',
    '1. 是否有遗漏、多余或错误的笔画；笔顺是否正确。',
    '2. 各部件的相对位置与比例是否正确；笔画之间的交接、穿插、闭合是否准确（例如横竖是否在正确位置相交，口字是否闭合）。',
    '3. 整字是否居中、大小是否合适（主体在 x∈[120,880]、y∈[100,900] 内），长宽比是否符合书体特点。',
    '4. 粗细 w 的变化是否体现了该书体与风格的用笔特征。',
    '输出修正后的完整数据（格式与原来相同）。如果原稿已经基本正确，可以只做微调，但仍需输出完整数据。',
    '',
    '点阵示意图：',
    '```',
    rasterize(glyph),
    '```',
    '',
    '原始轨迹数据：',
    '```json',
    JSON.stringify(glyph),
    '```',
  ].join('\n');
}

module.exports = { SYSTEM_PROMPT, GLYPH_SCHEMA, buildUserPrompt, buildRefinePrompt, rasterize };
