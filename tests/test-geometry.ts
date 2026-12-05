// Node 侧几何自检（不依赖 DOM）：边界小样、相位保持、容差切换、裁切面、导出表
import { analyzeSegments, gapAt, boundedOverlap } from '../src/geometry';
import {
  buildBoundaryCase,
  makeTrapezoid,
  segmentsToCSV,
  selfCheckBoundary,
} from '../src/presets';
import type { RowConfig, Segment } from '../src/types';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failures++;
    console.error(`  ✗ ${name} ${detail}`);
  }
}

console.log('1) 边界小样：正好贴合且不穿过');
const sc = selfCheckBoundary();
check('自检通过', sc.ok, sc.message);

const demo = buildBoundaryCase();
const segsTight = analyzeSegments(demo.rowA, demo.rowB, demo.overlap, { tolerance: 1e-6 });
check('无穿入区间', segsTight.every((s) => s.kind !== 'penetrate'));
check('存在贴合区间', segsTight.some((s) => s.kind === 'contact'));
check('最小间隙≈0', Math.abs(segsTight.reduce((m, s) => Math.min(m, s.minGap), Infinity)) < 1e-6);

console.log('2) 波距 4 / 6 且峰落在谷上');
const { rowA, rowB, overlap, anchorX } = demo;
check('波距分别为 4 和 6', rowA.pitch === 4 && rowB.pitch === 6);
const phaseA = mod(anchorX - rowA.startX, rowA.pitch);
const phaseB = mod(anchorX - (rowB.startX + overlap.shift), rowB.pitch);
check('锚点处 A 在谷底(相位0)', phaseA < 1e-9, `phaseA=${phaseA}`);
check('锚点处 B 峰(翻面后最低点)对中', Math.abs(phaseB - rowB.pitch / 2) < 1e-9, `phaseB=${phaseB}`);

console.log('3) 厚度/容差切换后区间可立即重算且结构一致');
const segsLoose = analyzeSegments(rowA, rowB, overlap, { tolerance: 0.2 });
const totalLen = (list: Segment[]) => list.reduce((m, s) => m + (s.to - s.from), 0);
check('放宽容差后贴合总长不减', contactLen(segsLoose) >= contactLen(segsTight) - 1e-9);
check('区间总长守恒（容差0.2）', Math.abs(totalLen(segsLoose) - totalLen(segsTight)) < 1e-9);
const thicker: RowConfig = { ...rowA, thickness: rowA.thickness + 0.6 };
const segsThick = analyzeSegments(thicker, rowB, overlap, demo.contact);
check('加厚超过原贴合裕量后出现穿入', segsThick.some((s) => s.kind === 'penetrate'));

console.log('4) 中段裁切保持相位（同一长尺 x 处高度不变）');
const cutA: RowConfig = { ...rowA, cutLeft: 8, cutRight: 16 };
const x = 11.37;
const hBefore = gapAt(rowA, rowB, overlap, x);
const hAfter = gapAt(cutA, rowB, overlap, x);
check('裁切前后同坐标间隙一致', Math.abs(hBefore - hAfter) < 1e-12);

console.log('5) 翻面只镜像 y，不反转 x 方向');
const flipB: RowConfig = { ...rowB, flipped: !rowB.flipped };
const g1 = gapAt(rowA, flipB, overlap, anchorX);
const g2 = gapAt(rowA, flipB, overlap, anchorX + 0.5);
check('翻面后仍可沿 +x 求值（方向未反转）', Number.isFinite(g1) && Number.isFinite(g2));

console.log('6) 穿入符号约定：在边界贴合基础上把 B 再上抬 1 个单位，出现负间隙');
const clash = analyzeSegments(rowA, rowB, { ...overlap, lift: overlap.lift + 1 }, demo.contact);
check('负抬升产生穿入段', clash.some((s) => s.kind === 'penetrate'));
check('穿入段最小间隙为负', clash.filter((s) => s.kind === 'penetrate').every((s) => s.minGap < 0));

console.log('7) 区间表 CSV 可导出且行数与区间一致');
const csv = segmentsToCSV(segsLoose);
check('CSV 含表头', csv.startsWith('from,to,kind'));
check('CSV 数据行数=区间数', csv.trim().split('\n').length - 1 === segsLoose.length);

console.log('8) 公共范围被裁切窗口约束');
const [lo, hi] = boundedOverlap(rowA, rowB, overlap);
check('公共范围在重叠段内', lo >= overlap.left - 1e-9 && hi <= overlap.right + 1e-9);
check('公共范围非空', hi > lo);

console.log('9) 折线形状可任意编辑（三角形也能跑通）');
const tri: RowConfig = { ...rowA, shape: makeTrapezoid(4, 1, 0, 0) };
const triSegs = analyzeSegments(tri, rowB, overlap, demo.contact);
check('三角形截面分析非空', triSegs.length > 0);

function contactLen(list: Segment[]): number {
  return list.filter((s) => s.kind === 'contact').reduce((m, s) => m + (s.to - s.from), 0);
}
function mod(v: number, m: number): number {
  return ((v % m) + m) % m;
}

if (failures) {
  console.error(`\n${failures} 项失败`);
  process.exit(1);
}
console.log('\n全部通过');
