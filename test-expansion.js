const L = require('./expansion.js');

const score = {
  title: '样例谱',
  totalMeasures: 32,
  pages: Array.from({ length: 8 }, (_, i) => ({ no: i + 1, from: i * 4 + 1, to: i * 4 + 4 })),
};

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('ok  -', name); }
  else { fail++; console.log('FAIL-', name, extra ?? ''); }
}

// 1. 样例: 反复 5-12 x2, 跳过 17-20 (第5页)
const dirs = [
  { id: 'r1', type: 'repeat', from: 5, to: 12, times: 2 },
  { id: 's1', type: 'skip', from: 17, to: 20 },
];
let r = L.expand(score, dirs);
check('样例展开无错误', r.errors.length === 0, r.errors);
const expectVisits = [1,2,3,4, 5,6,7,8,9,10,11,12, 5,6,7,8,9,10,11,12, 13,14,15,16, 21,22,23,24,25,26,27,28,29,30,31,32];
check('样例小节序列正确', JSON.stringify(r.visits) === JSON.stringify(expectVisits), r.visits);
const ev = L.buildEvents(score, r.visits);
check('样例页序 1,2,3,2,3,4,6,7,8',
  JSON.stringify(ev.map(e => e.page)) === JSON.stringify([1,2,3,2,3,4,6,7,8]), ev.map(e=>e.page));
check('第2页出现2次且occ区分', ev[1].occ === 1 && ev[3].occ === 2 && ev[1].page === 2 && ev[3].page === 2);
check('第5页被跳过不出现在展开中', !ev.some(e => e.page === 5));
check('跳过提示出现', L.turnHint(score, ev, 6).includes('跳过第5页'), L.turnHint(score, ev, 6));
check('回跳提示出现', L.turnHint(score, ev, 3).includes('回跳'));

// 2. 返始
r = L.expand(score, [{ id: 'd1', type: 'dacapo', at: 16, to: 1 }]);
check('返始: 1..16 后再 1..32', r.visits.length === 48 && r.visits[16] === 1 && r.visits[15] === 16, r.visits && r.visits.length);

// 3. 跳到不存在的小节
r = L.expand(score, [{ id: 'd2', type: 'dacapo', at: 16, to: 99 }]);
check('返始到不存在小节报错并指明指令', r.visits === null && r.errors.some(e => e.includes('第99小节') && e.includes('返始')), r.errors);
r = L.expand(score, [{ id: 'r9', type: 'repeat', from: 30, to: 40, times: 2 }]);
check('反复终点超出报错', r.visits === null && r.errors.some(e => e.includes('反复段')), r.errors);

// 4. 反复范围穿插
r = L.expand(score, [
  { id: 'a', type: 'repeat', from: 5, to: 12, times: 2 },
  { id: 'b', type: 'repeat', from: 9, to: 16, times: 2 },
]);
check('穿插反复报错并列出两条指令', r.visits === null && r.errors.some(e => e.includes('穿插') && e.includes('5–12') && e.includes('9–16')), r.errors);

// 5. 嵌套反复正常
r = L.expand(score, [
  { id: 'out', type: 'repeat', from: 1, to: 8, times: 2 },
  { id: 'in', type: 'repeat', from: 3, to: 4, times: 2 },
]);
check('嵌套反复: 每遍内层都重复, 之后继续到结尾', JSON.stringify(r.visits) === JSON.stringify(
  [1,2,3,4,3,4,5,6,7,8, 1,2,3,4,3,4,5,6,7,8, ...Array.from({length:24},(_,i)=>i+9)]), r.visits);

// 6. 提示单导出
const cue = L.buildCueSheet(score, dirs, expectVisits, ev);
check('提示单含页序/反复/跳过信息', cue.includes('第2页(第2次)') && cue.includes('反复段 第5–12小节 ×2') && cue.includes('跳过 第17–20小节'), cue);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
