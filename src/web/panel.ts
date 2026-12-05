import { DEFAULT_COSTS, KnotEngine, ringKey } from '../domain/engine.js';
import { describeAction, notationOf } from '../domain/notation.js';
import { recordBundle, replayBundle, translateBundle } from '../domain/macro.js';
import {
  macroPrecheckFailures,
  sampleLockSlotConflict,
  sampleMacroReuse,
  samplePassThroughVsLock,
  sampleSegmentConflictActions,
  standardPoles,
  standardRopes,
} from '../domain/samples.js';
import type { Action, RopeEnd, StepRecord } from '../domain/types.js';

const $ = <T extends HTMLElement>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`缺少面板元素 ${sel}`);
  return el;
};

interface PanelState {
  engine: KnotEngine;
  actions: Action[];
  /** 改端重放产生的视图引擎（为空时展示主引擎） */
  amended: KnotEngine | null;
  amendFailure: StepRecord | null;
}

const state: PanelState = {
  engine: newEngine(),
  actions: [],
  amended: null,
  amendFailure: null,
};

function newEngine(): KnotEngine {
  return new KnotEngine(standardPoles(), standardRopes(), DEFAULT_COSTS);
}

function viewEngine(): KnotEngine {
  return state.amended ?? state.engine;
}

// -------- 渲染 --------

function render(): void {
  renderRopeStatus();
  renderPoles();
  renderSteps();
  renderMessages();
}

function renderRopeStatus(): void {
  const box = $('#ropeStatus');
  const engine = state.engine;
  box.innerHTML = standardRopes()
    .map((spec) => {
      const r = engine.remainingRope(spec.id);
      const pct = Math.round((r.remaining / r.length) * 100);
      const held = engine.snapshot(engine.stepCount).ropes[spec.id]!.heldEnd;
      return `
        <div class="rope ${spec.kind}">
          <div class="rope-head">
            <strong>${spec.id}</strong>
            <span class="tag">${spec.kind === 'long' ? '长绳' : '短绳'}</span>
            <span class="held">${held ? `手持 ${held} 端` : '手空'}</span>
          </div>
          <div class="bar"><div class="bar-fill" style="width:${pct}%"></div></div>
          <div class="rope-num">总长 ${r.length} ｜ 已用 ${r.used} ｜ 剩余 <b>${r.remaining}</b></div>
        </div>`;
    })
    .join('');
}

function renderPoles(): void {
  const box = $('#poles');
  const engine = viewEngine();
  const snap = engine.snapshot(engine.stepCount);
  box.innerHTML = Object.values(snap.poles)
    .map((pole) => {
      const rings = Array.from({ length: pole.ringCount }, (_, i) => i + 1)
        .map((no) => {
          const ring = snap.rings[ringKey(pole.id, no)]!;
          const passers = ring.paths.map((p) => `<span class="chip pass">${p.ropeId}.${p.end}</span>`).join('');
          const lock = ring.lock
            ? `<span class="chip lock">🔒 ${ring.lock.ropeId}.${ring.lock.end}#${ring.lock.seq}</span>`
            : '<span class="chip free">锁位空</span>';
          return `
            <div class="ring ${ring.lock ? 'is-locked' : ''}" title="点击查询该环">
              <div class="ring-no">${pole.id}-${no}</div>
              <div class="ring-slot">${lock}</div>
              <div class="ring-paths">${passers || '<span class="muted">无借道</span>'}</div>
            </div>`;
        })
        .join('');
      return `<section class="pole"><h3>${pole.label}（${pole.id}）</h3><div class="rings">${rings}</div></section>`;
    })
    .join('');

  box.querySelectorAll<HTMLElement>('.ring').forEach((el) => {
    el.addEventListener('click', () => {
      const noText = el.querySelector('.ring-no')!.textContent!;
      const [poleId, no] = noText.split('-');
      alert(renderInspection(engine, poleId!, Number(no)));
    });
  });
}

function renderInspection(engine: KnotEngine, poleId: string, ringNo: number): string {
  const u = engine.inspectRing(poleId, ringNo);
  const lines = [
    `查询 ${poleId} 第 ${ringNo} 环`,
    `锁紧位：${u.lockSlotFree ? '空（可系紧）' : `被 ${u.lockedBy!.ropeId}.${u.lockedBy!.end} 占用（第 ${u.lockedBy!.seq} 步）`}`,
    `借道穿过（不占锁位）：${
      u.passThrough.length === 0
        ? '无'
        : u.passThrough.map((p) => `${p.ropeId}.${p.end}（第 ${p.seq} 步）`).join('；')
    }`,
  ];
  return lines.join('\n');
}

function renderSteps(): void {
  const box = $('#steps');
  const engine = viewEngine();
  const steps = engine.getViewSteps();
  if (steps.length === 0) {
    box.innerHTML = '<p class="muted">还没有步骤。先在上方录入动作，或点右侧内置样例。</p>';
    return;
  }
  box.innerHTML = steps
    .map((rec) => {
      const flags = rec.flags
        .map((f) => `<div class="flag">⚑ ${f.kind === 'END_SWITCHED_REF' ? '改端引用' : '失效步'}：${f.detail}</div>`)
        .join('');
      const status = rec.ok
        ? '<span class="ok">✓</span>'
        : `<span class="bad">✗ ${rec.errorCode}</span>`;
      const before = summarizeRings(rec.before);
      const after = rec.ok ? summarizeRings(rec.after) : '状态未改变（同动作前）';
      return `
        <details class="step ${rec.ok ? '' : 'failed'}">
          <summary>
            <span class="seq">#${rec.seq}</span>
            <code>${rec.notation}</code>
            <span class="desc">${describeAction(rec.action)}</span>
            ${status}
          </summary>
          <div class="step-body">
            <div class="snap"><b>动作前</b><pre>${before}</pre></div>
            <div class="snap"><b>动作后</b><pre>${after}</pre></div>
            ${rec.ok ? '' : `<div class="err">${rec.message}</div>`}
            ${flags}
          </div>
        </details>`;
    })
    .join('');
}

function summarizeRings(snap: StepRecord['before']): string {
  const lines: string[] = [];
  for (const pole of Object.values(snap.poles)) {
    for (let no = 1; no <= pole.ringCount; no += 1) {
      const ring = snap.rings[ringKey(pole.id, no)]!;
      if (ring.paths.length === 0 && !ring.lock) continue;
      const pass = ring.paths.map((p) => `${p.ropeId}.${p.end}`).join('、') || '无';
      const lock = ring.lock ? `${ring.lock.ropeId}.${ring.lock.end}` : '空';
      lines.push(`${pole.id}-${no} 环：锁[${lock}] 借道[${pass}]`);
    }
  }
  for (const r of Object.values(snap.ropes)) {
    lines.push(`${r.id}：剩余 ${r.length - r.used}/${r.length}${r.heldEnd ? `，手持 ${r.heldEnd}` : ''}`);
  }
  return lines.length ? lines.join('\n') : '（所有环为空）';
}

function renderMessages(): void {
  const box = $('#messages');
  const msgs: string[] = [];
  if (state.amended) {
    msgs.push('当前展示的是【改端重放】视图，主序列保留未动。');
    if (state.amendFailure) {
      msgs.push(`重放在第 ${state.amendFailure.seq} 步被规则拦下：${state.amendFailure.message}`);
    }
  }
  box.innerHTML = msgs.map((m) => `<div class="msg">${m}</div>`).join('');
}

// -------- 动作录入 --------

function readForm(): Action {
  const type = $('#f-type') as HTMLSelectElement;
  const ropeId = $('#f-rope') as HTMLSelectElement;
  const end = $('#f-end') as HTMLSelectElement;
  const poleId = $('#f-pole') as HTMLSelectElement;
  const ringNo = Number(($('#f-ring') as HTMLInputElement).value);
  const action: Action = { type: type.value as Action['type'], ropeId: ropeId.value };
  if (type.value !== 'loosen') action.end = end.value as RopeEnd;
  if (type.value !== 'pickup') {
    action.poleId = poleId.value;
    action.ringNo = ringNo;
  }
  return action;
}

function appendAction(action: Action): void {
  if (state.amended) {
    alert('当前是改端重放视图，不能追加动作。请先“退出改端视图”。');
    return;
  }
  state.actions.push(action);
  const rec = state.engine.apply(action);
  if (!rec.ok) {
    // 规则拦下：录入意图不进序列，失败步由引擎 lastFailure 呈现，序列在此中止
    state.actions.pop();
  }
  render();
}

function resetAll(actions: Action[] = []): void {
  state.engine = newEngine();
  state.amended = null;
  state.amendFailure = null;
  state.engine.run(actions); // 引擎在第一次出错处停下，成功步保留在记录里
  state.actions = actions.map((a) => ({ ...a })); // 录入序列保留完整意图，便于看出错点
  render();
}

// -------- 事件绑定 --------

export function initPanel(): void {
  const typeSel = $('#f-type') as HTMLSelectElement;
  const endSel = $('#f-end') as HTMLSelectElement;
  const poleSel = $('#f-pole') as HTMLSelectElement;
  const ringInput = $('#f-ring') as HTMLInputElement;
  const syncForm = (): void => {
    const t = typeSel.value;
    endSel.disabled = t === 'loosen';
    poleSel.disabled = t === 'pickup';
    ringInput.disabled = t === 'pickup';
  };
  typeSel.addEventListener('change', syncForm);
  syncForm();

  $('#btn-add').addEventListener('click', () => appendAction(readForm()));
  $('#btn-reset').addEventListener('click', () => resetAll([]));

  $('#btn-amend').addEventListener('click', () => {
    const input = prompt('把第几步改成用另一端穿？（输入步号）', '2');
    if (!input) return;
    const seq = Number(input);
    try {
      const { engine: amended, failure } = state.engine.amendEndSwitch(seq);
      state.amended = amended;
      state.amendFailure = failure;
      render();
    } catch (e) {
      alert((e as Error).message);
    }
  });

  $('#btn-exit-amend').addEventListener('click', () => {
    state.amended = null;
    state.amendFailure = null;
    render();
  });

  $('#btn-restore').addEventListener('click', () => {
    const input = prompt('恢复到第几步执行后的快照？（0 = 初始态）', String(state.engine.stepCount));
    if (!input) return;
    try {
      const snap = state.engine.restore(Number(input));
      const lines = Object.values(snap.ropes).map(
        (r) => `${r.id}：总长 ${r.length}，已用 ${r.used}，剩余 ${r.length - r.used}`,
      );
      alert(`第 ${snap.stepIndex} 步后的历史快照\n${lines.join('\n')}`);
    } catch (e) {
      alert((e as Error).message);
    }
  });

  // 打包：把当前已录入的动作录成 bundle，映射到另一根杆试用
  $('#btn-bundle').addEventListener('click', () => {
    if (state.actions.length === 0) {
      alert('先录入几个准备动作再打包。');
      return;
    }
    const targetPole = prompt('在目标杆上试用（P1 / P2 / P3）？', 'P3');
    if (!targetPole) return;
    const shiftText = prompt('环号映射：源环号 → 目标环号（默认原样 1→1,2→2…，输入如 1:2 表示只改 1 环）', '1:2');
    const ringNo: Record<number, number> = {};
    for (const a of state.actions) {
      if (a.ringNo !== undefined) ringNo[a.ringNo] = a.ringNo;
    }
    if (shiftText) {
      for (const pair of shiftText.split(',')) {
        const [from, to] = pair.split(':').map((s) => Number(s.trim()));
        if (from && to) ringNo[from] = to;
      }
    }
    const sourcePole = state.actions.find((a) => a.poleId)?.poleId ?? 'P1';
    const bundle = recordBundle('现场打包', sourcePole, state.actions);
    try {
      const planned = translateBundle(bundle, { sourcePoleId: sourcePole, targetPoleId: targetPole, ringNo });
      const result = replayBundle({
        bundle,
        targetPoles: standardPoles(),
        ropes: standardRopes(),
        mapping: { sourcePoleId: sourcePole, targetPoleId: targetPole, ringNo },
        costs: DEFAULT_COSTS,
      });
      const head = `翻译后的动作串：\n${planned.map((a) => notationOf(a)).join('\n')}\n\n`;
      const tail = result.ok
        ? `试用成功，执行 ${result.appliedCount} 步。`
        : `在 bundle 第 ${result.failure!.bundleStep} 步停下（${result.failure!.code}）：\n${result.failure!.message}`;
      alert(head + tail);
    } catch (e) {
      alert(`第一次出错即停（未执行任何动作）：\n${(e as Error).message}`);
    }
  });

  // 内置样例
  $('#btn-sample-pass').addEventListener('click', () => {
    const { actions } = samplePassThroughVsLock();
    resetAll(actions);
  });
  $('#btn-sample-lock').addEventListener('click', () => {
    const { actions } = sampleLockSlotConflict();
    resetAll(actions);
  });
  $('#btn-sample-seg').addEventListener('click', () => {
    resetAll(sampleSegmentConflictActions());
  });
  $('#btn-sample-macro').addEventListener('click', () => {
    const macro = sampleMacroReuse();
    resetAll(macro.ok.plannedActions);
  });
  $('#btn-sample-precheck').addEventListener('click', () => {
    const out: string[] = [];
    for (const { name, run } of macroPrecheckFailures()) {
      try {
        run();
      } catch (e) {
        out.push(`[${name}] ${(e as Error).message}`);
      }
    }
    alert(out.join('\n\n'));
  });

  render();
}
