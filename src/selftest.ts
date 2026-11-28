// 无浏览器的自测：npm test
// 验证预置点归属、兄弟层洞不互穿、隐藏/恢复无残留、旋转前后逐点结果。

import { buildScene, evalChain, ownerAt, flatten, Check } from './scene.js';

let failures = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`  ok  ${msg}`);
  } else {
    failures++;
    console.error(`  FAIL ${msg}`);
  }
}

function reportPoint(scene: ReturnType<typeof buildScene>, x: number, y: number): string {
  const owner = ownerAt(scene.root, { x, y });
  return `#${owner}`;
}

const scene = buildScene();
const { root, layerB, presets } = scene;

console.log('== 旋转前预置点 ==');
for (const p of presets) {
  const owner = ownerAt(root, { x: p.x, y: p.y });
  assert(owner === p.expect, `${p.label} (${p.x},${p.y}) -> #${owner}，预期 #${p.expect}`);
}

console.log('== 隐藏再恢复 B（不应残留旧遮挡） ==');
const overlap = { x: 240, y: 200 };
const holeUnderB = { x: 240, y: 250 };
assert(ownerAt(root, overlap) === 4, `交叠点归 B：#${ownerAt(root, overlap)}`);
layerB.visible = false;
assert(ownerAt(root, overlap) === 2, `隐藏 B 后交叠点归 A：#${ownerAt(root, overlap)}`);
assert(ownerAt(root, holeUnderB) === 1, `隐藏 B 后 A 的洞露到根层：#${ownerAt(root, holeUnderB)}`);
layerB.visible = true;
assert(ownerAt(root, overlap) === 4, `恢复 B 后交叠点重新归 B：#${ownerAt(root, overlap)}`);
assert(ownerAt(root, holeUnderB) === 4, `恢复 B 后洞上点重新归 B：#${ownerAt(root, holeUnderB)}`);

console.log('== 命中报告的轨迹（P5：落在 A 的洞里但被 B 盖住） ==');
{
  const checks: Check[] = [];
  const p = { x: 240, y: 250 };
  evalChain(scene.layers.find((l) => l.id === 2)!, p, checks);
  const failedHole = checks.find((c) => !c.pass && c.label.includes('洞'));
  assert(!!failedHole, `A 的轨迹里记录了洞失败：${checks.map((c) => `${c.label}${c.pass ? '✓' : '✗'}`).join(' ')}`);
}

console.log('== 旋转 B +35° 后逐点对比 ==');
layerB.transform.rot = (35 * Math.PI) / 180;
let changed = 0;
for (const p of presets) {
  const after = ownerAt(root, { x: p.x, y: p.y });
  const mark = after === p.expect ? ' ' : '*';
  if (after !== p.expect) changed++;
  console.log(`  ${mark} ${p.label}: 旋转前 #${p.expect} -> 旋转后 #${after}`);
}
assert(changed > 0, `旋转后至少部分点归属发生变化（${changed} 个）`);
// 旋转后不变式：与 B 无关的点不受影响
assert(ownerAt(root, { x: 443, y: 240 }) === 0, '圆窗外仍是背景');
assert(ownerAt(root, { x: 178, y: 226 }) === 1, 'A洞1中心仍露到根层');
assert(ownerAt(root, { x: 138, y: 300 }) === 3, 'A内菱形不受影响');

console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`);
if (failures > 0) throw new Error(`${failures} 项失败`);
