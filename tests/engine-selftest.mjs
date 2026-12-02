/* 引擎纯逻辑自检: node tests/engine-selftest.mjs
 * 覆盖需求第 5 条样例(整段/逐格一致)、半程换向、止挡守恒、双方案分叉等 17 项 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { runSelfTest } = require('../engine.js');

const r = runSelfTest();
for (const x of r.results) {
  console.log(`${x.pass ? 'PASS' : 'FAIL'}  ${x.name}${x.detail ? `  (${x.detail})` : ''}`);
}
console.log(r.pass ? `\n全部通过 (${r.results.length} 项)` : `\n存在失败`);
process.exit(r.pass ? 0 : 1);
