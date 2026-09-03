'use strict';

/**
 * 书法模拟器 —— 本地服务
 *
 *   npm start   →  http://localhost:3323
 *
 * 零依赖：Node 内置 http 提供静态页面与 API；字形数据由本机 Claude Code 订阅生成。
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const { catalogue, getScript } = require('./lib/styles');
const claude = require('./lib/claude');

const PORT = Number(process.env.PORT || 3323);
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) reject(new Error('请求体过大'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function isCJK(ch) {
  const cp = ch.codePointAt(0);
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x20000 && cp <= 0x2ebef) ||
    (cp >= 0xf900 && cp <= 0xfaff)
  );
}

/**
 * 把输入文本拆成排版单元：汉字 / 空格（空格子）/ 换行（换列或换行）。
 * 其他字符（标点、字母）忽略。
 */
function tokenize(text) {
  const tokens = [];
  for (const ch of text) {
    if (ch === '\n') tokens.push({ type: 'break' });
    else if (ch === ' ' || ch === '　') tokens.push({ type: 'space' });
    else if (isCJK(ch)) tokens.push({ type: 'char', char: ch });
  }
  return tokens;
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  rel = decodeURIComponent(rel);
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

/**
 * SSE：逐字生成并推送。
 * 事件：
 *   layout  { tokens:[...], total }
 *   glyph   { index, char, glyph, cached, meta }
 *   error   { index, char, message }
 *   done    { generated, cached, failed, elapsedMs }
 */
async function handleWrite(req, res, url) {
  const text = url.searchParams.get('text') || '';
  const scriptId = url.searchParams.get('script') || 'kaishu';
  const styleId = url.searchParams.get('style') || 'generic';
  const model = url.searchParams.get('model') || 'opus';
  const effort = url.searchParams.get('effort') || '';
  const fresh = url.searchParams.get('fresh') === '1';
  const refine = url.searchParams.get('refine') === '1';

  if (!getScript(scriptId)) return sendJson(res, 400, { error: `未知书体 ${scriptId}` });
  if (!claude.ALLOWED_MODELS.has(model)) return sendJson(res, 400, { error: `不支持的模型 ${model}` });

  const tokens = tokenize(text);
  const charTokens = tokens.map((t, i) => ({ ...t, index: i })).filter((t) => t.type === 'char');
  if (charTokens.length === 0) return sendJson(res, 400, { error: '请输入至少一个汉字' });
  if (charTokens.length > 60) return sendJson(res, 400, { error: '一次最多书写 60 个汉字' });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const send = (event, data) => {
    if (res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  let closed = false;
  // 心跳，防止长时间无数据时被中间层或浏览器断开
  const heartbeat = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 15000);
  req.on('close', () => { closed = true; clearInterval(heartbeat); });

  send('layout', { tokens, total: charTokens.length });

  const started = Date.now();
  const stats = { generated: 0, cached: 0, failed: 0 };

  // 同一个字只生成一次，多次出现共用结果
  const uniq = new Map();
  for (const t of charTokens) {
    if (!uniq.has(t.char)) uniq.set(t.char, []);
    uniq.get(t.char).push(t.index);
  }

  const jobs = [...uniq.entries()].map(async ([char, indices]) => {
    if (closed) return;
    try {
      const onProgress = (note) => { for (const index of indices) send('progress', { index, char, note }); };
      const onStroke = (stroke, strokeIndex) => { for (const index of indices) send('stroke', { index, char, strokeIndex, stroke }); };
      const { glyph, cached, meta } = await claude.getGlyph({ char, scriptId, styleId, model, effort: effort || undefined, fresh, refine, onProgress, onStroke });
      if (cached) stats.cached += 1;
      else stats.generated += 1;
      for (const index of indices) send('glyph', { index, char, glyph, cached, meta });
    } catch (err) {
      stats.failed += 1;
      for (const index of indices) send('error', { index, char, message: err.message });
    }
  });

  await Promise.all(jobs);
  clearInterval(heartbeat);
  send('done', { ...stats, elapsedMs: Date.now() - started });
  res.end();
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;

  try {
    if (p === '/api/styles' && req.method === 'GET') {
      return sendJson(res, 200, { scripts: catalogue(), models: [...claude.ALLOWED_MODELS], efforts: [...claude.ALLOWED_EFFORTS] });
    }
    if (p === '/api/health' && req.method === 'GET') {
      const status = await claude.authStatus();
      return sendJson(res, 200, status);
    }
    if (p === '/api/cached' && req.method === 'GET') {
      const chars = await claude.listCached(
        url.searchParams.get('script') || 'kaishu',
        url.searchParams.get('style') || 'generic',
        url.searchParams.get('model') || 'opus',
      );
      return sendJson(res, 200, { chars });
    }
    if (p === '/api/write' && req.method === 'GET') {
      return handleWrite(req, res, url);
    }
    if (p === '/api/glyph' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const chars = [...String(body.char || '')].filter(isCJK);
      if (chars.length !== 1) return sendJson(res, 400, { error: 'char 必须是单个汉字' });
      const result = await claude.getGlyph({
        char: chars[0],
        scriptId: body.script || 'kaishu',
        styleId: body.style || 'generic',
        model: body.model || 'opus',
        effort: body.effort,
        fresh: Boolean(body.fresh),
        refine: Boolean(body.refine),
      });
      return sendJson(res, 200, result);
    }
    if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'Not found' });
    return serveStatic(req, res, p);
  } catch (err) {
    if (!res.headersSent) return sendJson(res, 500, { error: err.message });
    res.end();
  }
});

// 生成一个字可能要好几分钟，SSE 连接不能被 Node 默认的 5 分钟请求超时切断
server.requestTimeout = 0;
server.headersTimeout = 65000;

claude.ensureCacheDir();
server.listen(PORT, () => {
  console.log(`书法模拟器已启动： http://localhost:${PORT}`);
  console.log('字形由本机 Claude Code 订阅生成（claude -p），首次生成较慢，之后走缓存。');
});
