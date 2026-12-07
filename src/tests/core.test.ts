/**
 * 核心规则测试（node:test）。
 * 覆盖：编号不变性、镜像/缩放一致性、交叉 vs 转向环、命中不串号、
 * 固定时刻线长、停用检查与恢复、换线残影、对照样例与走位稿导出。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  actsReferencingString,
  lengthsAt,
  nextStringNumber,
  reassignString,
  runExportChecks,
  setKeyframeLength,
  setStringActive,
} from '../core/actions.js';
import { PUPPET_DATA, REFERENCE_SAMPLE } from '../core/data.js';
import { buildExport } from '../core/export.js';
import {
  findCrossings,
  hitTest,
  polylinesIntersect,
  screenToBack,
  stringPolyline,
  toViewPoint,
} from '../core/geometry.js';
import type { BoardData } from '../core/types.js';

const clone = (): BoardData => structuredClone(PUPPET_DATA);

describe('1. 编号不变性：绳号属于绳本身，两张图来回翻不重排', () => {
  it('换挂点、拖杆、镜像后，id 与编号保持原映射', () => {
    let d = clone();
    const before = d.strings.map((s) => [s.id, s.number] as const);
    // 线头更换
    d = reassignString(d, 'str-2', 'a-knee-r');
    // 拖杆（模拟 store.updateSlotPosition 的数据效果）
    d = {
      ...d,
      barSlots: d.barSlots.map((b) => (b.id === 'slot-2' ? { ...b, x: -40 } : b)),
    };
    const after = d.strings.map((s) => [s.id, s.number] as const);
    assert.deepEqual(after, before, '换线/拖杆后 id→编号 映射不变');

    // 新增绳取最大号 +1，旧号不复用
    const n = nextStringNumber(d);
    assert.equal(n, 7);
  });

  it('停用再恢复，绳号与动作引用都不变（无需重新连线）', () => {
    let d = clone();
    const refsBefore = actsReferencingString(d, 'str-3').map((a) => a.id);
    assert.ok(refsBefore.length > 0);
    d = setStringActive(d, 'str-3', false);
    d = setStringActive(d, 'str-3', true);
    const s3 = d.strings.find((s) => s.id === 'str-3')!;
    assert.equal(s3.number, 3);
    assert.equal(s3.active, true);
    assert.deepEqual(actsReferencingString(d, 'str-3').map((a) => a.id), refsBefore);
  });
});

describe('2. 视角镜像：后台左 = 观众右，缩放/平移不改变关系', () => {
  it('前台坐标是后台关于纵轴的镜像，y 不变', () => {
    const back = { x: -45, y: -60 };
    const front = toViewPoint(back, 'front');
    assert.deepEqual(front, { x: 45, y: -60 });
    assert.deepEqual(toViewPoint(back, 'back'), back);
  });

  it('同一屏幕几何在两个视角换算回后台坐标后，命中同一个稳定 id', () => {
    const d = clone();
    const str2 = d.strings.find((s) => s.number === 2)!;
    const pts = stringPolyline(d, str2);
    const backWorld = pts[0]!; // 杆位点
    // 后台视图：屏幕 = 世界 * 3 + (200,230)
    const trBack = { scale: 3, tx: 200, ty: 230 };
    const screen = { x: backWorld.x * 3 + 200, y: backWorld.y * 3 + 230 };
    const hitBack = hitTest(d, screenToBack(screen, 'back', trBack), 4);
    // 前台视图用不同的平移/缩放，屏幕上该点镜像出现；换算回后台应得到同一点
    const trFront = { scale: 4.2, tx: 90, ty: 120 };
    const frontWorld = toViewPoint(backWorld, 'front');
    const screenFront = { x: frontWorld.x * 4.2 + 90, y: frontWorld.y * 4.2 + 120 };
    const hitFront = hitTest(d, screenToBack(screenFront, 'front', trFront), 4);
    assert.ok(hitBack && hitFront);
    assert.equal(hitBack!.id, hitFront!.id);
    assert.equal(hitBack!.id, 'slot-2');
  });

  it('对照样例：后台左数第二根接观众右手侧，镜像后落点 x 符号翻转', () => {
    const second = REFERENCE_SAMPLE.wiring.find((w) => w.slotIndex === 1)!;
    const attach = REFERENCE_SAMPLE.attachments.find((a) => a.id === second.attachmentId)!;
    assert.equal(attach.audienceSide, 'right');
    const slot = REFERENCE_SAMPLE.slots.find((s) => s.index === 1)!;
    assert.equal(toViewPoint({ x: slot.x, y: slot.y }, 'front').x, -slot.x);
  });
});

describe('3. 交叉 vs 转向环：几何相交不等于连接', () => {
  it('内置数据存在绳间交叉，且交叉不产生共享节点', () => {
    const d = clone();
    const crossings = findCrossings(d);
    assert.ok(crossings.length >= 1, '至少有一对几何交叉');
    for (const c of crossings) {
      const a = d.strings.find((s) => s.id === c.stringA)!;
      const b = d.strings.find((s) => s.id === c.stringB)!;
      assert.notEqual(a.id, b.id);
      assert.notEqual(a.toAttachmentId, b.toAttachmentId);
      assert.notEqual(a.fromSlotId, b.fromSlotId);
    }
  });

  it('经过转向环的绳是同一根绳的连续折线（环两侧 id/编号相同）', () => {
    const d = clone();
    const s3 = d.strings.find((s) => s.number === 3)!;
    assert.equal(s3.route.length, 1);
    const pts = stringPolyline(d, s3);
    // 杆位 -> 环 -> 挂点，共 3 个顶点
    assert.equal(pts.length, 3);
    const ring = d.guideRings[0]!;
    assert.deepEqual(pts[1], { x: ring.x, y: ring.y });
    // 折线自身相交检测不会把环拐点当成两根绳的交叉
    assert.equal(polylinesIntersect(pts, pts), false);
  });

  it('交叉检测把共享端点（同杆位/同挂点）排除，不误报为交叉', () => {
    const d = clone();
    // 最小数据集：只保留两根绳，共杆位、同走向，只在端点相接，中间不相交
    const minimal: BoardData = {
      ...d,
      strings: [
        { id: 'str-a', number: 1, fromSlotId: 'slot-1', toAttachmentId: 'a-knee-l', route: [], active: true },
        { id: 'str-b', number: 2, fromSlotId: 'slot-1', toAttachmentId: 'a-hand-l', route: [], active: true },
      ],
      ghosts: [],
      acts: [],
    };
    assert.deepEqual(findCrossings(minimal), []);
  });
});

describe('4. 命中测试：编号由 id 反查，不按相邻位置推断', () => {
  it('点在绳身上返回该绳编号；旁边的绳不会冒领', () => {
    const d = clone();
    const s1 = d.strings.find((s) => s.number === 1)!;
    const mid = (() => {
      const pts = stringPolyline(d, s1);
      return { x: (pts[0]!.x + pts[1]!.x) / 2, y: (pts[0]!.y + pts[1]!.y) / 2 };
    })();
    const hit = hitTest(d, mid, 1.5);
    assert.equal(hit?.kind, 'string');
    assert.equal(hit?.id, 'str-1');
    assert.equal(hit?.stringNumber, 1);
  });

  it('杆位重排后，命中杆位仍返回同一个 slot id，绳号不串给相邻线', () => {
    let d = clone();
    d = {
      ...d,
      barSlots: d.barSlots.map((b) => (b.id === 'slot-1' ? { ...b, x: -74 } : b)),
    };
    const slot1 = d.barSlots.find((b) => b.id === 'slot-1')!;
    const hit = hitTest(d, { x: slot1.x, y: slot1.y }, 1);
    assert.equal(hit?.id, 'slot-1');
    const owner = d.strings.find((s) => s.fromSlotId === 'slot-1')!;
    assert.equal(owner.number, 1);
  });

  it('停用绳不参与命中测试', () => {
    let d = clone();
    d = setStringActive(d, 'str-2', false);
    const s2 = d.strings.find((s) => s.number === 2)!;
    const pts = stringPolyline(d, s2);
    const mid = { x: (pts[0]!.x + pts[1]!.x) / 2, y: (pts[0]!.y + pts[1]!.y) / 2 };
    const hit = hitTest(d, mid, 1.5);
    assert.ok(hit === null || hit.id !== 'str-2');
  });
});

describe('5. 固定时刻线长：按绳号存储，插值与编辑不改动编号', () => {
  it('关键帧给出每根绳的绝对线长，中间时刻线性插值', () => {
    const d = clone();
    const wave = d.acts.find((a) => a.id === 'act-wave')!;
    const at0 = lengthsAt(wave, 0);
    const at1 = lengthsAt(wave, 1);
    const atHalf = lengthsAt(wave, 0.5);
    assert.equal(at0['str-3'], 90);
    assert.equal(at1['str-3'], 65);
    assert.ok(Math.abs(atHalf['str-3']! - 77.5) < 1e-9);
  });

  it('编辑线长后编号映射保持不变', () => {
    let d = clone();
    d = setKeyframeLength(d, 'act-wave', 1, 'str-3', 60);
    const wave = d.acts.find((a) => a.id === 'act-wave')!;
    const kf1 = wave.keyframes.find((k) => k.t === 1)!;
    assert.equal(kf1.lengths['str-3'], 60);
    assert.equal(d.strings.find((s) => s.id === 'str-3')!.number, 3);
  });
});

describe('6. 停用绳的导出检查', () => {
  it('停用仍被动作引用 -> 错误项，并列出动作', () => {
    let d = clone();
    d = setStringActive(d, 'str-3', false);
    const issues = runExportChecks(d);
    const err = issues.find((i) => i.code === 'inactive-still-referenced');
    assert.ok(err);
    assert.equal(err!.level, 'error');
    assert.ok(err!.actIds!.includes('act-wave'));
  });

  it('停用且无动作引用 -> 无错误；恢复后引用仍在', () => {
    let d = clone();
    // 造一根没有任何动作引用的绳再停用
    d = {
      ...d,
      strings: [
        ...d.strings,
        { id: 'str-spare', number: 7, fromSlotId: 'slot-6', toAttachmentId: 'a-back', route: [], active: false },
      ],
    };
    const issues = runExportChecks(d);
    assert.ok(!issues.some((i) => i.code === 'inactive-still-referenced'));
    d = setStringActive(d, 'str-spare', true);
    assert.equal(d.strings.find((s) => s.id === 'str-spare')!.active, true);
  });

  it('悬空挂点/环引用报错', () => {
    const d = clone();
    d.strings[0]!.toAttachmentId = 'a-missing';
    d.strings[1]!.route = [{ ringId: 'ring-missing' }];
    const issues = runExportChecks(d);
    assert.ok(issues.some((i) => i.code === 'dangling-attachment'));
    assert.ok(issues.some((i) => i.code === 'dangling-ring'));
  });
});

describe('7. 换线残影：旧挂点保留可读提示，动作不重连', () => {
  it('改接后旧挂点生成 ghost，绳号不变，动作 keyframe 仍引用原 stringId', () => {
    let d = clone();
    const refsBefore = actsReferencingString(d, 'str-2').map((a) => a.id);
    d = reassignString(d, 'str-2', 'a-knee-r');
    const s2 = d.strings.find((s) => s.id === 'str-2')!;
    assert.equal(s2.number, 2);
    assert.equal(s2.toAttachmentId, 'a-knee-r');
    const ghost = d.ghosts.find((g) => g.stringId === 'str-2')!;
    assert.equal(ghost.oldAttachmentId, 'a-hand-l');
    assert.match(ghost.note, /左手/);
    assert.deepEqual(actsReferencingString(d, 'str-2').map((a) => a.id), refsBefore);
  });

  it('再次改接同一根绳，残影更新而不是堆积', () => {
    let d = clone();
    d = reassignString(d, 'str-2', 'a-knee-l');
    d = reassignString(d, 'str-2', 'a-knee-r');
    const ghosts = d.ghosts.filter((g) => g.stringId === 'str-2');
    assert.equal(ghosts.length, 1);
    assert.equal(ghosts[0]!.oldAttachmentId, 'a-knee-l');
  });
});

describe('8. 走位稿导出', () => {
  it('Markdown 含编号总表、交叉/环说明、固定时刻、对照样例', () => {
    const d = clone();
    const out = buildExport(d);
    assert.equal(out.hasErrors, false);
    assert.match(out.markdown, /# 排练走位稿/);
    assert.match(out.markdown, /#1/);
    assert.match(out.markdown, /转向环/);
    assert.match(out.markdown, /交叉/);
    assert.match(out.markdown, /后台从左数第 2 根/);
    assert.match(out.markdown, /观众右手侧/);
    // JSON 是合法的且包含原始数据与视角规则
    const parsed = JSON.parse(out.json);
    assert.equal(parsed.data.strings.length, d.strings.length);
    assert.match(parsed.viewRule, /mirror/);
  });

  it('内置数据自带一条换线残影，导出时给出警告', () => {
    const d = clone();
    assert.ok(d.ghosts.some((g) => g.stringNumber === 5));
    const out = buildExport(d);
    assert.ok(out.markdown.includes('换线残影'));
    assert.ok(JSON.parse(out.json).exportIssues.some((i: { code: string }) => i.code === 'ghost-pending'));
  });
});
