/*
 * core.js — 开机演练纯逻辑层（无 DOM 依赖，可在 Node 中直接加载测试）
 *
 * 核心概念：
 *  - Procedure（步骤清单）：带版本号，一经保存不可变；演练创建时整份快照进 Drill
 *  - Drill（演练）：一份不可变时间线 timeline，每个 frame 都带当时的面板快照
 *  - 面板标准状态：由步骤清单从初始状态纯函数推导，任意位置唯一、重复跳转结果一致
 */
(function (global) {
  'use strict';

  function clone(o) {
    return JSON.parse(JSON.stringify(o));
  }

  function uid(prefix) {
    return (
      prefix +
      '-' +
      (global.crypto && global.crypto.randomUUID
        ? global.crypto.randomUUID().slice(0, 8)
        : Date.now().toString(36) + Math.random().toString(36).slice(2, 8))
    );
  }

  function nowStr() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  function labelOf(proc, switchId) {
    const sw = proc.switches.find((s) => s.id === switchId);
    return sw ? sw.label : switchId;
  }

  function stateText(v) {
    return v ? '合上(ON)' : '断开(OFF)';
  }

  /* ---------------- 内置步骤清单 v1（开关之间有相互依赖） ---------------- */

  function initialProcedure() {
    return {
      id: 'std-boot',
      name: '数据中心标准开机流程',
      version: 1,
      createdAt: Date.now(),
      switches: [
        { id: 'main', label: '总电源', initial: false },
        { id: 'ups', label: 'UPS 电源', initial: false },
        { id: 'pdu_a', label: '配电柜 A', initial: false },
        { id: 'pdu_b', label: '配电柜 B', initial: false },
        { id: 'cooling', label: '精密空调', initial: false },
        { id: 'fan', label: '风扇组', initial: false },
        { id: 'server', label: '服务器', initial: false },
        { id: 'network', label: '核心网络', initial: false },
      ],
      steps: [
        {
          id: 's1',
          name: '合总电源',
          action: { switch: 'main', value: true },
          requires: [],
          expected: '主母线带电，电压表指示正常',
        },
        {
          id: 's2',
          name: '启动 UPS 电源',
          action: { switch: 'ups', value: true },
          requires: [{ switch: 'main', value: true }],
          expected: 'UPS 自检通过，后备电源就绪',
        },
        {
          id: 's3',
          name: '配电柜 A 上电',
          action: { switch: 'pdu_a', value: true },
          requires: [{ switch: 'ups', value: true }],
          expected: 'A 路供电正常，各支路指示灯亮',
        },
        {
          id: 's4',
          name: '配电柜 B 上电',
          action: { switch: 'pdu_b', value: true },
          requires: [{ switch: 'ups', value: true }],
          expected: 'B 路供电正常，各支路指示灯亮',
        },
        {
          id: 's5',
          name: '启动精密空调',
          action: { switch: 'cooling', value: true },
          requires: [{ switch: 'pdu_a', value: true }],
          expected: '压缩机启动，送风温度开始下降',
        },
        {
          id: 's6',
          name: '启动风扇组',
          action: { switch: 'fan', value: true },
          requires: [{ switch: 'pdu_b', value: true }],
          expected: '风扇运转，机房风压建立',
        },
        {
          id: 's7',
          name: '服务器上电',
          action: { switch: 'server', value: true },
          requires: [
            { switch: 'cooling', value: true },
            { switch: 'fan', value: true },
          ],
          expected: '服务器 POST 通过，状态指示灯常绿',
        },
        {
          id: 's8',
          name: '核心网络加电',
          action: { switch: 'network', value: true },
          requires: [
            { switch: 'pdu_a', value: true },
            { switch: 'server', value: true },
          ],
          expected: '网络链路 UP，业务恢复',
        },
      ],
    };
  }

  function initialPanel(proc) {
    const p = {};
    proc.switches.forEach((s) => {
      p[s.id] = !!s.initial;
    });
    return p;
  }

  /* --------- 纯函数：第 upToIndex 步之前的唯一标准面板状态 --------- */

  function canonicalPanel(proc, upToIndex) {
    const panel = initialPanel(proc);
    for (let i = 0; i < upToIndex && i < proc.steps.length; i++) {
      const a = proc.steps[i].action;
      panel[a.switch] = a.value;
    }
    return panel;
  }

  /* --------- 纯函数：校验某一步在当前面板下是否可执行 --------- */

  function checkStep(proc, stepIndex, panel) {
    const step = proc.steps[stepIndex];
    const diffs = [];
    if (!step) return { ok: false, diffs };
    for (const r of step.requires) {
      if (panel[r.switch] !== r.value) {
        diffs.push({
          switch: r.switch,
          label: labelOf(proc, r.switch),
          expected: r.value,
          actual: !!panel[r.switch],
        });
      }
    }
    return { ok: diffs.length === 0, diffs };
  }

  /* --------- 纯函数：从当前状态试跑预览（不修改任何真实状态） --------- */

  function simulate(proc, fromIndex, panelInput) {
    const panel = clone(panelInput);
    const rows = [];
    for (let i = fromIndex; i < proc.steps.length; i++) {
      const step = proc.steps[i];
      const c = checkStep(proc, i, panel);
      if (!c.ok) {
        rows.push({
          index: i,
          name: step.name,
          ok: false,
          diffs: c.diffs,
          panelAfter: clone(panel),
        });
        for (let j = i + 1; j < proc.steps.length; j++) {
          rows.push({
            index: j,
            name: proc.steps[j].name,
            ok: null,
            skipped: true,
            diffs: [],
            panelAfter: clone(panel),
          });
        }
        return rows;
      }
      panel[step.action.switch] = step.action.value;
      rows.push({
        index: i,
        name: step.name,
        ok: true,
        diffs: [],
        panelAfter: clone(panel),
      });
    }
    return rows;
  }

  /* ---------------- Drill（演练）与时间线 ---------------- */

  function newDrill(proc, name) {
    const drill = {
      id: uid('drill'),
      name: name || `${proc.name} v${proc.version} 演练`,
      proc: clone(proc), // 整份快照：之后清单改版不影响本演练
      status: 'in_progress',
      createdAt: Date.now(),
      timeline: [],
    };
    appendFrame(drill, {
      kind: 'init',
      stepIndex: 0,
      panel: canonicalPanel(proc, 0),
      message: '演练开始，面板恢复为初始状态',
    });
    return drill;
  }

  function appendFrame(drill, partial) {
    const last = drill.timeline[drill.timeline.length - 1];
    const frame = {
      seq: drill.timeline.length,
      t: nowStr(),
      kind: partial.kind,
      stepIndex: partial.stepIndex,
      panel: clone(partial.panel),
      message: partial.message,
      stop: !!partial.stop,
      result: partial.result || null,
      diffs: partial.diffs ? clone(partial.diffs) : [],
    };
    drill.timeline.push(frame);
    return frame;
  }

  function currentStepIndex(drill) {
    return drill.timeline[drill.timeline.length - 1].stepIndex;
  }

  function currentPanel(drill) {
    return clone(drill.timeline[drill.timeline.length - 1].panel);
  }

  /** 手动拨动开关（仅实时演练、未结束时允许） */
  function toggle(drill, switchId) {
    if (drill.status === 'completed') return null;
    const panel = currentPanel(drill);
    panel[switchId] = !panel[switchId];
    return appendFrame(drill, {
      kind: 'manual',
      stepIndex: currentStepIndex(drill),
      panel,
      message: `手动${panel[switchId] ? '合上' : '断开'}「${labelOf(drill.proc, switchId)}」`,
    });
  }

  /** 单步执行：条件不满足时生成 stop 帧，回放会停在此处 */
  function stepOnce(drill) {
    if (drill.status === 'completed') return null;
    const idx = currentStepIndex(drill);
    const proc = drill.proc;
    if (idx >= proc.steps.length) return null;
    const panel = currentPanel(drill);
    const step = proc.steps[idx];
    const c = checkStep(proc, idx, panel);

    if (!c.ok) {
      return appendFrame(drill, {
        kind: 'mismatch',
        stepIndex: idx,
        panel,
        stop: true,
        result: 'blocked',
        diffs: c.diffs,
        message: `第 ${idx + 1} 步「${step.name}」条件不满足，回放停在正确位置`,
      });
    }

    panel[step.action.switch] = step.action.value;
    appendFrame(drill, {
      kind: 'step',
      stepIndex: idx + 1,
      panel,
      result: 'success',
      message: `执行第 ${idx + 1} 步「${step.name}」：${step.expected}`,
    });

    if (idx + 1 >= proc.steps.length) {
      drill.status = 'completed';
      appendFrame(drill, {
        kind: 'complete',
        stepIndex: idx + 1,
        panel,
        message: '全部步骤执行完毕，演练完成',
      });
    }
    return drill.timeline[drill.timeline.length - 1];
  }

  /** 一键修正到当前步骤的预期状态 */
  function fixToExpected(drill) {
    const idx = currentStepIndex(drill);
    const proc = drill.proc;
    const panel = currentPanel(drill);
    const c = checkStep(proc, idx, panel);
    if (c.ok) return null;
    const changed = c.diffs.map((d) => {
      panel[d.switch] = d.expected;
      return `「${d.label}」→ ${stateText(d.expected)}`;
    });
    return appendFrame(drill, {
      kind: 'fix',
      stepIndex: idx,
      panel,
      message: `手动修正：${changed.join('，')}`,
    });
  }

  /** 跳转到中间步骤：按步骤清单恢复该位置唯一的标准面板状态 */
  function jumpTo(drill, index) {
    if (drill.status === 'completed') return null;
    const proc = drill.proc;
    const idx = Math.max(0, Math.min(index, proc.steps.length));
    const panel = canonicalPanel(proc, idx);
    return appendFrame(drill, {
      kind: 'jump',
      stepIndex: idx,
      panel,
      message:
        idx === 0
          ? '跳回起始位置，面板恢复为初始状态'
          : `跳到第 ${idx} 步之前，面板按步骤清单恢复为该位置唯一标准状态`,
    });
  }

  function resetDrill(drill) {
    drill.status = 'in_progress';
    return appendFrame(drill, {
      kind: 'reset',
      stepIndex: 0,
      panel: canonicalPanel(drill.proc, 0),
      message: '演练重置，面板恢复为初始状态',
    });
  }

  /* --------- 固定示例：风扇开关没打开，服务器一步被拦下 --------- */

  function buildFanExample(proc) {
    const drill = newDrill(clone(proc), '固定示例：风扇开关未打开');
    // 1~6 步正常执行（总电源 → 风扇组）
    for (let i = 0; i < 6; i++) stepOnce(drill);
    // 讲解时手动拨错：把风扇组断开
    toggle(drill, 'fan');
    // 第 7 步「服务器上电」要求风扇在合位 → 产生停止帧
    stepOnce(drill);
    // 手动修正后恢复
    fixToExpected(drill);
    // 继续播放直到完成
    stepOnce(drill);
    stepOnce(drill);
    return drill;
  }

  /* ---------------- 步骤清单版本管理 ---------------- */

  /** 把编辑器草稿规范化并保存为不可变新版本，旧版本原样保留 */
  function saveVersion(procList, draft) {
    const sameId = procList.filter((p) => p.id === draft.id);
    const nextVersion =
      sameId.reduce((m, p) => Math.max(m, p.version), 0) + 1;
    const validSwitchIds = new Set(draft.switches.map((s) => s.id));
    const proc = {
      id: draft.id || uid('proc'),
      name: draft.name || '未命名流程',
      version: nextVersion,
      createdAt: Date.now(),
      switches: draft.switches.map((s) => ({
        id: String(s.id),
        label: s.label || s.id,
        initial: !!s.initial,
      })),
      steps: draft.steps.map((s, i) => ({
        id: 's' + (i + 1),
        name: s.name || `第 ${i + 1} 步`,
        action: {
          switch: String(s.action.switch),
          value: !!s.action.value,
        },
        requires: (s.requires || [])
          .filter((r) => validSwitchIds.has(r.switch))
          .map((r) => ({ switch: String(r.switch), value: !!r.value })),
        expected: s.expected || '',
      })),
    };
    procList.push(proc);
    return proc;
  }

  function draftFrom(proc) {
    return clone(proc);
  }

  function panelsEqual(a, b) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) if (!!a[k] !== !!b[k]) return false;
    return true;
  }

  /** 当前实时面板相对标准状态的偏离项 */
  function deviation(proc, stepIndex, panel) {
    const standard = canonicalPanel(proc, stepIndex);
    const diffs = [];
    for (const sw of proc.switches) {
      if (panel[sw.id] !== standard[sw.id]) {
        diffs.push({
          switch: sw.id,
          label: sw.label,
          expected: standard[sw.id],
          actual: !!panel[sw.id],
        });
      }
    }
    return diffs;
  }

  global.Core = {
    clone,
    uid,
    initialProcedure,
    initialPanel,
    canonicalPanel,
    checkStep,
    simulate,
    newDrill,
    toggle,
    stepOnce,
    fixToExpected,
    jumpTo,
    resetDrill,
    buildFanExample,
    saveVersion,
    draftFrom,
    labelOf,
    stateText,
    currentStepIndex,
    currentPanel,
    panelsEqual,
    deviation,
  };
})(typeof window !== 'undefined' ? window : globalThis);
