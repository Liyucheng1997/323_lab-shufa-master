// 用本机 claude CLI 试提示词：node tools/dev/prompt-test.mjs theme "雪夜访友不遇"
import { spawn } from 'node:child_process';
import { DIRECTOR, directorPrompt } from '../../js/prompts.js';
const [mode, arg, style = 'xingshu', mood = ''] = process.argv.slice(2);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE/.test(k)));
const T = Date.now(); let first = 0, plan = 0, buf = '';
const p = spawn('claude', ['-p', '--no-session-persistence', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--model', 'claude-opus-5-6', '--effort', process.env.EFFORT || 'low', '--tools', '', '--system-prompt', DIRECTOR], { env });
p.stdin.end(directorPrompt({ mode, text: arg, theme: arg, mood, style, format: 'auto', paper: 'xuan', today: '丙午年冬月', name: '' }));
let line = ''; p.stdout.on('data', (d) => { line += d; const L = line.split('\n'); line = L.pop(); for (const l of L) { try { const e = JSON.parse(l); const t = e.event?.delta?.text; if (t) { first ||= Date.now() - T; buf += t; if (!plan && buf.includes('\n')) plan = Date.now() - T; } if (e.type === 'result') console.log(buf + `\n--- 首字 ${first}ms 首行 ${plan}ms 总 ${Date.now() - T}ms out=${e.usage.output_tokens} in=${e.usage.input_tokens + (e.usage.cache_read_input_tokens||0)+(e.usage.cache_creation_input_tokens||0)}`); } catch {} } });
p.stderr.on('data', (d) => process.stderr.write(d));
