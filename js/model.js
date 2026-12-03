/*
 * 双指绘画教室演示 —— 纯逻辑状态机（不依赖 DOM）
 *
 * 角色在手指落下的瞬间按起手区域确定，之后只按指针 id 追踪，
 * 两根手指交叉移动也不会互换身份。
 *
 * 坐标约定：
 *   屏幕坐标 = 画板内像素坐标
 *   纸面坐标 = 画纸自身坐标系（参考点的“纸面位置”以此为准）
 *   screen = paper.x + tx + paperX * scale
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TouchModel = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const ROLE = { IDLE: 'idle', PAPER: 'paper', REF: 'ref' };
  const ROLE_TEXT = { idle: '空闲', paper: '捏纸', ref: '参考点' };
  const HIT_RADIUS = 22;   // 参考点命中半径（屏幕 px）
  const GRIP_WIDTH = 18;   // 纸边可捏区域宽度（纸面 px）

  function createModel() {
    const board = { w: 760, h: 520 };
    const paper = {
      x: 150, y: 100, w: 420, h: 300,
      // 已确认的变换（平移/缩放），回弹与取消都回到这里
      committed: { tx: 0, ty: 0, scale: 1 },
      tx: 0, ty: 0, scale: 1,
    };
    // 参考点：ox/oy 是原始纸面坐标，x/y 是当前纸面坐标，s* 即纸上位移
    const refs = [
      { id: 'R1', ox: 110, oy: 90,  x: 110, y: 90,  sx: 0, sy: 0 },
      { id: 'R2', ox: 260, oy: 170, x: 260, y: 170, sx: 0, sy: 0 },
      { id: 'R3', ox: 150, oy: 235, x: 150, y: 235, sx: 0, sy: 0 },
    ];

    const model = {
      board, paper, refs,
      fingers: new Map(),   // id -> finger，身份只认 id
      paperFinger: null,    // 正在捏纸的手指 id
      activeRef: null,      // 正在拖动的参考点手势快照
      log: [],
      tick: 0,
      listeners: [],
    };

    const paperX = () => paper.x + paper.tx;
    const paperY = () => paper.y + paper.ty;

    model.toScreen = function (px, py) {
      return [paperX() + px * paper.scale, paperY() + py * paper.scale];
    };
    model.toPaper = function (sx, sy) {
      return [(sx - paperX()) / paper.scale, (sy - paperY()) / paper.scale];
    };

    function emit(entry) {
      entry.tick = ++model.tick;
      model.log.push(entry);
      model.listeners.forEach((fn) => fn(entry));
    }
    model.onEvent = (fn) => model.listeners.push(fn);

    function hitRef(sx, sy) {
      let best = null;
      let bestD = HIT_RADIUS;
      for (const r of refs) {
        const [rx, ry] = model.toScreen(r.x, r.y);
        const d = Math.hypot(sx - rx, sy - ry);
        if (d <= bestD) { bestD = d; best = r; }
      }
      return best;
    }

    function hitGrip(sx, sy) {
      const [px, py] = model.toPaper(sx, sy);
      if (py < 0 || py > paper.h) return false;
      return px >= 0 && px <= GRIP_WIDTH || px >= paper.w - GRIP_WIDTH && px <= paper.w;
    }

    function beginPaper(f) {
      model.paperFinger = f.id;
      f.role = ROLE.PAPER;
      // 记住捏住的纸面点，移动时让该点始终跟随手指
      f.grabX = (f.x - paperX()) / paper.scale;
      f.grabY = (f.y - paper.y - paper.ty) / paper.scale;
    }

    function beginRef(f, ref) {
      f.role = ROLE.REF;
      // 关键：按“开始拖动时”的纸面变换定格坐标映射，
      // 之后画纸回弹/平移都不影响这次参考点拖动的纸面位移。
      model.activeRef = {
        fingerId: f.id,
        refId: ref.id,
        scale: paper.scale,
        baseX: ref.x,
        baseY: ref.y,
        startX: f.x,
        startY: f.y,
      };
    }

    function otherFingersDown(id) {
      let n = 0;
      for (const fid of model.fingers.keys()) if (fid !== id) n++;
      return n;
    }

    function revertPaper() {
      paper.tx = paper.committed.tx;
      paper.ty = paper.committed.ty;
      paper.scale = paper.committed.scale;
    }
    function commitPaper() {
      paper.committed.tx = paper.tx;
      paper.committed.ty = paper.ty;
      paper.committed.scale = paper.scale;
    }
    function revertRef() {
      const a = model.activeRef;
      const ref = refs.find((r) => r.id === a.refId);
      ref.x = a.baseX;
      ref.y = a.baseY;
      ref.sx = ref.x - ref.ox;
      ref.sy = ref.y - ref.oy;
      model.activeRef = null;
    }

    model.handle = function (ev) {
      const { type, id } = ev;
      const x = ev.x | 0;
      const y = ev.y | 0;

      if (type === 'down') {
        if (model.fingers.has(id)) return;
        const f = { id, x, y, startX: x, startY: y, role: ROLE.IDLE, down: true };
        model.fingers.set(id, f);

        const ref = hitRef(x, y);
        if (ref && !model.activeRef) {
          beginRef(f, ref);
        } else if (hitGrip(x, y) && !model.paperFinger) {
          beginPaper(f);
        }
        emit({ type, id, role: f.role, x, y, note: roleNote(f) });
        return;
      }

      const f = model.fingers.get(id);
      if (!f) return; // 身份不明的移动直接忽略

      if (type === 'move') {
        f.x = x; f.y = y;
        let note = '';
        if (f.role === ROLE.PAPER) {
          paper.tx = x - paper.x - f.grabX * paper.scale;
          paper.ty = y - paper.y - f.grabY * paper.scale;
          note = `画纸平移 (${Math.round(paper.tx)}, ${Math.round(paper.ty)})`;
        } else if (f.role === ROLE.REF) {
          const a = model.activeRef;
          const ref = refs.find((r) => r.id === a.refId);
          const dx = (x - a.startX) / a.scale;
          const dy = (y - a.startY) / a.scale;
          ref.x = a.baseX + dx;
          ref.y = a.baseY + dy;
          ref.sx = ref.x - ref.ox;
          ref.sy = ref.y - ref.oy;
          note = `参考点 ${ref.id} 纸上位移 (${ref.sx.toFixed(1)}, ${ref.sy.toFixed(1)})`;
        }
        emit({ type, id, role: f.role, x, y, note });
        return;
      }

      if (type === 'up' || type === 'cancel') {
        const cancel = type === 'cancel';
        let note = '';
        if (f.role === ROLE.PAPER) {
          if (cancel) {
            revertPaper();
            note = '系统取消：画纸回到本次手势之前';
          } else if (otherFingersDown(id) > 0) {
            revertPaper();
            note = '先松开捏纸手，画纸回弹到已确认位置';
          } else {
            commitPaper();
            note = '画纸平移已确认';
          }
          model.paperFinger = null;
        } else if (f.role === ROLE.REF) {
          const a = model.activeRef;
          const ref = refs.find((r) => r.id === a.refId);
          if (cancel) {
            revertRef();
            note = `系统取消：参考点 ${ref.id} 恢复到拖动前（位移归零）`;
          } else {
            ref.sx = ref.x - ref.ox;
            ref.sy = ref.y - ref.oy;
            note = `参考点 ${ref.id} 新位置已确认，纸上位移 (${ref.sx.toFixed(1)}, ${ref.sy.toFixed(1)})`;
            model.activeRef = null;
          }
        }
        model.fingers.delete(id);
        emit({ type, id, role: f.role, x, y, note });
        return;
      }
    };

    // 没有指定 id 的系统级取消：撤销当前尚未确认的那只手
    model.cancelCurrent = function () {
      if (model.activeRef) model.handle({ type: 'cancel', id: model.activeRef.fingerId });
      else if (model.paperFinger) model.handle({ type: 'cancel', id: model.paperFinger });
    };

    // 以画板上某点为锚缩放，立即作为已确认变换
    model.zoomAt = function (factor, cx, cy) {
      const [px, py] = model.toPaper(cx, cy);
      paper.scale = Math.min(3, Math.max(0.4, paper.scale * factor));
      paper.tx = cx - paper.x - px * paper.scale;
      paper.ty = cy - paper.y - py * paper.scale;
      commitPaper();
      emit({ type: 'zoom', id: '-', role: '-', x: cx | 0, y: cy | 0, note: `缩放至 ${paper.scale.toFixed(2)}` });
    };

    model.snapshot = function () {
      return JSON.stringify({
        paper, refs,
        fingers: [...model.fingers.values()],
        paperFinger: model.paperFinger,
        activeRef: model.activeRef,
        tick: model.tick,
      });
    };
    model.restore = function (s) {
      const d = JSON.parse(s);
      Object.assign(paper, d.paper);
      d.refs.forEach((r, i) => Object.assign(refs[i], r));
      model.fingers = new Map(d.fingers.map((f) => [f.id, f]));
      model.paperFinger = d.paperFinger;
      model.activeRef = d.activeRef;
      model.tick = d.tick;
      model.log = [];
    };

    model.reset = function () {
      paper.tx = paper.ty = 0;
      paper.scale = 1;
      paper.committed = { tx: 0, ty: 0, scale: 1 };
      refs.forEach((r) => { r.x = r.ox; r.y = r.oy; r.sx = 0; r.sy = 0; });
      model.fingers.clear();
      model.paperFinger = null;
      model.activeRef = null;
      model.log = [];
      model.tick = 0;
    };

    function roleNote(f) {
      if (f.role === ROLE.PAPER) return '起手于纸边：角色＝捏纸';
      if (f.role === ROLE.REF) return `起手于参考点：角色＝拖动 ${model.activeRef.refId}`;
      return '起手于空白区：角色＝空闲（穿过其他区域也不变）';
    }

    return model;
  }

  // ---- 内置脚本：在全新模型上用真实几何生成事件，回放结果确定 ----
  function buildScenario(mode) {
    const m = createModel();
    const steps = [];
    const push = (t, ev) => { steps.push({ t, ev }); m.handle(ev); };
    const wait = 260;

    // 1) 第一根手指落在左纸边，捏住画纸
    const [gx, gy] = m.toScreen(8, 150);
    push(120, { type: 'down', id: 'F1', x: gx, y: gy });

    // 2) 平移 20（拆成几笔移动）
    push(wait, { type: 'move', id: 'F1', x: gx + 8, y: gy });
    push(140, { type: 'move', id: 'F1', x: gx + 16, y: gy });
    push(140, { type: 'move', id: 'F1', x: gx + 20, y: gy });

    // 3) 第一根已经移动后，第二根手指才落下，按当前视图找到 R1
    const [r1x, r1y] = m.toScreen(m.refs[0].ox, m.refs[0].oy);
    push(wait, { type: 'down', id: 'F2', x: r1x, y: r1y });

    // 4) 参考点拖动 10（scale=1，屏幕 10px 即纸面 10）
    push(wait, { type: 'move', id: 'F2', x: r1x + 5, y: r1y });
    push(140, { type: 'move', id: 'F2', x: r1x + 10, y: r1y });

    // 5) 先放开捏纸的手：另一根仍在屏上，画纸回弹
    push(wait, { type: 'up', id: 'F1', x: gx + 20, y: gy });

    // 6a) 正常收尾：参考点抬手确认；6b) 取消变体：最后一笔换成取消
    if (mode === 'cancel') {
      push(wait, { type: 'cancel', id: 'F2', x: r1x + 10, y: r1y });
    } else {
      push(wait, { type: 'up', id: 'F2', x: r1x + 10, y: r1y });
    }
    return steps;
  }

  // 交叉身份脚本：两指走到对方的起手区域，角色必须不变
  function buildCrossScenario() {
    const m = createModel();
    const steps = [];
    const push = (t, ev) => { steps.push({ t, ev }); m.handle(ev); };
    const [gx, gy] = m.toScreen(8, 150);
    const [rx, ry] = m.toScreen(m.refs[0].ox, m.refs[0].oy);
    push(120, { type: 'down', id: 'F1', x: gx, y: gy });
    push(220, { type: 'down', id: 'F2', x: rx, y: ry });
    push(260, { type: 'move', id: 'F1', x: gx + 60, y: gy });
    push(120, { type: 'move', id: 'F2', x: rx - 60, y: ry });
    push(260, { type: 'up', id: 'F2', x: rx - 60, y: ry });
    push(200, { type: 'up', id: 'F1', x: gx + 60, y: gy });
    return steps;
  }

  function verify(model, mode) {
    const r1 = model.refs[0];
    const expected = mode === 'cancel' ? 0 : 10;
    const actual = Math.round(r1.sx * 10) / 10;
    return {
      expected,
      actual,
      pass: Math.abs(actual - expected) < 1e-9,
      paperTx: model.paper.tx,
      message: mode === 'cancel'
        ? `取消后 R1 纸上位移应为 0，实际 ${actual}`
        : `先松捏纸手并回弹后，R1 纸上位移应保持 10，实际 ${actual}`,
    };
  }

  return { createModel, buildScenario, buildCrossScenario, verify, ROLE, ROLE_TEXT, HIT_RADIUS, GRIP_WIDTH };
});
