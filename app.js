"use strict";
// ============================================================
// 晶石之战 —— 纯逻辑层(无 DOM,可单独编译后在 Node 里自测)
// ============================================================
const DB_VERSION = '2026.1';
const MAIN_SIZE = 12;
const SIDE_MAX = 4;
const HAND_SIZE = 4;
const KIND_LABEL = { core: '核心', resource: '资源', unit: '单位' };
const CARD_DB = [
    // 核心牌: 限 1, 限制主牌阵营
    { name: '焰心图腾', faction: '焰', kind: 'core', limit: 1, allows: ['焰', '影'], printings: ['A', 'B'] },
    { name: '霜冠图腾', faction: '霜', kind: 'core', limit: 1, allows: ['霜', '林'], printings: ['A'] },
    { name: '苍翠图腾', faction: '林', kind: 'core', limit: 1, allows: ['林', '焰', '辉'], printings: ['A', 'C'] },
    // 资源牌
    { name: '焰晶', faction: '焰', kind: 'resource', limit: 3, printings: ['1', '2', '3', '4'] },
    { name: '霜晶', faction: '霜', kind: 'resource', limit: 3, printings: ['1', '2'] },
    { name: '林晶', faction: '林', kind: 'resource', limit: 3, printings: ['1', '2'] },
    { name: '影晶', faction: '影', kind: 'resource', limit: 3, printings: ['1'] },
    { name: '辉晶', faction: '辉', kind: 'resource', limit: 3, printings: ['1'] },
    { name: '灵石', faction: '中', kind: 'resource', limit: 3, printings: ['1', '2'] },
    // 单位牌
    { name: '焰拳', faction: '焰', kind: 'unit', limit: 3, printings: ['1', '2'] },
    { name: '焰舞姬', faction: '焰', kind: 'unit', limit: 3, needs: '影', printings: ['1'] },
    { name: '霜刺', faction: '霜', kind: 'unit', limit: 3, printings: ['1', '2'] },
    { name: '霜卫', faction: '霜', kind: 'unit', limit: 3, needs: '林', printings: ['1'] },
    { name: '林行者', faction: '林', kind: 'unit', limit: 3, printings: ['1', '2'] },
    { name: '林语者', faction: '林', kind: 'unit', limit: 3, needs: '辉', printings: ['1'] },
    { name: '影刃', faction: '影', kind: 'unit', limit: 3, printings: ['1'] },
    { name: '影双子', faction: '影', kind: 'unit', limit: 2, needs: '影', printings: ['1'] },
    { name: '辉骑士', faction: '辉', kind: 'unit', limit: 2, printings: ['1'] },
    { name: '流浪剑客', faction: '中', kind: 'unit', limit: 3, printings: ['1', '2'] },
    { name: '集市商贩', faction: '中', kind: 'unit', limit: 3, printings: ['1'] },
    { name: '云游诗人', faction: '中', kind: 'unit', limit: 3, printings: ['1'] },
    { name: '哨戒石像', faction: '中', kind: 'unit', limit: 3, printings: ['1'] },
];
const DB_BY_NAME = {};
for (const c of CARD_DB)
    DB_BY_NAME[c.name] = c;
function dc(name, printing) { return { name, printing }; }
function cardLabel(c) { return '♦' + c.name + '·印' + c.printing; }
function cloneDeck(d) {
    return { name: d.name, main: d.main.map(c => ({ ...c })), side: d.side.map(c => ({ ...c })) };
}
function validateDeck(main, side) {
    const out = [];
    const all = main.concat(side);
    // 未知牌 / 未知印次(导入的旧版牌不会被同名替换, 在这里显式报错)
    for (const c of all) {
        const def = DB_BY_NAME[c.name];
        if (!def) {
            out.push({ rule: '未知牌', msg: cardLabel(c) + ' 在当前版本 ' + DB_VERSION + ' 中不存在(未用同名牌替代,请手动处理)', names: [c.name] });
        }
        else if (def.printings.indexOf(c.printing) < 0) {
            out.push({ rule: '未知印次', msg: '♦' + c.name + ' 没有印次「' + c.printing + '」(当前版本印次:' + def.printings.join('/') + '),未用其他印次替代', names: [c.name] });
        }
    }
    if (main.length !== MAIN_SIZE) {
        out.push({ rule: '主牌数量', msg: '主牌应为 ' + MAIN_SIZE + ' 张,当前 ' + main.length + ' 张', names: [] });
    }
    if (side.length > SIDE_MAX) {
        out.push({ rule: '备选数量', msg: '备选最多 ' + SIDE_MAX + ' 张,当前 ' + side.length + ' 张', names: [] });
    }
    // 同一卡不同印次共享总数量上限(主牌+备选合计)
    const totals = {};
    for (const c of all)
        totals[c.name] = (totals[c.name] || 0) + 1;
    for (const name in totals) {
        const def = DB_BY_NAME[name];
        if (def && totals[name] > def.limit) {
            const copies = all.filter(c => c.name === name).map(cardLabel).join('、');
            out.push({ rule: '数量上限', msg: '「♦' + name + '」合计 ' + totals[name] + ' 张 > 上限 ' + def.limit + '(' + copies + ')', names: [name] });
        }
    }
    // 核心牌: 主牌至少 1 张; 主牌中每张牌的阵营须被每张核心牌允许(中立牌除外)
    const cores = main.filter(c => { const d = DB_BY_NAME[c.name]; return d && d.kind === 'core'; });
    if (cores.length === 0) {
        out.push({ rule: '核心牌', msg: '主牌必须包含至少 1 张核心牌', names: [] });
    }
    for (const core of cores) {
        const cdef = DB_BY_NAME[core.name];
        if (!cdef || !cdef.allows)
            continue;
        for (const x of main) {
            if (x === core)
                continue;
            const xdef = DB_BY_NAME[x.name];
            if (!xdef || xdef.faction === '中')
                continue;
            if (cdef.allows.indexOf(xdef.faction) < 0) {
                out.push({
                    rule: '阵营限制',
                    msg: cardLabel(x) + '(阵营' + xdef.faction + ')不被核心牌「♦' + core.name + '」允许(允许:' + cdef.allows.join('/') + ')',
                    names: [x.name, core.name],
                });
            }
        }
    }
    return out;
}
function checkSwap(deck, outIdx, inIdx) {
    const outs = outIdx.map(i => deck.main[i]);
    const ins = inIdx.map(i => deck.side[i]);
    const newMain = deck.main.filter((_, i) => outIdx.indexOf(i) < 0).concat(ins);
    const newSide = deck.side.filter((_, i) => inIdx.indexOf(i) < 0).concat(outs);
    const rep = { ok: false, byIn: [], byOut: [], preExisting: [], newMain, newSide };
    if (outs.length === 0 || outs.length !== ins.length) {
        rep.countError = '交换须整批进行: 换出与换入数量需一致且至少 1 张(当前换出 ' + outs.length + ' / 换入 ' + ins.length + ')';
        return rep;
    }
    const inNames = ins.map(c => c.name);
    const outNames = outs.map(c => c.name);
    for (const v of validateDeck(newMain, newSide)) {
        const hitIn = v.names.some(n => inNames.indexOf(n) >= 0);
        const hitOut = v.names.some(n => outNames.indexOf(n) >= 0);
        if (hitIn)
            rep.byIn.push(v);
        else if (hitOut)
            rep.byOut.push(v);
        else
            rep.preExisting.push(v);
    }
    rep.ok = rep.byIn.length + rep.byOut.length + rep.preExisting.length === 0;
    return rep;
}
// ------------------------------------------------------------
// 起手抽牌: 固定种子, 允许一次整手洗回重抽
// ------------------------------------------------------------
function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
function drawFrom(main, rng) {
    const arr = main.slice();
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const t = arr[i];
        arr[i] = arr[j];
        arr[j] = t;
    }
    return arr.slice(0, HAND_SIZE);
}
// 开局条件: 起手至少 1 张资源牌, 且至少 1 张出场资格满足的单位牌
function evalHand(hand) {
    const cards = hand.map(c => {
        const def = DB_BY_NAME[c.name];
        if (!def)
            return { card: c, role: '未知', playable: false, why: '未知牌,无法出场' };
        if (def.kind !== 'unit')
            return { card: c, role: KIND_LABEL[def.kind], playable: true, why: '' };
        if (!def.needs)
            return { card: c, role: '单位', playable: true, why: '无搭配要求' };
        const met = hand.some(o => o !== c && DB_BY_NAME[o.name] && DB_BY_NAME[o.name].faction === def.needs);
        return {
            card: c, role: '单位', playable: met,
            why: met ? '出场资格✓ 起手有「' + def.needs + '」阵营牌搭配' : '出场资格✗ 需要起手另有「' + def.needs + '」阵营牌',
        };
    });
    const hasResource = cards.some((c, i) => DB_BY_NAME[hand[i].name] && DB_BY_NAME[hand[i].name].kind === 'resource');
    const hasPlayableUnit = cards.some(c => c.role === '单位' && c.playable);
    const reasons = [];
    if (!hasResource)
        reasons.push('没有资源牌');
    if (!hasPlayableUnit)
        reasons.push('没有出场资格满足的单位牌');
    return { ok: hasResource && hasPlayableUnit, reasons, cards };
}
function drawWithSeed(main, seed) {
    const rng = mulberry32(seed);
    const h1 = drawFrom(main, rng);
    const e1 = evalHand(h1);
    if (e1.ok) {
        return { seed, initialHand: h1, initialEval: e1, mulliganed: false, finalHand: h1, finalEval: e1, ok: true };
    }
    const h2 = drawFrom(main, rng);
    const e2 = evalHand(h2);
    return { seed, initialHand: h1, initialEval: e1, mulliganed: true, finalHand: h2, finalEval: e2, ok: e2.ok };
}
function simulate(main, seedCount) {
    const fails = [];
    let passed = 0;
    for (let s = 1; s <= seedCount; s++) {
        const r = drawWithSeed(main, s);
        if (r.ok)
            passed++;
        else
            fails.push(r);
    }
    return { total: seedCount, passed, fails };
}
function exportDeck(deck) {
    const f = { format: 'gsb-deck', db: DB_VERSION, name: deck.name, main: deck.main, side: deck.side };
    return JSON.stringify(f, null, 2);
}
function multisetDiff(next, cur) {
    const key = (c) => c.name + '|' + c.printing;
    const cnt = {};
    for (const c of cur)
        cnt[key(c)] = (cnt[key(c)] || 0) + 1;
    const added = [];
    for (const c of next) {
        const k = key(c);
        if (cnt[k] > 0)
            cnt[k]--;
        else
            added.push(c);
    }
    const removed = [];
    const cnt2 = {};
    for (const c of next)
        cnt2[key(c)] = (cnt2[key(c)] || 0) + 1;
    for (const c of cur) {
        const k = key(c);
        if (cnt2[k] > 0)
            cnt2[k]--;
        else
            removed.push(c);
    }
    return { added, removed };
}
function previewImport(text, current) {
    let obj;
    try {
        obj = JSON.parse(text);
    }
    catch (e) {
        return { entries: [], added: [], removed: [], error: 'JSON 解析失败: ' + e.message };
    }
    if (obj.format !== 'gsb-deck' || !Array.isArray(obj.main) || !Array.isArray(obj.side)) {
        return { entries: [], added: [], removed: [], error: '格式不正确: 需要 {format:"gsb-deck", main:[...], side:[...]}' };
    }
    const norm = (a) => a.map(c => ({ name: String(c.name), printing: String(c.printing) }));
    const deck = { name: String(obj.name || '未命名'), main: norm(obj.main), side: norm(obj.side) };
    const entries = [];
    for (const zone of ['main', 'side']) {
        for (const c of deck[zone]) {
            const def = DB_BY_NAME[c.name];
            if (!def) {
                entries.push({ zone, card: c, status: 'no-name', note: '当前版本没有这张牌,按原样保留并标记,不会用同名牌替代' });
            }
            else if (def.printings.indexOf(c.printing) < 0) {
                entries.push({ zone, card: c, status: 'no-printing', note: '印次不存在(现有:' + def.printings.join('/') + '),按原样保留,不会换成其他印次' });
            }
            else {
                entries.push({ zone, card: c, status: 'ok', note: '精确匹配' });
            }
        }
    }
    const diff = multisetDiff(deck.main.concat(deck.side), current.main.concat(current.side));
    return {
        entries, added: diff.added, removed: diff.removed, deck,
        dbMismatch: obj.db && obj.db !== DB_VERSION ? '导出版本 ' + obj.db + ' ≠ 当前版本 ' + DB_VERSION + ',请核对下方标记项' : undefined,
    };
}
// ------------------------------------------------------------
// 预设牌组(含故意卡住限制的例子)
// ------------------------------------------------------------
const PRESETS = [
    {
        name: '霜林均衡(合法)',
        main: [dc('霜冠图腾', 'A'), dc('霜晶', '1'), dc('霜晶', '2'), dc('霜晶', '1'), dc('林晶', '1'), dc('林晶', '2'),
            dc('霜刺', '1'), dc('霜刺', '2'), dc('霜卫', '1'), dc('林行者', '1'), dc('林行者', '2'), dc('霜卫', '1')],
        side: [dc('霜刺', '1'), dc('林行者', '1'), dc('霜卫', '1'), dc('辉晶', '1')],
    },
    {
        name: '满编焰晶(故意超上限)',
        main: [dc('焰心图腾', 'A'), dc('焰晶', '1'), dc('焰晶', '2'), dc('焰晶', '3'), dc('焰拳', '1'), dc('焰拳', '2'),
            dc('焰拳', '1'), dc('焰舞姬', '1'), dc('影晶', '1'), dc('影刃', '1'), dc('影刃', '1'), dc('影双子', '1')],
        side: [dc('焰晶', '4'), dc('影晶', '1'), dc('霜刺', '1'), dc('流浪剑客', '1')],
    },
    {
        name: '双核换装(单换不行/整批合法)',
        main: [dc('焰心图腾', 'A'), dc('焰晶', '1'), dc('焰晶', '2'), dc('焰拳', '1'), dc('灵石', '1'), dc('灵石', '2'),
            dc('灵石', '1'), dc('流浪剑客', '1'), dc('流浪剑客', '2'), dc('集市商贩', '1'), dc('云游诗人', '1'), dc('哨戒石像', '1')],
        side: [dc('霜冠图腾', 'A'), dc('霜晶', '1'), dc('霜刺', '1'), dc('霜刺', '2')],
    },
    {
        name: '薄资源快攻(开局看脸)',
        main: [dc('焰心图腾', 'B'), dc('焰晶', '1'), dc('影晶', '1'), dc('焰拳', '1'), dc('焰拳', '2'), dc('焰拳', '1'),
            dc('焰舞姬', '1'), dc('焰舞姬', '1'), dc('影刃', '1'), dc('影刃', '1'), dc('影双子', '1'), dc('影双子', '1')],
        side: [dc('焰晶', '2'), dc('焰晶', '3'), dc('影晶', '1'), dc('灵石', '1')],
    },
    {
        name: '厚资源控制(开局较稳)',
        main: [dc('霜冠图腾', 'A'), dc('霜晶', '1'), dc('霜晶', '2'), dc('霜晶', '1'), dc('林晶', '1'), dc('林晶', '2'),
            dc('林晶', '1'), dc('霜刺', '1'), dc('霜刺', '2'), dc('霜卫', '1'), dc('林行者', '1'), dc('林行者', '2')],
        side: [dc('霜卫', '1'), dc('林行者', '1'), dc('霜刺', '1'), dc('灵石', '1')],
    },
];
// 旧版本导出的样例: 「旧誓约者」已被新版本移除, 「焰拳·印9」从未存在 —— 用于演示导入预览
const LEGACY_EXPORT_SAMPLE = JSON.stringify({
    format: 'gsb-deck',
    db: '2024.2',
    name: '旧版誓约套',
    main: [
        { name: '旧誓约者', printing: '1' },
        { name: '焰心图腾', printing: 'A' },
        { name: '焰晶', printing: '1' }, { name: '焰晶', printing: '2' }, { name: '焰晶', printing: '3' },
        { name: '焰拳', printing: '9' },
        { name: '焰拳', printing: '1' }, { name: '焰舞姬', printing: '1' },
        { name: '影晶', printing: '1' }, { name: '影刃', printing: '1' }, { name: '影刃', printing: '1' },
        { name: '灵石', printing: '1' },
    ],
    side: [
        { name: '辉骑士', printing: '1' },
        { name: '霜刺', printing: '1' },
    ],
}, null, 2);
// ============================================================
// 晶石之战 —— 界面层(依赖 game.ts, 由 tsc 一起合成 app.js)
// ============================================================
function $(id) { return document.getElementById(id); }
function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
// ---------------- 全局状态 ----------------
let deck = cloneDeck(PRESETS[2]); // 默认打开「双核换装」方便直接演示整批交换
let selOut = new Set(); // 主牌中被勾选换出的下标
let selIn = new Set(); // 备选中被勾选换入的下标
let pendingSwap = null;
let drawState = null;
let simRows = [];
let importPreview = null;
// ---------------- 通用渲染 ----------------
function chipHtml(c) {
    const def = DB_BY_NAME[c.name];
    const f = def ? def.faction : '?';
    let tip = '未知牌';
    if (def) {
        tip = KIND_LABEL[def.kind] + ' / 阵营' + def.faction + ' / 上限' + def.limit;
        if (def.allows)
            tip += ' / 允许阵营:' + def.allows.join(',');
        if (def.needs)
            tip += ' / 出场需「' + def.needs + '」阵营搭配';
        tip += ' / 印次:' + def.printings.join(',');
    }
    const bad = def && def.printings.indexOf(c.printing) >= 0 ? '' : ' unknown';
    return '<span class="chip f' + f + bad + '" title="' + esc(tip) + '">♦ ' + esc(c.name) + '<em>印' + esc(c.printing) + '</em></span>';
}
function violationsHtml(vs) {
    if (vs.length === 0)
        return '<div class="ok">✓ 牌库当前合法</div>';
    return '<ul class="viol">' + vs.map(v => '<li><b>[' + esc(v.rule) + ']</b> ' + esc(v.msg) + '</li>').join('') + '</ul>';
}
// ---------------- 牌组编辑 ----------------
function renderDeck() {
    $('deck-name').value = deck.name;
    const mainRows = deck.main.map((c, i) => {
        const def = DB_BY_NAME[c.name];
        const kind = def ? KIND_LABEL[def.kind] : '未知';
        return '<li><label><input type="checkbox" data-out="' + i + '"' + (selOut.has(i) ? ' checked' : '') + '> 换出</label>'
            + chipHtml(c) + '<span class="kind">' + kind + '</span>'
            + '<button class="mini" data-rm-main="' + i + '">移除</button></li>';
    }).join('');
    $('main-list').innerHTML = mainRows;
    $('main-count').textContent = deck.main.length + '/' + MAIN_SIZE;
    const sideRows = deck.side.map((c, i) => '<li><label><input type="checkbox" data-in="' + i + '"' + (selIn.has(i) ? ' checked' : '') + '> 换入</label>'
        + chipHtml(c) + '<button class="mini" data-rm-side="' + i + '">移除</button></li>').join('');
    $('side-list').innerHTML = sideRows;
    $('side-count').textContent = deck.side.length + '/' + SIDE_MAX;
    $('deck-validation').innerHTML = violationsHtml(validateDeck(deck.main, deck.side));
    // 加牌用的印次下拉
    const nameSel = $('add-name');
    if (!nameSel.value) {
        nameSel.innerHTML = CARD_DB.map(c => '<option>' + esc(c.name) + '</option>').join('');
    }
    refreshPrintings();
    renderSwapPanel();
}
function refreshPrintings() {
    const name = $('add-name').value;
    const def = DB_BY_NAME[name];
    $('add-printing').innerHTML =
        def ? def.printings.map(p => '<option>' + esc(p) + '</option>').join('') : '';
}
function addCard(zone) {
    const name = $('add-name').value;
    const printing = $('add-printing').value;
    if (!name || !printing)
        return;
    deck[zone].push(dc(name, printing));
    pendingSwap = null;
    renderDeck();
}
// ---------------- 备选交换 ----------------
function renderSwapPanel() {
    $('swap-info').textContent = '已选 换出 ' + selOut.size + ' 张 / 换入 ' + selIn.size + ' 张';
    if (pendingSwap && pendingSwap.ok) {
        $('swap-apply').disabled = false;
    }
    else {
        $('swap-apply').disabled = true;
    }
}
function runSwapCheck() {
    const rep = checkSwap(deck, Array.from(selOut).sort((a, b) => a - b), Array.from(selIn).sort((a, b) => a - b));
    pendingSwap = rep.ok ? rep : null;
    let html = '';
    if (rep.countError) {
        html = '<div class="bad">✗ ' + esc(rep.countError) + '</div>';
    }
    else if (rep.ok) {
        html = '<div class="ok">✓ 这批交换整体合法,可以点击「执行交换」生效</div>';
    }
    else {
        html = '<div class="bad">✗ 这批交换不合法,未生效:</div>';
        const grp = (title, vs) => vs.length === 0 ? '' :
            '<div class="grp"><b>' + title + '</b><ul class="viol">' +
                vs.map(v => '<li><b>[' + esc(v.rule) + ']</b> ' + esc(v.msg) + '</li>').join('') + '</ul></div>';
        html += grp('换进去的牌触犯:', rep.byIn);
        html += grp('换出原牌导致:', rep.byOut);
        html += grp('其他既有问题(与本次交换无关):', rep.preExisting);
    }
    $('swap-result').innerHTML = html;
    renderSwapPanel();
}
function applySwap() {
    if (!pendingSwap)
        return;
    deck.main = pendingSwap.newMain;
    deck.side = pendingSwap.newSide;
    selOut.clear();
    selIn.clear();
    pendingSwap = null;
    $('swap-result').innerHTML = '<div class="ok">✓ 交换已生效</div>';
    renderDeck();
}
// ---------------- 起手试抽 ----------------
function handHtml(hand, ev) {
    const cards = ev.cards.map(ci => '<li>' + chipHtml(ci.card) + ' <span class="kind">' + ci.role + '</span> '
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
function renderDraw() {
    if (!drawState) {
        $('draw-result').innerHTML = '';
        return;
    }
    let html = '<div><b>种子 ' + drawState.seed + ' 的起手:</b></div>' + handHtml(drawState.hand, drawState.ev);
    if (drawState.mulliganed)
        html += '<div class="note">(已使用唯一一次换手,必须保留第二次)</div>';
    $('draw-result').innerHTML = html;
    $('mulligan-btn').disabled = drawState.mulliganed;
}
function doDraw() {
    const seed = parseInt($('seed-input').value, 10) || 1;
    const rng = mulberry32(seed);
    const hand = drawFrom(deck.main, rng);
    drawState = { seed, rng, hand, ev: evalHand(hand), mulliganed: false };
    renderDraw();
}
function doMulligan() {
    if (!drawState || drawState.mulliganed)
        return;
    drawState.hand = drawFrom(deck.main, drawState.rng);
    drawState.ev = evalHand(drawState.hand);
    drawState.mulliganed = true;
    renderDraw();
}
// ---------------- 批量对比 ----------------
function renderSimPicker() {
    const boxes = PRESETS.map((p, i) => '<label><input type="checkbox" class="sim-deck" value="p' + i + '"' + (i >= 3 ? ' checked' : '') + '> ' + esc(p.name) + '</label>').join('')
        + '<label><input type="checkbox" class="sim-deck" value="cur" checked> 当前牌组(' + esc(deck.name) + ')</label>';
    $('sim-decks').innerHTML = boxes;
}
function runSim() {
    const n = Math.max(1, Math.min(5000, parseInt($('sim-seeds').value, 10) || 200));
    simRows = [];
    const boxes = document.querySelectorAll('.sim-deck:checked');
    boxes.forEach(b => {
        if (b.value === 'cur') {
            const v = validateDeck(deck.main, deck.side);
            if (v.length > 0) {
                simRows.push({ name: deck.name + '(不合法,跳过)', res: { total: 0, passed: 0, fails: [] } });
                return;
            }
            simRows.push({ name: deck.name, res: simulate(deck.main, n) });
        }
        else {
            const p = PRESETS[parseInt(b.value.slice(1), 10)];
            simRows.push({ name: p.name, res: simulate(p.main, n) });
        }
    });
    const rows = simRows.map((r, i) => {
        if (r.res.total === 0)
            return '<tr><td>' + esc(r.name) + '</td><td colspan="3">—</td></tr>';
        const rate = (100 * r.res.passed / r.res.total).toFixed(1);
        const chips = r.res.fails.slice(0, 60).map(f => '<button class="seed" data-row="' + i + '" data-seed="' + f.seed + '">' + f.seed + '</button>').join('')
            + (r.res.fails.length > 60 ? ' …共' + r.res.fails.length + '个' : '');
        return '<tr><td>' + esc(r.name) + '</td><td>' + rate + '%</td><td>' + r.res.passed + '/' + r.res.total + '</td>'
            + '<td class="seeds">' + (chips || '无失败') + '</td></tr>';
    }).join('');
    $('sim-result').innerHTML = '<table><tr><th>牌组</th><th>满足开局条件比例</th><th>通过/种子数</th><th>失败种子(点击查看)</th></tr>' + rows + '</table>';
    $('sim-detail').innerHTML = '';
}
function showSimDetail(row, seed) {
    const r = simRows[row];
    const f = r.res.fails.find(x => x.seed === seed);
    if (!f)
        return;
    let html = '<h4>失败例子: ' + esc(r.name) + ' · 种子 ' + seed + '</h4>';
    html += '<div><b>初手:</b></div>' + handHtml(f.initialHand, f.initialEval);
    if (f.mulliganed) {
        html += '<div class="note">初手不满足 → 用掉唯一一次换手,重抽:</div>' + handHtml(f.finalHand, f.finalEval);
    }
    $('sim-detail').innerHTML = html;
}
// ---------------- 导入 / 导出 ----------------
function doExport() {
    $('io-text').value = exportDeck(deck);
    $('import-result').innerHTML = '<div class="note">已导出当前牌组(含印次与版本号 ' + DB_VERSION + ')</div>';
}
function doPreviewImport() {
    const text = $('io-text').value;
    importPreview = previewImport(text, deck);
    const p = importPreview;
    if (p.error) {
        $('import-result').innerHTML = '<div class="bad">✗ ' + esc(p.error) + '</div>';
        $('import-apply').disabled = true;
        return;
    }
    let html = '';
    if (p.dbMismatch)
        html += '<div class="warn">⚠ ' + esc(p.dbMismatch) + '</div>';
    const statusLabel = { ok: '<span class="ok-i">✓ 精确匹配</span>', 'no-printing': '<span class="warn-i">⚠ 印次不存在</span>', 'no-name': '<span class="bad-i">✗ 牌名不存在</span>' };
    html += '<table><tr><th>区域</th><th>牌</th><th>状态</th><th>说明</th></tr>'
        + p.entries.map(e => '<tr><td>' + (e.zone === 'main' ? '主牌' : '备选') + '</td><td>' + chipHtml(e.card) + '</td><td>'
            + statusLabel[e.status] + '</td><td>' + esc(e.note) + '</td></tr>').join('') + '</table>';
    html += '<div class="grp"><b>与当前牌组的差异:</b> ';
    html += p.added.length === 0 && p.removed.length === 0 ? '完全相同' :
        '<div>新增: ' + (p.added.map(chipHtml).join('') || '无') + '</div><div>移除: ' + (p.removed.map(chipHtml).join('') || '无') + '</div>';
    html += '</div>';
    const bad = p.entries.filter(e => e.status !== 'ok').length;
    if (bad > 0)
        html += '<div class="warn">⚠ 有 ' + bad + ' 项无法精确匹配。确认导入将按原样保留这些牌(不会用同名其他印次替代),牌库校验会随之报错,需手动修正。</div>';
    $('import-result').innerHTML = html;
    $('import-apply').disabled = false;
}
function doApplyImport() {
    if (!importPreview || !importPreview.deck)
        return;
    deck = cloneDeck(importPreview.deck);
    selOut.clear();
    selIn.clear();
    pendingSwap = null;
    drawState = null;
    importPreview = null;
    $('import-apply').disabled = true;
    renderAll();
    $('import-result').innerHTML = '<div class="ok">✓ 已导入「' + esc(deck.name) + '」,校验结果见牌库区</div>';
}
// ---------------- 事件绑定与启动 ----------------
function renderAll() {
    renderDeck();
    renderDraw();
    renderSimPicker();
}
function boot() {
    renderAll();
    $('deck-name').addEventListener('input', e => { deck.name = e.target.value; });
    $('add-name').addEventListener('change', refreshPrintings);
    $('add-main').addEventListener('click', () => addCard('main'));
    $('add-side').addEventListener('click', () => addCard('side'));
    $('main-list').addEventListener('click', e => {
        const t = e.target;
        if (t.dataset.rmMain !== undefined) {
            deck.main.splice(parseInt(t.dataset.rmMain, 10), 1);
            selOut.clear();
            pendingSwap = null;
            renderDeck();
        }
    });
    $('side-list').addEventListener('click', e => {
        const t = e.target;
        if (t.dataset.rmSide !== undefined) {
            deck.side.splice(parseInt(t.dataset.rmSide, 10), 1);
            selIn.clear();
            pendingSwap = null;
            renderDeck();
        }
    });
    $('main-list').addEventListener('change', e => {
        const t = e.target;
        if (t.dataset.out !== undefined) {
            const i = parseInt(t.dataset.out, 10);
            if (t.checked)
                selOut.add(i);
            else
                selOut.delete(i);
            pendingSwap = null;
            $('swap-result').innerHTML = '';
            renderSwapPanel();
        }
    });
    $('side-list').addEventListener('change', e => {
        const t = e.target;
        if (t.dataset.in !== undefined) {
            const i = parseInt(t.dataset.in, 10);
            if (t.checked)
                selIn.add(i);
            else
                selIn.delete(i);
            pendingSwap = null;
            $('swap-result').innerHTML = '';
            renderSwapPanel();
        }
    });
    $('swap-check').addEventListener('click', runSwapCheck);
    $('swap-apply').addEventListener('click', applySwap);
    $('draw-btn').addEventListener('click', doDraw);
    $('mulligan-btn').addEventListener('click', doMulligan);
    $('sim-run').addEventListener('click', runSim);
    $('sim-result').addEventListener('click', e => {
        const t = e.target;
        if (t.dataset.seed !== undefined)
            showSimDetail(parseInt(t.dataset.row || '0', 10), parseInt(t.dataset.seed, 10));
    });
    $('export-btn').addEventListener('click', doExport);
    $('import-preview-btn').addEventListener('click', doPreviewImport);
    $('import-apply').addEventListener('click', doApplyImport);
    $('legacy-btn').addEventListener('click', () => {
        $('io-text').value = LEGACY_EXPORT_SAMPLE;
        doPreviewImport();
    });
    const presetBox = $('presets');
    PRESETS.forEach((p, i) => {
        const b = document.createElement('button');
        b.textContent = '载入: ' + p.name;
        b.addEventListener('click', () => {
            deck = cloneDeck(p);
            selOut.clear();
            selIn.clear();
            pendingSwap = null;
            drawState = null;
            $('swap-result').innerHTML = '';
            $('import-result').innerHTML = '';
            renderAll();
        });
        presetBox.appendChild(b);
    });
}
boot();
