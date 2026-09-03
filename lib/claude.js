'use strict';

/**
 * 通过本地 Claude Code CLI（`claude -p`）生成字形数据。
 *
 * 走的是本机已登录的 Claude Code 订阅（claude.ai 账号），不需要 API key。
 * 使用 --json-schema 取得结构化输出，结果写入磁盘缓存。
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const { SYSTEM_PROMPT, GLYPH_SCHEMA, buildUserPrompt, buildRefinePrompt } = require('./prompt');
const { getStyle } = require('./styles');

const CLAUDE_BIN = process.env.CLAUDE_BIN || 'claude';
const CACHE_DIR = path.join(__dirname, '..', 'cache');
const MAX_CONCURRENCY = Number(process.env.CALLIGRAPHY_CONCURRENCY || 4);
const DEFAULT_EFFORT = process.env.CALLIGRAPHY_EFFORT || 'medium';
const TIMEOUT_MS = Number(process.env.CALLIGRAPHY_TIMEOUT_MS || 6 * 60 * 1000);

const ALLOWED_MODELS = new Set(['opus', 'sonnet', 'haiku']);
const ALLOWED_EFFORTS = new Set(['low', 'medium', 'high']);

// ---------- 简单的并发信号量 ----------
let running = 0;
const waiting = [];
function acquire() {
  return new Promise((resolve) => {
    if (running < MAX_CONCURRENCY) {
      running += 1;
      resolve();
    } else {
      waiting.push(resolve);
    }
  });
}
function release() {
  const next = waiting.shift();
  if (next) next();
  else running -= 1;
}

// 同一个 key 的并行请求只跑一次
const inflight = new Map();

function codePointName(ch) {
  return 'U+' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
}

function cachePath({ char, scriptId, styleId, model }) {
  return path.join(CACHE_DIR, scriptId, styleId, model, codePointName(char) + '.json');
}

async function readCache(file) {
  try {
    const text = await fsp.readFile(file, 'utf8');
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function writeCache(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(data, null, 1), 'utf8');
}

/** 子进程环境：去掉父级 Claude Code 会话注入的变量，避免被当作嵌套会话 */
function childEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_') || k === 'CLAUDE_PID' || k === 'CLAUDE_EFFORT') delete env[k];
  }
  return env;
}

/**
 * 增量解析流式 JSON：每当 strokes 数组里一个完整的笔画对象出现，就回调一次。
 * 只做轻量的括号/字符串扫描，不依赖完整 JSON。
 */
class StrokeStreamParser {
  constructor(onStroke) {
    this.buf = '';
    this.pos = 0;
    this.inArray = false;
    this.depth = 0;
    this.inStr = false;
    this.esc = false;
    this.objStart = -1;
    this.count = 0;
    this.onStroke = onStroke;
  }
  push(text) {
    this.buf += text;
    if (!this.inArray) {
      const m = this.buf.indexOf('"strokes"', this.pos);
      if (m < 0) return;
      const br = this.buf.indexOf('[', m);
      if (br < 0) return;
      this.inArray = true;
      this.pos = br + 1;
    }
    for (; this.pos < this.buf.length; this.pos++) {
      const ch = this.buf[this.pos];
      if (this.inStr) {
        if (this.esc) this.esc = false;
        else if (ch === '\\') this.esc = true;
        else if (ch === '"') this.inStr = false;
        continue;
      }
      if (ch === '"') { this.inStr = true; continue; }
      if (ch === '{') { if (this.depth === 0) this.objStart = this.pos; this.depth++; continue; }
      if (ch === '}') {
        this.depth--;
        if (this.depth === 0 && this.objStart >= 0) {
          const raw = this.buf.slice(this.objStart, this.pos + 1);
          this.objStart = -1;
          try { this.onStroke(JSON.parse(raw), this.count++); } catch { /* 片段不完整时忽略 */ }
        }
        continue;
      }
      if (ch === ']' && this.depth === 0) { this.inArray = false; this.pos = this.buf.length; break; }
    }
  }
}

function runClaude({ prompt, model, effort, onStroke }) {
  const args = [
    '-p',
    '--no-session-persistence',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--model', model,
    '--tools', '',
    '--system-prompt', SYSTEM_PROMPT,
    '--json-schema', JSON.stringify(GLYPH_SCHEMA),
  ];
  if (effort) args.push('--effort', effort);

  return new Promise((resolve, reject) => {
    const started = Date.now();
    let child;
    try {
      child = spawn(CLAUDE_BIN, args, { env: childEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      reject(new Error(`无法启动 claude CLI：${err.message}`));
      return;
    }

    let stderr = '';
    let lineBuf = '';
    let payload = null;
    let jsonText = '';
    const parser = onStroke ? new StrokeStreamParser(onStroke) : null;
    let finished = false;
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      child.kill();
      reject(new Error(`claude 调用超时（${Math.round(TIMEOUT_MS / 1000)} 秒）`));
    }, TIMEOUT_MS);

    const handleLine = (line) => {
      if (!line.trim()) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.type === 'stream_event' && msg.event && msg.event.type === 'content_block_delta') {
        const delta = msg.event.delta || {};
        if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          jsonText += delta.partial_json;
          if (parser) parser.push(delta.partial_json);
        }
      } else if (msg.type === 'result') {
        payload = msg;
      }
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      lineBuf += d;
      let nl;
      while ((nl = lineBuf.indexOf('\n')) >= 0) {
        handleLine(lineBuf.slice(0, nl));
        lineBuf = lineBuf.slice(nl + 1);
      }
    });
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(new Error(`无法启动 claude CLI（${CLAUDE_BIN}）：${err.message}。请确认已安装 Claude Code 并执行过 claude login。`));
    });
    child.on('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (lineBuf.trim()) handleLine(lineBuf);

      if (!payload) {
        reject(new Error(`claude 返回了无法解析的输出（exit ${code}）：${(stderr || lineBuf).slice(0, 400)}`));
        return;
      }
      if (payload.is_error) {
        reject(new Error(`claude 报错：${String(payload.result || '').slice(0, 400)}`));
        return;
      }

      let data = payload.structured_output;
      if (!data && jsonText) {
        try { data = JSON.parse(jsonText); } catch { /* ignore */ }
      }
      if (!data && typeof payload.result === 'string') {
        try { data = JSON.parse(payload.result); } catch { /* ignore */ }
      }
      if (!data) {
        reject(new Error('claude 未返回结构化输出'));
        return;
      }

      resolve({
        data,
        meta: {
          model: payload.model || model,
          durationMs: Date.now() - started,
          apiMs: payload.duration_api_ms,
          costUsd: payload.total_cost_usd,
          usage: payload.usage && {
            input: payload.usage.input_tokens,
            cacheRead: payload.usage.cache_read_input_tokens,
            cacheWrite: payload.usage.cache_creation_input_tokens,
            output: payload.usage.output_tokens,
          },
        },
      });
    });

    child.stdin.on('error', () => { /* 子进程提前退出时忽略 EPIPE */ });
    child.stdin.end(prompt, 'utf8');
  });
}

const MAX_ATTEMPTS = Number(process.env.CALLIGRAPHY_RETRIES || 4);

function isTransient(err) {
  return /overloaded|529|5\d\d|rate.?limit|429|timeout|ECONNRESET|temporar|try again/i.test(err.message || '');
}

/** 对临时性错误（过载、限流、超时）自动重试 */
async function runClaudeWithRetry(opts, label, onProgress) {
  let lastErr;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await runClaude(opts);
    } catch (err) {
      lastErr = err;
      console.error(`[claude] ${label} 第 ${attempt} 次失败：${err.message}`);
      if (!isTransient(err) || attempt === MAX_ATTEMPTS) break;
      const overloaded = /overloaded|529/i.test(err.message);
      if (onProgress) onProgress(`${overloaded ? '服务过载' : '暂时出错'}，重试 ${attempt + 1}/${MAX_ATTEMPTS}`);
      await new Promise((r) => setTimeout(r, 8000 * attempt));
    }
  }
  throw lastErr;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** 规整单个笔画；无效则返回 null */
function normalizeStroke(s) {
  if (!s || !Array.isArray(s.points)) return null;
  const pts = [];
  for (const p of s.points) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const x = Number(p[0]);
    const y = Number(p[1]);
    let w = p.length >= 3 ? Number(p[2]) : 0.5;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (!Number.isFinite(w)) w = 0.5;
    pts.push([clamp(x, -50, 1050), clamp(y, -50, 1050), clamp(w, 0.03, 1)]);
  }
  if (pts.length < 2) return null;
  return {
    name: String(s.name || '笔画'),
    technique: String(s.technique || ''),
    points: pts,
    connectToNext: Boolean(s.connectToNext),
    speed: Number.isFinite(Number(s.speed)) ? clamp(Number(s.speed), 0.3, 3) : 1,
  };
}

/** 校验并规整 LLM 输出，避免前端遇到脏数据 */
function normalizeGlyph(raw, char) {
  if (!raw || !Array.isArray(raw.strokes) || raw.strokes.length === 0) {
    throw new Error('生成结果缺少 strokes');
  }
  const strokes = [];
  for (const s of raw.strokes) {
    const n = normalizeStroke(s);
    if (n) strokes.push(n);
  }
  if (strokes.length === 0) throw new Error('生成结果中没有可用的笔画');
  strokes[strokes.length - 1].connectToNext = false;
  return {
    char,
    structure: String(raw.structure || ''),
    styleNotes: String(raw.styleNotes || ''),
    strokes,
  };
}

/**
 * 获取一个字的字形数据（优先缓存）。
 * @returns {{glyph, cached:boolean, meta?}}
 */
async function getGlyph({ char, scriptId, styleId, model = 'opus', effort, fresh = false, refine = false, onProgress, onStroke }) {
  const resolved = getStyle(scriptId, styleId);
  if (!resolved) throw new Error(`未知书体：${scriptId}`);
  const { script, style } = resolved;
  if (!ALLOWED_MODELS.has(model)) throw new Error(`不支持的模型：${model}`);
  if (!effort || !ALLOWED_EFFORTS.has(effort)) effort = DEFAULT_EFFORT;

  const variant = refine ? `${model}-refined` : model;
  const file = cachePath({ char, scriptId: script.id, styleId: style.id, model: variant });
  if (!fresh) {
    const cached = await readCache(file);
    if (cached && cached.glyph) return { glyph: cached.glyph, cached: true, meta: cached.meta };
  }

  const key = `${script.id}/${style.id}/${variant}/${char}`;
  if (inflight.has(key)) return inflight.get(key);

  const task = (async () => {
    await acquire();
    try {
      let draft = null;
      let meta;
      if (refine && !fresh) {
        // 精修可以直接基于已缓存的首稿
        const base = await readCache(cachePath({ char, scriptId: script.id, styleId: style.id, model }));
        if (base && base.glyph) draft = base.glyph;
      }
      if (!draft) {
        const prompt = buildUserPrompt({ char, script, style });
        console.log(`[claude] 生成「${char}」 ${script.name}/${style.name} (${model})…`);
        // 精修模式下首稿不流式推送（最终字形会变）
        const streamStroke = !refine && onStroke
          ? (raw, i) => { const n = normalizeStroke(raw); if (n) onStroke(n, i); }
          : undefined;
        const first = await runClaudeWithRetry({ prompt, model, effort, onStroke: streamStroke }, `「${char}」首稿`, onProgress);
        console.log(`[claude] 「${char}」完成，${Math.round(first.meta.durationMs / 1000)} 秒`);
        draft = normalizeGlyph(first.data, char);
        meta = first.meta;
        // 首稿也存一份，方便以后复用
        await writeCache(cachePath({ char, scriptId: script.id, styleId: style.id, model }), {
          glyph: draft,
          meta: { ...meta, script: script.id, style: style.id, generatedAt: new Date().toISOString() },
        });
      }
      let glyph = draft;
      if (refine) {
        const prompt = buildRefinePrompt({ char, script, style, glyph: draft });
        if (onProgress) onProgress('精修中…');
        const second = await runClaudeWithRetry({ prompt, model, effort }, `「${char}」精修`, onProgress);
        glyph = normalizeGlyph(second.data, char);
        meta = meta
          ? { ...second.meta, durationMs: meta.durationMs + second.meta.durationMs, costUsd: (meta.costUsd || 0) + (second.meta.costUsd || 0), refined: true }
          : { ...second.meta, refined: true };
      }
      const record = {
        glyph,
        meta: { ...meta, script: script.id, style: style.id, generatedAt: new Date().toISOString() },
      };
      await writeCache(file, record);
      return { glyph, cached: false, meta: record.meta };
    } finally {
      release();
      inflight.delete(key);
    }
  })();
  inflight.set(key, task);
  return task;
}

function authStatus() {
  return new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawn(CLAUDE_BIN, ['auth', 'status'], { env: childEnv(), windowsHide: true });
    } catch (err) {
      resolve({ ok: false, error: err.message });
      return;
    }
    child.stdout.on('data', (d) => (out += d));
    child.on('error', (err) => resolve({ ok: false, error: err.message }));
    child.on('close', () => {
      try {
        const j = JSON.parse(out);
        resolve({ ok: Boolean(j.loggedIn), ...j });
      } catch {
        resolve({ ok: false, error: out.trim() || 'claude auth status 无输出' });
      }
    });
  });
}

/** 列出缓存中已有的字（便于前端显示） */
async function listCached(scriptId, styleId, model) {
  const dir = path.join(CACHE_DIR, scriptId, styleId, model);
  try {
    const files = await fsp.readdir(dir);
    return files
      .filter((f) => f.endsWith('.json'))
      .map((f) => String.fromCodePoint(parseInt(f.slice(2, -5), 16)));
  } catch {
    return [];
  }
}

function ensureCacheDir() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
}

module.exports = { getGlyph, authStatus, listCached, ensureCacheDir, StrokeStreamParser, ALLOWED_MODELS, ALLOWED_EFFORTS };
