/*
 * 手轮 / 位置尺 齿隙(空程)模拟引擎 —— 纯逻辑, 无 DOM 依赖
 *
 * 物理模型(简化数值, 单位: 格):
 *   丝杠螺距 1:1, 手轮转 d 格 => 丝杠位置 q 改变 d
 *   滑块(螺母) s 被限制在 [0, travel] 之间, 螺母在长度为 backlash 的齿槽内
 *   x = 螺母到“反转贴合壁(-壁)”的距离, 0 <= x <= backlash
 *     x == backlash : 与 +壁(正转壁)贴合, 正转直接带动滑块
 *     x == 0        : 与 -壁(反转壁)贴合, 反转直接带动滑块
 *     0 < x < b     : 悬空在齿隙中, 手轮只走空程, 滑块不动
 *   丝杠绝对位置 q = s + x (恒成立)
 *   手轮读数 H 是“尝试转动”的累计刻度, 止挡处继续硬转 H 仍增加, 但 s 不动
 */
(function (global) {
  'use strict';

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function engagedOf(x, b) {
    if (b <= 0) return '+';          // 无齿隙视为双侧恒贴合, 取 +
    if (x <= 0) return '-';
    if (x >= b) return '+';
    return null;                    // 齿隙悬空
  }

  /**
   * 构造一个已知起点。
   * opts: { backlash, travel, s0=0, gap=null('+'贴合 | '-'贴合 | 数字 0..b), H0=0 }
   */
  function makeInitial(opts) {
    const b = Math.max(0, opts.backlash | 0);
    const T = Math.max(0, opts.travel | 0);
    const s = clamp(opts.s0 | 0, 0, T);
    let x;
    if (opts.gap === '-' || opts.gap === 0) x = 0;
    else if (typeof opts.gap === 'number') x = clamp(opts.gap, 0, b);
    else x = b;                       // 默认向前(正转壁)贴合
    const H = opts.H0 == null ? 0 : (opts.H0 | 0);
    return { H, s, x, engaged: engagedOf(x, b), backlash: b, travel: T };
  }

  /**
   * 施加一次手轮转动(整数格, 正=正转, 负=反转)。
   * 返回新状态并带上本步分解量:
   *   attempted 尝试转了多少(=d, 含止挡处硬转)
   *   free      消耗在齿隙里的格数
   *   moved     真正带动滑块的格数
   *   blocked   顶到物理止挡、没能变成移动的格数
   * 恒有 |d| = free + moved + blocked
   */
  function applyTurn(st, d) {
    d = d | 0;
    const b = st.backlash, T = st.travel;
    let H = st.H + d, s = st.s, x = st.x;
    let free = 0, moved = 0, blocked = 0;
    const engagedBefore = st.engaged;

    if (d > 0) {
      const room = b - x;                       // 到 +壁 还要走多少空程
      if (d <= room) { x += d; free = d; }
      else {
        free = room; x = b;
        let push = d - free;                   // 贴合后试图推动的量
        const cap = T - s;                     // 距正程止挡
        if (push > cap) { blocked = push - cap; push = cap; }
        s += push; moved = push;
      }
    } else if (d < 0) {
      const u = -d;
      if (u <= x) { x -= u; free = u; }        // 还没走到 -壁, 全是空程
      else {
        free = x; x = 0;
        let pull = u - free;                   // 贴合后试图拉动的量
        const cap = s;                         // 距反程止挡(零点)
        if (pull > cap) { blocked = pull - cap; pull = cap; }
        s -= pull; moved = pull;
      }
    }

    return {
      H, s, x,
      engaged: engagedOf(x, b),
      engagedBefore,
      backlash: b, travel: T,
      attempted: d, free, moved, blocked,
      hitStop: blocked > 0
    };
  }

  /**
   * 按动作序列重放, 返回每一步后的快照(下标 0 为起点)。
   * 换空程试走 = 同一台机构、同一物理起点, 只换齿槽宽度:
   *   螺母在齿槽里的物理位置不变(原 x 原样保留, 悬空态按相对比例取整),
   *   若旧位置超出新齿槽范围, 夹到新槽内壁(代表新槽先顶住螺母)。
   */
  function replay(init, actions, backlash, travel) {
    const b = backlash == null ? init.backlash : backlash;
    const T = travel == null ? init.travel : travel;
    let x0;
    if (b === init.backlash) x0 = init.x;
    else if (init.backlash <= 0) x0 = b;
    else if (init.x <= 0 || init.x >= init.backlash) x0 = clamp(init.x, 0, b);
    else x0 = clamp(Math.round(init.x / init.backlash * b), 1, b - 1);
    const st0 = {
      H: init.H, s: init.s, x: x0,
      backlash: b, travel: T,
      engaged: engagedOf(x0, b)
    };
    let st = st0;
    const snaps = [Object.assign({}, st, {
      attempted: 0, free: 0, moved: 0, blocked: 0, hitStop: false, engagedBefore: st.engaged
    })];
    for (const a of actions) {
      st = applyTurn(st, a.delta);
      snaps.push(st);
    }
    return snaps;
  }

  /**
   * 两套空程参数对比: 返回最早出现【可观测差异】的动作序号(1 起), 完全相同返回 -1。
   * 只比外部读数(手轮 H、滑块 s); 齿槽内部坐标 x 的取值域随空程宽度变化, 不参与比较。
   */
  function firstDivergence(snapsA, snapsB) {
    const n = Math.min(snapsA.length, snapsB.length);
    for (let i = 1; i < n; i++) {
      if (snapsA[i].s !== snapsB[i].s || snapsA[i].H !== snapsB[i].H) return i;
    }
    return -1;
  }

  /* ---------------- 需求第 5 条样例 + 物理规则自检 ---------------- */

  function runSelfTest() {
    const results = [];
    function check(name, cond, detail) {
      results.push({ name, pass: !!cond, detail: detail || '' });
    }
    const eq = (a, b) => a === b;

    // 样例: 空程 2 格, 已向前贴合, 行程 20
    const fresh = () => makeInitial({ backlash: 2, travel: 20, s0: 0, gap: '+', H0: 0 });

    // (a) 整段输入: +5, -1, -2
    const whole = replay(fresh(), [{ delta: 5 }, { delta: -1 }, { delta: -2 }], 2, 20);
    check('整段 +5 后滑块到 5', eq(whole[1].s, 5) && eq(whole[1].H, 5),
      `H=${whole[1].H}, s=${whole[1].s}`);
    check('整段 反转 1 格后滑块仍在 5(走空程)', eq(whole[2].s, 5) && eq(whole[2].H, 4) && eq(whole[2].x, 1),
      `H=${whole[2].H}, s=${whole[2].s}, x=${whole[2].x}`);
    check('整段 再反转 2 格后滑块到 4', eq(whole[3].s, 4) && eq(whole[3].H, 2) && eq(whole[3].x, 0),
      `H=${whole[3].H}, s=${whole[3].s}, x=${whole[3].x}`);

    // (b) 逐格输入: +1 x5, -1, -1, -1
    const stepActions = [1, 1, 1, 1, 1, -1, -1, -1].map(d => ({ delta: d }));
    const steps = replay(fresh(), stepActions, 2, 20);
    const lastW = whole[whole.length - 1], lastS = steps[steps.length - 1];
    check('逐格输入与整段输入终点一致',
      eq(lastW.H, lastS.H) && eq(lastW.s, lastS.s) && eq(lastW.x, lastS.x),
      `整段 H=${lastW.H}/s=${lastW.s}/x=${lastW.x}, 逐格 H=${lastS.H}/s=${lastS.s}/x=${lastS.x}`);
    // 逐格过程中的检查点也要与整段动作语义一致
    check('逐格 第 5 格后滑块到 5', eq(steps[5].s, 5), `s=${steps[5].s}`);
    check('逐格 第 6 格(反转1)滑块仍在 5', eq(steps[6].s, 5) && eq(steps[6].x, 1), `s=${steps[6].s}, x=${steps[6].x}`);
    check('逐格 第 7 格滑块仍在 5(空程未尽)', eq(steps[7].s, 5) && eq(steps[7].x, 0), `s=${steps[7].s}, x=${steps[7].x}`);
    check('逐格 第 8 格滑块到 4', eq(steps[8].s, 4), `s=${steps[8].s}`);

    // 换向后只消一半空程, 再转回原方向: 应沿用原啮合侧关系, 滑块全程不动
    let st = fresh();
    st = applyTurn(st, 3);                 // s=3, x=2
    st = applyTurn(st, -1);                // x=1, s 不动, 悬空
    const mid = st;
    check('反转 1 格后处于齿隙悬空', eq(mid.s, 3) && eq(mid.x, 1) && mid.engaged === null,
      `s=${mid.s}, x=${mid.x}`);
    st = applyTurn(st, 1);                 // 回到 x=2, 重新贴合 +壁, s 仍不动
    check('再正转 1 格: 重新贴合且滑块未动', eq(st.s, 3) && eq(st.x, 2) && st.engaged === '+',
      `s=${st.s}, x=${st.x}`);
    st = applyTurn(st, 2);                 // 贴合后正转, s=5
    check('重新贴合后正转 2 格滑块到 5', eq(st.s, 5), `s=${st.s}`);

    // 物理止挡: 尝试量与实际移动量分开记
    st = makeInitial({ backlash: 0, travel: 10, s0: 8, gap: '+', H0: 8 });
    st = applyTurn(st, 5);                 // 只剩 2 格行程
    check('正程止挡: 尝试 5 格只移动 2 格',
      eq(st.attempted, 5) && eq(st.moved, 2) && eq(st.blocked, 3) && eq(st.s, 10) && eq(st.H, 13),
      `attempted=${st.attempted}, moved=${st.moved}, blocked=${st.blocked}`);
    st = applyTurn(st, -3);                // 反程畅通
    check('止挡后反向仍正常', eq(st.s, 7) && eq(st.blocked, 0), `s=${st.s}`);
    st = makeInitial({ backlash: 2, travel: 10, s0: 0, gap: '-', H0: 0 });
    st = applyTurn(st, -4);                // 在零点已贴 -壁, 反转全被止挡
    check('反程止挡: 尝试 4 格移动 0 格',
      eq(st.attempted, -4) && eq(st.moved, 0) && eq(st.blocked, 4) && eq(st.s, 0) && eq(st.H, -4),
      `attempted=${st.attempted}, blocked=${st.blocked}, H=${st.H}`);

    // 守恒律: 每步 |尝试| = 空程 + 移动 + 止挡
    const conserve = replay(fresh(), stepActions, 2, 20).slice(1)
      .every(p => Math.abs(p.attempted) === p.free + p.moved + p.blocked);
    check('每步分解守恒 |尝试| = 空程 + 移动 + 止挡', conserve);

    // 两套空程参数对比能找到分叉点
    // 情形 A: 起点已贴 +壁(b=2, x=2)。换 b=3 时物理位置不变: x=2 落在新齿槽内(悬空)。
    //         同样正转 5 格: b=2 滑块到 5; b=3 先补 1 格间隙, 滑块只到 4 -> 第 1 步即分叉
    const actions = [{ delta: 5 }, { delta: -1 }, { delta: -2 }];
    const base = replay(fresh(), actions, 2, 20);
    const alt = replay(fresh(), actions, 3, 20);
    const div = firstDivergence(base, alt);
    check('换大空程试走: 第 1 步即分叉且滑块少走 1 格',
      div === 1 && alt[1].s === 4 && base[1].s === 5,
      `分叉步=${div}, 步1: b2 s=${base[1].s}, b3 s=${alt[1].s}(先补间隙)`);
    // 情形 B: 同从反转壁贴合起步(x=0, 两套起点完全相同)。正转 3 格时小空程已走完、
    //         滑块移动 1 格, 大空程还在补间隙、滑块不动 -> 第 1 步分叉; 反转段重新汇合
    const revInit = makeInitial({ backlash: 2, travel: 20, s0: 0, gap: '-', H0: 0 });
    const revActions = [{ delta: 3 }, { delta: -1 }, { delta: -1 }, { delta: -1 }];
    const b2 = replay(revInit, revActions, 2, 20);
    const b3 = replay(revInit, revActions, 3, 20);
    check('同反转壁起步: 第 1 步分叉, 小空程先带滑块',
      firstDivergence(b2, b3) === 1 && b2[1].s === 1 && b3[1].s === 0 && b2[4].s === b3[4].s,
      `分叉步=${firstDivergence(b2, b3)}, 步1: b2 s=${b2[1].s}, b3 s=${b3[1].s}; 步4 汇合于 s=${b2[4].s}`);

    return {
      results,
      pass: results.every(r => r.pass)
    };
  }

  const api = { clamp, makeInitial, applyTurn, replay, firstDivergence, runSelfTest, engagedOf };
  global.HWEngine = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
