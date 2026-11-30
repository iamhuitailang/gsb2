// ============================================================
// 晶石之战 —— 界面层(依赖 game.ts, 由 tsc 一起合成 app.js)
// ============================================================

function $(id: string): HTMLElement { return document.getElementById(id) as HTMLElement; }

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ---------------- 全局状态 ----------------
let deck: Deck = cloneDeck(PRESETS[2]); // 默认打开「双核换装」方便直接演示整批交换
let selOut = new Set<number>();         // 主牌中被勾选换出的下标
let selIn = new Set<number>();          // 备选中被勾选换入的下标
let pendingSwap: SwapReport | null = null;

let drawState: {
  seed: number; rng: () => number;
  hand: DeckCard[]; ev: HandEval; mulliganed: boolean;
} | null = null;

let simRows: { name: string; res: SimResult }[] = [];
let importPreview: ImportPreview | null = null;

// ---------------- 通用渲染 ----------------

function chipHtml(c: DeckCard): string {
  const def = DB_BY_NAME[c.name];
  const f = def ? def.faction : '?';
  let tip = '未知牌';
  if (def) {
    tip = KIND_LABEL[def.kind] + ' / 阵营' + def.faction + ' / 上限' + def.limit;
    if (def.allows) tip += ' / 允许阵营:' + def.allows.join(',');
    if (def.needs) tip += ' / 出场需「' + def.needs + '」阵营搭配';
    tip += ' / 印次:' + def.printings.join(',');
  }
  const bad = def && def.printings.indexOf(c.printing) >= 0 ? '' : ' unknown';
  return '<span class="chip f' + f + bad + '" title="' + esc(tip) + '">♦ ' + esc(c.name) + '<em>印' + esc(c.printing) + '</em></span>';
}

function violationsHtml(vs: Violation[]): string {
  if (vs.length === 0) return '<div class="ok">✓ 牌库当前合法</div>';
  return '<ul class="viol">' + vs.map(v =>
    '<li><b>[' + esc(v.rule) + ']</b> ' + esc(v.msg) + '</li>').join('') + '</ul>';
}

// ---------------- 牌组编辑 ----------------

function renderDeck(): void {
  ($('deck-name') as HTMLInputElement).value = deck.name;

  const mainRows = deck.main.map((c, i) => {
    const def = DB_BY_NAME[c.name];
    const kind = def ? KIND_LABEL[def.kind] : '未知';
    return '<li><label><input type="checkbox" data-out="' + i + '"' + (selOut.has(i) ? ' checked' : '') + '> 换出</label>'
      + chipHtml(c) + '<span class="kind">' + kind + '</span>'
      + '<button class="mini" data-rm-main="' + i + '">移除</button></li>';
  }).join('');
  $('main-list').innerHTML = mainRows;
  $('main-count').textContent = deck.main.length + '/' + MAIN_SIZE;

  const sideRows = deck.side.map((c, i) =>
    '<li><label><input type="checkbox" data-in="' + i + '"' + (selIn.has(i) ? ' checked' : '') + '> 换入</label>'
    + chipHtml(c) + '<button class="mini" data-rm-side="' + i + '">移除</button></li>').join('');
  $('side-list').innerHTML = sideRows;
  $('side-count').textContent = deck.side.length + '/' + SIDE_MAX;

  $('deck-validation').innerHTML = violationsHtml(validateDeck(deck.main, deck.side));

  // 加牌用的印次下拉
  const nameSel = $('add-name') as HTMLSelectElement;
  if (!nameSel.value) {
    nameSel.innerHTML = CARD_DB.map(c => '<option>' + esc(c.name) + '</option>').join('');
  }
  refreshPrintings();
  renderSwapPanel();
}

function refreshPrintings(): void {
  const name = ($('add-name') as HTMLSelectElement).value;
  const def = DB_BY_NAME[name];
  ($('add-printing') as HTMLSelectElement).innerHTML =
    def ? def.printings.map(p => '<option>' + esc(p) + '</option>').join('') : '';
}

function addCard(zone: 'main' | 'side'): void {
  const name = ($('add-name') as HTMLSelectElement).value;
  const printing = ($('add-printing') as HTMLSelectElement).value;
  if (!name || !printing) return;
  deck[zone].push(dc(name, printing));
  pendingSwap = null;
  renderDeck();
}

// ---------------- 备选交换 ----------------

function renderSwapPanel(): void {
  $('swap-info').textContent = '已选 换出 ' + selOut.size + ' 张 / 换入 ' + selIn.size + ' 张';
  if (pendingSwap && pendingSwap.ok) {
    ($('swap-apply') as HTMLButtonElement).disabled = false;
  } else {
    ($('swap-apply') as HTMLButtonElement).disabled = true;
  }
}

function runSwapCheck(): void {
  const rep = checkSwap(deck, Array.from(selOut).sort((a, b) => a - b), Array.from(selIn).sort((a, b) => a - b));
  pendingSwap = rep.ok ? rep : null;
  let html = '';
  if (rep.countError) {
    html = '<div class="bad">✗ ' + esc(rep.countError) + '</div>';
  } else if (rep.ok) {
    html = '<div class="ok">✓ 这批交换整体合法,可以点击「执行交换」生效</div>';
  } else {
    html = '<div class="bad">✗ 这批交换不合法,未生效:</div>';
    const grp = (title: string, vs: Violation[]) => vs.length === 0 ? '' :
      '<div class="grp"><b>' + title + '</b><ul class="viol">' +
      vs.map(v => '<li><b>[' + esc(v.rule) + ']</b> ' + esc(v.msg) + '</li>').join('') + '</ul></div>';
    html += grp('换进去的牌触犯:', rep.byIn);
    html += grp('换出原牌导致:', rep.byOut);
    html += grp('其他既有问题(与本次交换无关):', rep.preExisting);
  }
  $('swap-result').innerHTML = html;
  renderSwapPanel();
}

function applySwap(): void {
  if (!pendingSwap) return;
  deck.main = pendingSwap.newMain;
  deck.side = pendingSwap.newSide;
  selOut.clear(); selIn.clear();
  pendingSwap = null;
  $('swap-result').innerHTML = '<div class="ok">✓ 交换已生效</div>';
  renderDeck();
}

// ---------------- 起手试抽 ----------------

function handHtml(hand: DeckCard[], ev: HandEval): string {
  const cards = ev.cards.map(ci =>
    '<li>' + chipHtml(ci.card) + ' <span class="kind">' + ci.role + '</span> '
    + (ci.role === '单位'
      ? (ci.playable ? '<span class="ok-i">可出场</span>' : '<span class="bad-i">不可出场</span>')
      : '')
    + (ci.why ? '<div class="why">' + esc(ci.why) + '</div>' : '')
    + '</li>').join('');
  const verdict = ev.ok
    ? '<div class="ok">✓ 满足开局条件(有资源牌且有可出场单位)</div>'
    : '<div class="bad">✗ 不满足开局条件: ' + esc(ev.reasons.join(';')) + '</div>';
  return '<ul class="hand">' + cards + '</ul>' + verdict;
}

function renderDraw(): void {
  if (!drawState) { $('draw-result').innerHTML = ''; return; }
  let html = '<div><b>种子 ' + drawState.seed + ' 的起手:</b></div>' + handHtml(drawState.hand, drawState.ev);
  if (drawState.mulliganed) html += '<div class="note">(已使用唯一一次换手,必须保留第二次)</div>';
  $('draw-result').innerHTML = html;
  ($('mulligan-btn') as HTMLButtonElement).disabled = drawState.mulliganed;
}

function doDraw(): void {
  const seed = parseInt(($('seed-input') as HTMLInputElement).value, 10) || 1;
  const rng = mulberry32(seed);
  const hand = drawFrom(deck.main, rng);
  drawState = { seed, rng, hand, ev: evalHand(hand), mulliganed: false };
  renderDraw();
}

function doMulligan(): void {
  if (!drawState || drawState.mulliganed) return;
  drawState.hand = drawFrom(deck.main, drawState.rng);
  drawState.ev = evalHand(drawState.hand);
  drawState.mulliganed = true;
  renderDraw();
}

// ---------------- 批量对比 ----------------

function renderSimPicker(): void {
  const boxes = PRESETS.map((p, i) =>
    '<label><input type="checkbox" class="sim-deck" value="p' + i + '"' + (i >= 3 ? ' checked' : '') + '> ' + esc(p.name) + '</label>').join('')
    + '<label><input type="checkbox" class="sim-deck" value="cur" checked> 当前牌组(' + esc(deck.name) + ')</label>';
  $('sim-decks').innerHTML = boxes;
}

function runSim(): void {
  const n = Math.max(1, Math.min(5000, parseInt(($('sim-seeds') as HTMLInputElement).value, 10) || 200));
  simRows = [];
  const boxes = document.querySelectorAll<HTMLInputElement>('.sim-deck:checked');
  boxes.forEach(b => {
    if (b.value === 'cur') {
      const v = validateDeck(deck.main, deck.side);
      if (v.length > 0) { simRows.push({ name: deck.name + '(不合法,跳过)', res: { total: 0, passed: 0, fails: [] } }); return; }
      simRows.push({ name: deck.name, res: simulate(deck.main, n) });
    } else {
      const p = PRESETS[parseInt(b.value.slice(1), 10)];
      simRows.push({ name: p.name, res: simulate(p.main, n) });
    }
  });
  const rows = simRows.map((r, i) => {
    if (r.res.total === 0) return '<tr><td>' + esc(r.name) + '</td><td colspan="3">—</td></tr>';
    const rate = (100 * r.res.passed / r.res.total).toFixed(1);
    const chips = r.res.fails.slice(0, 60).map(f =>
      '<button class="seed" data-row="' + i + '" data-seed="' + f.seed + '">' + f.seed + '</button>').join('')
      + (r.res.fails.length > 60 ? ' …共' + r.res.fails.length + '个' : '');
    return '<tr><td>' + esc(r.name) + '</td><td>' + rate + '%</td><td>' + r.res.passed + '/' + r.res.total + '</td>'
      + '<td class="seeds">' + (chips || '无失败') + '</td></tr>';
  }).join('');
  $('sim-result').innerHTML = '<table><tr><th>牌组</th><th>满足开局条件比例</th><th>通过/种子数</th><th>失败种子(点击查看)</th></tr>' + rows + '</table>';
  $('sim-detail').innerHTML = '';
}

function showSimDetail(row: number, seed: number): void {
  const r = simRows[row];
  const f = r.res.fails.find(x => x.seed === seed);
  if (!f) return;
  let html = '<h4>失败例子: ' + esc(r.name) + ' · 种子 ' + seed + '</h4>';
  html += '<div><b>初手:</b></div>' + handHtml(f.initialHand, f.initialEval);
  if (f.mulliganed) {
    html += '<div class="note">初手不满足 → 用掉唯一一次换手,重抽:</div>' + handHtml(f.finalHand, f.finalEval);
  }
  $('sim-detail').innerHTML = html;
}

// ---------------- 导入 / 导出 ----------------

function doExport(): void {
  ($('io-text') as HTMLTextAreaElement).value = exportDeck(deck);
  $('import-result').innerHTML = '<div class="note">已导出当前牌组(含印次与版本号 ' + DB_VERSION + ')</div>';
}

function doPreviewImport(): void {
  const text = ($('io-text') as HTMLTextAreaElement).value;
  importPreview = previewImport(text, deck);
  const p = importPreview;
  if (p.error) {
    $('import-result').innerHTML = '<div class="bad">✗ ' + esc(p.error) + '</div>';
    ($('import-apply') as HTMLButtonElement).disabled = true;
    return;
  }
  let html = '';
  if (p.dbMismatch) html += '<div class="warn">⚠ ' + esc(p.dbMismatch) + '</div>';
  const statusLabel = { ok: '<span class="ok-i">✓ 精确匹配</span>', 'no-printing': '<span class="warn-i">⚠ 印次不存在</span>', 'no-name': '<span class="bad-i">✗ 牌名不存在</span>' };
  html += '<table><tr><th>区域</th><th>牌</th><th>状态</th><th>说明</th></tr>'
    + p.entries.map(e => '<tr><td>' + (e.zone === 'main' ? '主牌' : '备选') + '</td><td>' + chipHtml(e.card) + '</td><td>'
      + statusLabel[e.status] + '</td><td>' + esc(e.note) + '</td></tr>').join('') + '</table>';
  html += '<div class="grp"><b>与当前牌组的差异:</b> ';
  html += p.added.length === 0 && p.removed.length === 0 ? '完全相同' :
    '<div>新增: ' + (p.added.map(chipHtml).join('') || '无') + '</div><div>移除: ' + (p.removed.map(chipHtml).join('') || '无') + '</div>';
  html += '</div>';
  const bad = p.entries.filter(e => e.status !== 'ok').length;
  if (bad > 0) html += '<div class="warn">⚠ 有 ' + bad + ' 项无法精确匹配。确认导入将按原样保留这些牌(不会用同名其他印次替代),牌库校验会随之报错,需手动修正。</div>';
  $('import-result').innerHTML = html;
  ($('import-apply') as HTMLButtonElement).disabled = false;
}

function doApplyImport(): void {
  if (!importPreview || !importPreview.deck) return;
  deck = cloneDeck(importPreview.deck);
  selOut.clear(); selIn.clear();
  pendingSwap = null;
  drawState = null;
  importPreview = null;
  ($('import-apply') as HTMLButtonElement).disabled = true;
  renderAll();
  $('import-result').innerHTML = '<div class="ok">✓ 已导入「' + esc(deck.name) + '」,校验结果见牌库区</div>';
}

// ---------------- 事件绑定与启动 ----------------

function renderAll(): void {
  renderDeck();
  renderDraw();
  renderSimPicker();
}

function boot(): void {
  renderAll();

  $('deck-name').addEventListener('input', e => { deck.name = (e.target as HTMLInputElement).value; });
  $('add-name').addEventListener('change', refreshPrintings);
  $('add-main').addEventListener('click', () => addCard('main'));
  $('add-side').addEventListener('click', () => addCard('side'));

  $('main-list').addEventListener('click', e => {
    const t = e.target as HTMLElement;
    if (t.dataset.rmMain !== undefined) {
      deck.main.splice(parseInt(t.dataset.rmMain, 10), 1);
      selOut.clear(); pendingSwap = null; renderDeck();
    }
  });
  $('side-list').addEventListener('click', e => {
    const t = e.target as HTMLElement;
    if (t.dataset.rmSide !== undefined) {
      deck.side.splice(parseInt(t.dataset.rmSide, 10), 1);
      selIn.clear(); pendingSwap = null; renderDeck();
    }
  });
  $('main-list').addEventListener('change', e => {
    const t = e.target as HTMLInputElement;
    if (t.dataset.out !== undefined) {
      const i = parseInt(t.dataset.out, 10);
      if (t.checked) selOut.add(i); else selOut.delete(i);
      pendingSwap = null; $('swap-result').innerHTML = ''; renderSwapPanel();
    }
  });
  $('side-list').addEventListener('change', e => {
    const t = e.target as HTMLInputElement;
    if (t.dataset.in !== undefined) {
      const i = parseInt(t.dataset.in, 10);
      if (t.checked) selIn.add(i); else selIn.delete(i);
      pendingSwap = null; $('swap-result').innerHTML = ''; renderSwapPanel();
    }
  });

  $('swap-check').addEventListener('click', runSwapCheck);
  $('swap-apply').addEventListener('click', applySwap);

  $('draw-btn').addEventListener('click', doDraw);
  $('mulligan-btn').addEventListener('click', doMulligan);

  $('sim-run').addEventListener('click', runSim);
  $('sim-result').addEventListener('click', e => {
    const t = e.target as HTMLElement;
    if (t.dataset.seed !== undefined) showSimDetail(parseInt(t.dataset.row || '0', 10), parseInt(t.dataset.seed, 10));
  });

  $('export-btn').addEventListener('click', doExport);
  $('import-preview-btn').addEventListener('click', doPreviewImport);
  $('import-apply').addEventListener('click', doApplyImport);
  $('legacy-btn').addEventListener('click', () => {
    ($('io-text') as HTMLTextAreaElement).value = LEGACY_EXPORT_SAMPLE;
    doPreviewImport();
  });

  const presetBox = $('presets');
  PRESETS.forEach((p, i) => {
    const b = document.createElement('button');
    b.textContent = '载入: ' + p.name;
    b.addEventListener('click', () => {
      deck = cloneDeck(p);
      selOut.clear(); selIn.clear(); pendingSwap = null; drawState = null;
      $('swap-result').innerHTML = ''; $('import-result').innerHTML = '';
      renderAll();
    });
    presetBox.appendChild(b);
  });
}

boot();
