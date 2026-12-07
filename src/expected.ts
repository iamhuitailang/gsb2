/**
 * 核对逻辑：按预期值表逐条重算并比对。核对页（浏览器）和 Node 自测都用它。
 */
namespace Verify {
  export interface OhmsResult {
    entry: Examples.ExpectEntry;
    actual: Circuit.MeasureKind | number; // 'open' | 'short' | 数值 Ω
    pass: boolean;
    reversePass: boolean; // 端点换方向读数不变
  }

  function kindOf(m: Circuit.Measurement): Circuit.MeasureKind | number {
    return m.kind === 'ok' ? m.ohms : m.kind;
  }

  function match(actual: Circuit.MeasureKind | number, expect: Examples.ExpectOhms): boolean {
    if (expect === 'open') return actual === 'open';
    if (expect === 'short') return actual === 'short';
    if (typeof actual !== 'number') return false;
    const tol = Math.max(0.005, Math.abs(expect) * 0.005);
    return Math.abs(actual - expect) <= tol;
  }

  function netFor(entry: Examples.ExpectEntry): { def: Examples.ExampleDef; net: Circuit.Net } {
    const def = Examples.byId(entry.example);
    const plugged: Record<string, boolean> = {};
    for (const id of entry.unplug ?? []) plugged[id] = false;
    return { def, net: Examples.toNet(def, plugged) };
  }

  export function runOhms(entry: Examples.ExpectEntry): OhmsResult {
    const { net } = netFor(entry);
    const fwd = Circuit.measure(net, entry.p1, entry.p2);
    const rev = Circuit.measure(net, entry.p2, entry.p1);
    const actual = kindOf(fwd);
    const revActual = kindOf(rev);
    let reversePass: boolean;
    if (typeof actual === 'number' && typeof revActual === 'number') {
      reversePass = Math.abs(actual - revActual) < 1e-9;
    } else {
      reversePass = actual === revActual;
    }
    return { entry, actual, pass: match(actual, entry.expect), reversePass };
  }

  export interface BranchResult {
    entry: Examples.ExpectBranch;
    actualMA: number | null;
    pass: boolean;
  }

  export function runBranch(entry: Examples.ExpectBranch): BranchResult {
    const def = Examples.byId(entry.example);
    const m = Circuit.measure(Examples.toNet(def, {}), entry.p1, entry.p2);
    const b = m.branches.find(x => x.id === entry.branch);
    const actualMA = b && b.currentMA !== null ? Math.abs(b.currentMA) : null;
    const tol = Math.max(0.01, Math.abs(entry.expectMA) * 0.005);
    const pass = actualMA !== null && Math.abs(actualMA - entry.expectMA) <= tol;
    return { entry, actualMA, pass };
  }

  export function fmtActual(a: Circuit.MeasureKind | number): string {
    if (a === 'open') return '∞（开路）';
    if (a === 'short') return '0 Ω（导线直连）';
    return (a as number).toFixed(2) + ' Ω';
  }

  export function fmtExpect(e: Examples.ExpectOhms): string {
    if (e === 'open') return '∞（开路）';
    if (e === 'short') return '0 Ω（导线直连）';
    return (e as number).toFixed(2) + ' Ω';
  }
}

/** 核对页渲染 */
namespace ExpectedPage {
  export function boot(): void {
    const root = document.getElementById('expected');
    if (!root) return;

    const h = document.createElement('h2');
    h.textContent = '一、等效电阻预期值（每条同时校验端点换方向读数不变）';
    root.appendChild(h);

    const table = document.createElement('table');
    table.className = 'expected';
    table.innerHTML =
      '<tr><th>例子</th><th>操作</th><th>测试点</th><th>预期</th>' +
      '<th>实测</th><th>反向实测</th><th>结论</th><th>备注</th></tr>';

    let allPass = true;
    for (const entry of Examples.EXPECTED) {
      const r = Verify.runOhms(entry);
      const def = Examples.byId(entry.example);
      const plugged: Record<string, boolean> = {};
      for (const id of entry.unplug ?? []) plugged[id] = false;
      const rev = Circuit.measure(Examples.toNet(def, plugged), entry.p2, entry.p1);
      const ok = r.pass && r.reversePass;
      allPass = allPass && ok;
      const tr = document.createElement('tr');
      tr.className = ok ? 'pass' : 'fail';
      const label = (n: string) => def.clips.find(c => c.node === n)?.label ?? n;
      tr.innerHTML =
        `<td>${def.title}</td>` +
        `<td>${entry.unplug ? '拔出 ' + entry.unplug.join('、') : '全部插入'}</td>` +
        `<td>${label(entry.p1)} ↔ ${label(entry.p2)}</td>` +
        `<td>${Verify.fmtExpect(entry.expect)}</td>` +
        `<td>${Verify.fmtActual(r.actual)}</td>` +
        `<td>${Verify.fmtActual(rev.kind === 'ok' ? rev.ohms : rev.kind)}</td>` +
        `<td>${ok ? '✓ 一致' : '✗ 不符'}</td>` +
        `<td>${entry.comment ?? ''}</td>`;
      table.appendChild(tr);
    }
    root.appendChild(table);

    const h2 = document.createElement('h2');
    h2.textContent = `二、支路读数预期值（统一测试条件：${Circuit.TEST_VOLTS} V，单位 mA）`;
    root.appendChild(h2);

    const table2 = document.createElement('table');
    table2.className = 'expected';
    table2.innerHTML =
      '<tr><th>例子</th><th>测试点</th><th>支路</th><th>预期读数</th><th>实测读数</th><th>结论</th><th>备注</th></tr>';
    for (const entry of Examples.EXPECTED_BRANCHES) {
      const r = Verify.runBranch(entry);
      const def = Examples.byId(entry.example);
      allPass = allPass && r.pass;
      const label = (n: string) => def.clips.find(c => c.node === n)?.label ?? n;
      const tr = document.createElement('tr');
      tr.className = r.pass ? 'pass' : 'fail';
      tr.innerHTML =
        `<td>${def.title}</td>` +
        `<td>${label(entry.p1)} ↔ ${label(entry.p2)}</td>` +
        `<td>${entry.branch}</td>` +
        `<td>${entry.expectMA.toFixed(2)} mA</td>` +
        `<td>${r.actualMA === null ? '—' : r.actualMA.toFixed(2) + ' mA'}</td>` +
        `<td>${r.pass ? '✓ 一致' : '✗ 不符'}</td>` +
        `<td>${entry.comment ?? ''}</td>`;
      table2.appendChild(tr);
    }
    root.appendChild(table2);

    const summary = document.createElement('p');
    summary.className = allPass ? 'summary pass' : 'summary fail';
    summary.textContent = allPass ? '全部预期值核对通过 ✓' : '存在不一致项，请检查 ✗';
    root.insertBefore(summary, root.firstChild);
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => ExpectedPage.boot());
  } else {
    ExpectedPage.boot();
  }
}
