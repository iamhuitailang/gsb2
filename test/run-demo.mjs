/* 命令行跑通固定样例：node test/run-demo.mjs */
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const R = require('../js/reducer.js');

// 模拟浏览器环境，加载与页面完全相同的 demo.js
globalThis.window = globalThis;
globalThis.PodiumReducer = R; // UMD 在 Node 下走 module.exports，这里补挂到全局
require('../demo/demo.js');

const demo = globalThis.PodiumDemo;
let state = R.initialState();
let failures = 0;

demo.steps.forEach((step, i) => {
  const action = step.action(state);
  if (action && action.type !== '__noop__') state = R.reducer(state, action);
  const invErrs = R.checkInvariants(state);
  const result = step.check(state);
  const ok = result.ok && invErrs.length === 0;
  if (!ok) failures += 1;
  console.log(`${ok ? '✓' : '✗'} ${String(i + 1).padStart(2, ' ')}. ${step.title}`);
  result.detail.split('\n').forEach((line) => console.log(`     ${line}`));
  if (invErrs.length) console.log(`     不变量失败: ${invErrs.join('；')}`);
});

console.log(`\n共 ${demo.steps.length} 步，失败 ${failures} 步，变动记录 ${state.log.length} 条`);
assert.equal(failures, 0, '固定样例存在失败步骤');
