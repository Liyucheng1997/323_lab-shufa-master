/** Claude API：浏览器直连 api.anthropic.com，密钥只留在本机。 */
import Anthropic from '../vendor/anthropic.js';
import { parseChar } from './parse.js';
import { DIRECTOR, CRITIC, directorPrompt } from './prompts.js';

export const MODEL = 'claude-opus-5-6';
const PRICE = { in: 4 / 1e6, out: 20 / 1e6, read: 0.2 / 1e6, write: 5 / 1e6 };
const SLOT = 'moyun.key';

let key = sessionStorage.getItem(SLOT) || localStorage.getItem(SLOT) || '';
export const hasKey = () => !!key;
export const keyHint = () => (key ? `${key.slice(0, 7)}…${key.slice(-4)}` : '');
export const remembered = () => !!localStorage.getItem(SLOT);
export function setKey(k, remember) {
  key = k.trim();
  sessionStorage.removeItem(SLOT); localStorage.removeItem(SLOT);
  if (key) (remember ? localStorage : sessionStorage).setItem(SLOT, key);
}

const make = (k = key) => new Anthropic({ apiKey: k, dangerouslyAllowBrowser: true, maxRetries: 2 });

/** 查询模型信息（不产生费用），确认密钥可用 */
export async function verify(k) { await make(k.trim()).models.retrieve(MODEL); }

export function explain(e) {
  if (e instanceof Anthropic.APIUserAbortError) return '';
  if (e instanceof Anthropic.AuthenticationError) return 'API 密钥无效，请检查后重新填写。';
  if (e instanceof Anthropic.PermissionDeniedError) return '这个密钥没有权限使用 Claude Opus 5.6，或所在组织不允许浏览器直连。';
  if (e instanceof Anthropic.NotFoundError) return '这个账号暂时用不了 Claude Opus 5.6。';
  if (e instanceof Anthropic.RateLimitError) return '请求太频繁或额度已满，稍等片刻再试。';
  if (e instanceof Anthropic.APIConnectionError) return '连不上 api.anthropic.com，请检查网络或代理。';
  if (e instanceof Anthropic.BadRequestError) return /credit balance/i.test(e.message) ? '账户余额不足，请到 Claude Console 充值。' : `请求被拒绝：${e.error?.error?.message || e.message}`;
  if (e instanceof Anthropic.APIError) return e.status === 529 || /overloaded/i.test(e.message) ? 'Claude 服务繁忙，稍后再试。' : `Claude 服务出错（${e.status || '网络'}）。`;
  return e.message || String(e);
}

const cost = (u) => (u.input_tokens || 0) * PRICE.in + (u.output_tokens || 0) * PRICE.out + (u.cache_read_input_tokens || 0) * PRICE.read + (u.cache_creation_input_tokens || 0) * PRICE.write;

async function stream({ system, content, onText, signal }) {
  const s = make().beta.messages.stream({
    model: MODEL, max_tokens: 32000,
    output_config: { effort: 'low' },          // 章法是直觉活，低思考深度就够，换来速度
    betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
    system, messages: [{ role: 'user', content }],
  }, { signal });
  s.on('text', onText);
  const m = await s.finalMessage();
  if (m.stop_reason === 'refusal') throw new Error('Claude 婉拒了这个题目，换个说法试试。');
  if (m.stop_reason === 'max_tokens') throw new Error('内容太长，只写了一部分。');
  return { tokens: (m.usage.output_tokens || 0) + (m.usage.input_tokens || 0), cost: cost(m.usage), model: m.model };
}

/** 请 Claude 布局。onPlan 收到整幅安排，onChar 逐字收到 */
export async function direct(req, { onPlan, onChar, signal }) {
  const started = performance.now();
  let buf = '', plan = null, n = 0, first = 0;
  const line = (raw) => {
    const t = raw.trim().replace(/,$/, '');
    if (!t || !/^[{[]/.test(t)) return;
    let v; try { v = JSON.parse(t); } catch { return; }
    if (!Array.isArray(v)) { if (!plan) { plan = v; first = performance.now() - started; onPlan?.(plan); } return; }
    const d = parseChar(v);
    if (d) onChar?.(n++, d);
  };
  const r = await stream({ system: DIRECTOR, content: directorPrompt(req), signal, onText: (t) => { buf += t; const L = buf.split('\n'); buf = L.pop(); L.forEach(line); } });
  line(buf);
  if (!plan && !n) throw new Error('Claude 没有给出可用的安排，请再试一次。');
  return { ...r, ms: performance.now() - started, first, chars: n };
}

/** 临帖点评：传一张范字 | 习作 对照图 */
export function critique({ image, ch, style, facts }, { onText, signal }) {
  let all = '';
  return stream({
    system: CRITIC, signal,
    content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: image } },
      { type: 'text', text: `这个字是「${ch}」，范字是${style}。程序粗略量到：${facts}。这些数字只供参考，以你看到的为准。` },
    ],
    onText: (t) => { all += t; onText(all); },
  });
}
