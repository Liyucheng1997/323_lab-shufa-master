// 把 prompt-test 的原始输出收成首页示例：node tools/make_demos.mjs out1.txt out2.txt …
import fs from 'node:fs'; import { parseChar } from '../js/parse.js'; import { pack } from '../js/share.js';
const out = process.argv.slice(2).map((f) => {
  const L = fs.readFileSync(f, 'utf8').split('\n').filter((l) => /^[{[]"/.test(l)).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  return { ...L.find((x) => !Array.isArray(x)), dirs: L.filter(Array.isArray).map((a) => pack(parseChar(a))) };
});
fs.writeFileSync(new URL('../js/demos.js', import.meta.url), '/** 首页示例：都是 Claude Opus 5.6 的原始安排，未经修改。由 tools/make_demos.mjs 生成。 */\nexport const DEMOS = [\n' + out.map((o) => '  ' + JSON.stringify(o)).join(',\n') + '\n];\n');
console.log(out.map((o) => o.text.replace(/\n/g, ' / ') + ' ' + o.dirs.length));
