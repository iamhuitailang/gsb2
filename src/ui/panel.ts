// 右侧栏 DOM：对应点列表与逐点偏差、DOF 徽章、诊断警告、底稿位姿控制、示例与导出。

import type { AppState, Tool } from './state.ts';
import { getState, replaceSheet, resetDemo, update } from './state.ts';
import { activeOverlaySim, computeFit, dofSummary } from './selectors.ts';
import {
  buildAlignmentJson,
  downloadCanvas,
  downloadJson,
  renderAfterImage,
  renderBeforeImage,
} from './exporter.ts';

const TOOLS: { id: Tool; label: string; hint: string }[] = [
  { id: 'pan', label: '平移/缩放', hint: '拖拽平移，滚轮缩放（空格临时平移）' },
  { id: 'pair', label: '点对位', hint: '点特征建对应；拖已有圆点按格微调；Esc 取消' },
  { id: 'free', label: '自由线', hint: '在任一图上绘制，存原纸世界坐标' },
  { id: 'guide', label: '引导线', hint: '先点特征锚点，再点自由端' },
];

export function buildSidebar(root: HTMLElement, s: AppState): void {
  root.innerHTML = `
    <section class="block">
      <h2>工具</h2>
      <div class="tool-group" id="tool-group"></div>
      <p class="hint" id="tool-hint"></p>
    </section>

    <section class="block">
      <h2>配准诊断</h2>
      <div class="badges" id="dof-badges"></div>
      <div class="metric-grid" id="fit-metrics" style="margin-top:8px"></div>
      <div id="warnings" style="margin-top:8px"></div>
      <label class="toggle-line">
        <input type="checkbox" id="consensus-toggle" ${s.overlayUseConsensus ? 'checked' : ''}/>
        叠图改用 RANSAC 共识集参考变换（忽略坏点）
      </label>
    </section>

    <section class="block">
      <h2>对位点列表（点击行在叠图上定位）</h2>
      <table class="corr">
        <thead>
          <tr><th>启用</th><th><span class="dot a"></span>A 特征</th><th><span class="dot b"></span>B 特征</th><th>残差</th><th>操作</th></tr>
        </thead>
        <tbody id="corr-tbody"></tbody>
      </table>
      <p class="hint">残差单位为 B 局部坐标；红色=RANSAC 离群，灰色=已禁用（仍计算并显示其偏差）。</p>
    </section>

    <section class="block">
      <h2>底稿位姿（平移/转向/等比缩放）</h2>
      <div id="pose-a"></div>
      <div id="pose-b" style="margin-top:8px"></div>
    </section>

    <section class="block">
      <h2>示例与数据</h2>
      <div class="export-row">
        <button class="primary" id="btn-nudge">把第 2 点偏开 5 格</button>
        <button id="btn-clear-nudge">清零微调</button>
      </div>
      <div class="export-row" style="margin-top:6px">
        <button id="btn-reseed-a">换一张底稿 A</button>
        <button id="btn-reseed-b">换一张底稿 B</button>
      </div>
      <div class="export-row" style="margin-top:6px">
        <button id="btn-reset">重置示例</button>
        <button id="btn-world">查看原纸世界坐标</button>
      </div>
      <div class="export-row" style="margin-top:6px">
        <button id="btn-export-before">导出配准前截图</button>
        <button id="btn-export-after">导出配准后截图</button>
        <button class="primary" id="btn-export-json">导出对齐数据 JSON</button>
      </div>
      <p class="hint" id="seed-hint"></p>
    </section>
  `;

  root.querySelector<HTMLButtonElement>('#btn-nudge')!.onclick = () => nudgeSecondPoint(5);
  root.querySelector<HTMLButtonElement>('#btn-clear-nudge')!.onclick = () =>
    update((st) => st.correspondences.forEach((c) => (c.nudgeA = { x: 0, y: 0 }, (c.nudgeB = { x: 0, y: 0 }))));
  root.querySelector<HTMLButtonElement>('#btn-reseed-a')!.onclick = () =>
    replaceSheet('A', Math.floor(Math.random() * 1e9));
  root.querySelector<HTMLButtonElement>('#btn-reseed-b')!.onclick = () =>
    replaceSheet('B', Math.floor(Math.random() * 1e9));
  root.querySelector<HTMLButtonElement>('#btn-reset')!.onclick = () => resetDemo();
  root.querySelector<HTMLButtonElement>('#btn-world')!.onclick = () =>
    document.querySelector<HTMLElement>('#world-overlay')!.classList.add('open');
  root.querySelector<HTMLButtonElement>('#btn-export-before')!.onclick = () =>
    downloadCanvas(renderBeforeImage(getState()), `registration-before-${ts()}.png`);
  root.querySelector<HTMLButtonElement>('#btn-export-after')!.onclick = () => {
    const st = getState();
    const fit = computeFit(st);
    const sim = activeOverlaySim(fit, st.overlayUseConsensus);
    downloadCanvas(renderAfterImage(st, sim), `registration-after-${ts()}.png`);
  };
  root.querySelector<HTMLButtonElement>('#btn-export-json')!.onclick = () =>
    downloadJson(buildAlignmentJson(getState()), `alignment-data-${ts()}.json`);
  root.querySelector<HTMLInputElement>('#consensus-toggle')!.onchange = (e) =>
    update((st) => (st.overlayUseConsensus = (e.target as HTMLInputElement).checked));

  const tg = root.querySelector<HTMLDivElement>('#tool-group')!;
  for (const t of TOOLS) {
    const b = document.createElement('button');
    b.textContent = t.label;
    b.dataset.tool = t.id;
    b.onclick = () => update((st) => ((st.tool = t.id), (st.pendingCorrId = null), (st.pendingSide = null)));
    tg.appendChild(b);
  }
}

function ts(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

/** “偏开 5 格”：在 B 侧把第二个对应点沿 +x 推 5 个 B 格，制造可控残差 */
function nudgeSecondPoint(gridCount: number): void {
  update((st) => {
    const c = st.correspondences[1];
    if (!c) return;
    c.nudgeB = { x: gridCount * st.sheetB.gridSize, y: 0 };
    c.enabled = true;
    st.selectedCorrId = c.id;
    st.locatePulse = { corrId: c.id, at: Date.now() };
  });
}

export function refreshSidebar(): void {
  const s = getState();
  const fit = computeFit(s);

  // 工具按钮
  document.querySelectorAll<HTMLButtonElement>('#tool-group button').forEach((b) => {
    b.classList.toggle('active', b.dataset.tool === s.tool);
  });
  document.querySelector<HTMLParagraphElement>('#tool-hint')!.textContent =
    TOOLS.find((t) => t.id === s.tool)?.hint ?? '';

  // DOF 徽章
  const badges = dofSummary(fit);
  document.querySelector('#dof-badges')!.innerHTML = badges
    .map((b) => `<span class="badge ${b.tone}">${b.label}</span>`)
    .join('');

  // 指标
  const gt = s.sheetB.groundTruth;
  const gtScale = gt ? Math.hypot(gt.a, gt.b) : null;
  const gtAngle = gt ? Math.atan2(gt.b, gt.a) * 180 / Math.PI : null;
  const metrics: [string, string][] = [
    ['启用点', `${fit.n} / ${s.correspondences.length}`],
    ['状态', fit.status],
    ['RMS 残差', fit.rms.toFixed(2)],
    ['最大残差', fit.maxAbsResidual.toFixed(2)],
    ['拟合缩放', fit.fittedScale === null ? '—' : fit.fittedScale.toFixed(4)],
    ['真值缩放', gtScale === null ? '—' : gtScale.toFixed(4)],
    ['拟合角度', fit.fittedAngleDeg === null ? '—' : `${fit.fittedAngleDeg.toFixed(2)}°`],
    ['真值角度', gtAngle === null ? '—' : `${gtAngle.toFixed(2)}°`],
    ['条件数 κ', fit.conditionNumber === null ? '—' : (Number.isFinite(fit.conditionNumber) ? fit.conditionNumber.toExponential(1) : '∞')],
    ['RANSAC 阈值', fit.ransacThreshold ? fit.ransacThreshold.toFixed(1) : '—'],
  ];
  document.querySelector('#fit-metrics')!.innerHTML = metrics
    .map(([k, v]) => `<span class="k">${k}</span><span class="v">${v}</span>`)
    .join('');

  // 警告
  const wbox = document.querySelector('#warnings')!;
  if (fit.warnings.length === 0) {
    wbox.innerHTML = `<div class="warning-box warn" style="border-color:#16a34a;background:#f0fdf4"><p>✓ 无诊断警告。</p></div>`;
  } else {
    wbox.innerHTML = fit.warnings
      .map((w) => {
        const tone = w.code === 'NO_REDUNDANCY' || w.code === 'SHORT_BASELINE' ? 'warn' : '';
        return `<div class="warning-box ${tone}"><p><code>${w.code}</code></p><p>${w.message}</p></div>`;
      })
      .join('');
  }

  // 对应点表格
  const tbody = document.querySelector<HTMLTableSectionElement>('#corr-tbody')!;
  tbody.innerHTML = '';
  for (const c of s.correspondences) {
    const labelA = featureLabel(s, 'A', c.featureA);
    const labelB = featureLabel(s, 'B', c.featureB);
    const r = fit.residuals.get(c.id);
    const isOutlier = fit.outlierIds.includes(c.id);
    const tr = document.createElement('tr');
    if (c.id === s.selectedCorrId) tr.classList.add('selected');
    if (!c.enabled) tr.classList.add('disabled-row');
    const residClass = !c.enabled ? '' : isOutlier ? 'bad' : (r ?? 0) > fit.ransacThreshold * 0.6 ? 'warn' : '';
    tr.innerHTML = `
      <td><input type="checkbox" ${c.enabled ? 'checked' : ''} data-act="toggle"/></td>
      <td title="${c.nudgeA.x},${c.nudgeA.y}">${labelA}${nudgeText(c.nudgeA)}</td>
      <td title="${c.nudgeB.x},${c.nudgeB.y}">${labelB}${nudgeText(c.nudgeB)}</td>
      <td class="resid ${residClass}">${r === undefined ? '—' : r.toFixed(2)}${isOutlier ? ' ⚠' : ''}</td>
      <td class="row-actions">
        <button data-act="locate">定位</button>
        <button data-act="nudge">+5格</button>
        <button data-act="del" class="danger">删</button>
      </td>`;
    tr.querySelector<HTMLInputElement>('[data-act="toggle"]')!.onchange = (e) =>
      update((st) => (st.correspondences.find((x) => x.id === c.id)!.enabled = (e.target as HTMLInputElement).checked));
    tr.querySelector<HTMLButtonElement>('[data-act="locate"]')!.onclick = () =>
      update((st) => ((st.selectedCorrId = c.id), (st.locatePulse = { corrId: c.id, at: Date.now() })));
    tr.querySelector<HTMLButtonElement>('[data-act="nudge"]')!.onclick = () =>
      update((st) => {
        const cc = st.correspondences.find((x) => x.id === c.id)!;
        cc.nudgeB = { x: cc.nudgeB.x + 5 * st.sheetB.gridSize, y: cc.nudgeB.y };
        st.selectedCorrId = c.id;
        st.locatePulse = { corrId: c.id, at: Date.now() };
      });
    tr.querySelector<HTMLButtonElement>('[data-act="del"]')!.onclick = () =>
      update((st) => (st.correspondences = st.correspondences.filter((x) => x.id !== c.id)));
    tr.onclick = (e) => {
      if ((e.target as HTMLElement).closest('button,input')) return;
      update((st) => (st.selectedCorrId = c.id));
    };
    tbody.appendChild(tr);
  }

  // 位姿
  renderPoseEditor('pose-a', 'A');
  renderPoseEditor('pose-b', 'B');

  document.querySelector('#seed-hint')!.textContent =
    'B 由 A 经已知变换生成：旋转 +90°、缩放 0.5、平移 (420,40)；换图只替换底稿，世界坐标里的旧线保留。';
}

function nudgeText(n: { x: number; y: number }): string {
  if (n.x === 0 && n.y === 0) return '';
  return ` <small style="color:#d97706">Δ(${Math.round(n.x)},${Math.round(n.y)})</small>`;
}

function featureLabel(s: AppState, side: 'A' | 'B', id: string | null): string {
  if (!id) return '<em style="color:#94a3b8">待选择</em>';
  const sheet = side === 'A' ? s.sheetA : s.sheetB;
  const f = sheet.features.find((x) => x.id === id);
  return f ? f.label : '<em style="color:#be123c">已失效</em>';
}

function renderPoseEditor(elId: string, side: 'A' | 'B'): void {
  const s = getState();
  const pose = side === 'A' ? s.poseA : s.poseB;
  const el = document.querySelector<HTMLDivElement>(`#${elId}`)!;
  const sheet = side === 'A' ? s.sheetA : s.sheetB;
  el.innerHTML = `
    <div class="pose-grid">
      <label><span class="dot ${side === 'A' ? 'a' : 'b'}"></span>${sheet.id} 位姿</label>
      <label>tx</label><label>ty</label><label>角度°</label>
      <input type="number" step="1" data-k="tx" value="${pose.tx.toFixed(1)}"/>
      <input type="number" step="1" data-k="ty" value="${pose.ty.toFixed(1)}"/>
      <input type="number" step="1" data-k="angleDeg" value="${pose.angleDeg.toFixed(1)}"/>
      <label>缩放</label>
      <input type="number" step="0.05" data-k="scale" value="${pose.scale.toFixed(3)}"/>
      <span></span><span></span>
    </div>
    <div class="row-actions" style="margin-top:4px">
      <button data-step="tx,-20">←20</button>
      <button data-step="tx,20">→20</button>
      <button data-step="angleDeg,15">转+15°</button>
      <button data-step="scale,1.1">放10%</button>
      <button data-step="scale,0.9">缩10%</button>
      <button data-act="reset-pose">复位</button>
    </div>`;
  el.querySelectorAll<HTMLInputElement>('input').forEach((inp) => {
    inp.onchange = () =>
      update((st) => {
        const p = side === 'A' ? st.poseA : st.poseB;
        (p as unknown as Record<string, number>)[inp.dataset.k!] = parseFloat(inp.value) || 0;
      });
  });
  el.querySelectorAll<HTMLButtonElement>('button[data-step]').forEach((b) => {
    b.onclick = () => {
      const [k, dv] = b.dataset.step!.split(',');
      update((st) => {
        const p = side === 'A' ? st.poseA : st.poseB;
        (p as unknown as Record<string, number>)[k] += parseFloat(dv);
      });
    };
  });
  el.querySelector<HTMLButtonElement>('[data-act="reset-pose"]')!.onclick = () =>
    update((st) => {
      const p = side === 'A' ? st.poseA : st.poseB;
      p.tx = 0;
      p.ty = 0;
      p.angleDeg = 0;
      p.scale = 1;
    });
}
