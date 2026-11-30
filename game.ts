// ============================================================
// 晶石之战 —— 纯逻辑层(无 DOM,可单独编译后在 Node 里自测)
// ============================================================

type Faction = '焰' | '霜' | '林' | '影' | '辉' | '中';
type Kind = 'core' | 'resource' | 'unit';

interface CardDef {
  name: string;
  faction: Faction;
  kind: Kind;
  limit: number;          // 主牌+备选 合计数量上限(同一卡的不同印次共享)
  allows?: Faction[];     // 核心牌: 允许同队的阵营(中立牌'中'总是允许)
  needs?: Faction;        // 出场资格: 起手中需另有该阵营的牌
  printings: string[];    // 当前版本存在的印次
}

const DB_VERSION = '2026.1';
const MAIN_SIZE = 12;
const SIDE_MAX = 4;
const HAND_SIZE = 4;

const KIND_LABEL: { [k in Kind]: string } = { core: '核心', resource: '资源', unit: '单位' };

const CARD_DB: CardDef[] = [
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

const DB_BY_NAME: { [name: string]: CardDef } = {};
for (const c of CARD_DB) DB_BY_NAME[c.name] = c;

// ------------------------------------------------------------
// 牌组模型
// ------------------------------------------------------------

interface DeckCard { name: string; printing: string; }
interface Deck { name: string; main: DeckCard[]; side: DeckCard[]; }

function dc(name: string, printing: string): DeckCard { return { name, printing }; }
function cardLabel(c: DeckCard): string { return '♦' + c.name + '·印' + c.printing; }
function cloneDeck(d: Deck): Deck {
  return { name: d.name, main: d.main.map(c => ({ ...c })), side: d.side.map(c => ({ ...c })) };
}

// ------------------------------------------------------------
// 牌库校验
// ------------------------------------------------------------

interface Violation {
  rule: string;      // 触犯的规则
  msg: string;       // 具体描述
  names: string[];   // 涉及的牌名(用于交换时归因到 换入/换出)
}

function validateDeck(main: DeckCard[], side: DeckCard[]): Violation[] {
  const out: Violation[] = [];
  const all = main.concat(side);

  // 未知牌 / 未知印次(导入的旧版牌不会被同名替换, 在这里显式报错)
  for (const c of all) {
    const def = DB_BY_NAME[c.name];
    if (!def) {
      out.push({ rule: '未知牌', msg: cardLabel(c) + ' 在当前版本 ' + DB_VERSION + ' 中不存在(未用同名牌替代,请手动处理)', names: [c.name] });
    } else if (def.printings.indexOf(c.printing) < 0) {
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
  const totals: { [n: string]: number } = {};
  for (const c of all) totals[c.name] = (totals[c.name] || 0) + 1;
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
    if (!cdef || !cdef.allows) continue;
    for (const x of main) {
      if (x === core) continue;
      const xdef = DB_BY_NAME[x.name];
      if (!xdef || xdef.faction === '中') continue;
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

// ------------------------------------------------------------
// 备选交换: 一批交换整体校验, 错误归因到 换入/换出 的牌
// ------------------------------------------------------------

interface SwapReport {
  ok: boolean;
  countError?: string;
  byIn: Violation[];    // 换进去的牌触发的
  byOut: Violation[];   // 换出原牌导致的
  preExisting: Violation[]; // 与本次交换无关的既有问题
  newMain: DeckCard[];
  newSide: DeckCard[];
}

function checkSwap(deck: Deck, outIdx: number[], inIdx: number[]): SwapReport {
  const outs = outIdx.map(i => deck.main[i]);
  const ins = inIdx.map(i => deck.side[i]);
  const newMain = deck.main.filter((_, i) => outIdx.indexOf(i) < 0).concat(ins);
  const newSide = deck.side.filter((_, i) => inIdx.indexOf(i) < 0).concat(outs);
  const rep: SwapReport = { ok: false, byIn: [], byOut: [], preExisting: [], newMain, newSide };

  if (outs.length === 0 || outs.length !== ins.length) {
    rep.countError = '交换须整批进行: 换出与换入数量需一致且至少 1 张(当前换出 ' + outs.length + ' / 换入 ' + ins.length + ')';
    return rep;
  }
  const inNames = ins.map(c => c.name);
  const outNames = outs.map(c => c.name);
  for (const v of validateDeck(newMain, newSide)) {
    const hitIn = v.names.some(n => inNames.indexOf(n) >= 0);
    const hitOut = v.names.some(n => outNames.indexOf(n) >= 0);
    if (hitIn) rep.byIn.push(v);
    else if (hitOut) rep.byOut.push(v);
    else rep.preExisting.push(v);
  }
  rep.ok = rep.byIn.length + rep.byOut.length + rep.preExisting.length === 0;
  return rep;
}

// ------------------------------------------------------------
// 起手抽牌: 固定种子, 允许一次整手洗回重抽
// ------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawFrom(main: DeckCard[], rng: () => number): DeckCard[] {
  const arr = main.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
  return arr.slice(0, HAND_SIZE);
}

interface HandCardInfo { card: DeckCard; role: string; playable: boolean; why: string; }
interface HandEval {
  ok: boolean;
  reasons: string[];
  cards: HandCardInfo[];
}

// 开局条件: 起手至少 1 张资源牌, 且至少 1 张出场资格满足的单位牌
function evalHand(hand: DeckCard[]): HandEval {
  const cards: HandCardInfo[] = hand.map(c => {
    const def = DB_BY_NAME[c.name];
    if (!def) return { card: c, role: '未知', playable: false, why: '未知牌,无法出场' };
    if (def.kind !== 'unit') return { card: c, role: KIND_LABEL[def.kind], playable: true, why: '' };
    if (!def.needs) return { card: c, role: '单位', playable: true, why: '无搭配要求' };
    const met = hand.some(o => o !== c && DB_BY_NAME[o.name] && DB_BY_NAME[o.name].faction === def.needs);
    return {
      card: c, role: '单位', playable: met,
      why: met ? '出场资格✓ 起手有「' + def.needs + '」阵营牌搭配' : '出场资格✗ 需要起手另有「' + def.needs + '」阵营牌',
    };
  });
  const hasResource = cards.some((c, i) => DB_BY_NAME[hand[i].name] && DB_BY_NAME[hand[i].name].kind === 'resource');
  const hasPlayableUnit = cards.some(c => c.role === '单位' && c.playable);
  const reasons: string[] = [];
  if (!hasResource) reasons.push('没有资源牌');
  if (!hasPlayableUnit) reasons.push('没有出场资格满足的单位牌');
  return { ok: hasResource && hasPlayableUnit, reasons, cards };
}

interface DrawResult {
  seed: number;
  initialHand: DeckCard[];
  initialEval: HandEval;
  mulliganed: boolean;   // 模拟策略: 初手不满足开局条件则用掉唯一一次换手
  finalHand: DeckCard[];
  finalEval: HandEval;
  ok: boolean;
}

function drawWithSeed(main: DeckCard[], seed: number): DrawResult {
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

interface SimResult { total: number; passed: number; fails: DrawResult[]; }

function simulate(main: DeckCard[], seedCount: number): SimResult {
  const fails: DrawResult[] = [];
  let passed = 0;
  for (let s = 1; s <= seedCount; s++) {
    const r = drawWithSeed(main, s);
    if (r.ok) passed++; else fails.push(r);
  }
  return { total: seedCount, passed, fails };
}

// ------------------------------------------------------------
// 导入 / 导出(严格按 名字+印次 匹配, 不做同名替换)
// ------------------------------------------------------------

interface DeckFile { format: string; db: string; name: string; main: DeckCard[]; side: DeckCard[]; }

function exportDeck(deck: Deck): string {
  const f: DeckFile = { format: 'gsb-deck', db: DB_VERSION, name: deck.name, main: deck.main, side: deck.side };
  return JSON.stringify(f, null, 2);
}

type ImportStatus = 'ok' | 'no-printing' | 'no-name';
interface ImportEntry { zone: 'main' | 'side'; card: DeckCard; status: ImportStatus; note: string; }
interface ImportPreview {
  error?: string;
  dbMismatch?: string;
  deck?: Deck;
  entries: ImportEntry[];
  added: DeckCard[];    // 相对当前牌组的新增(按 名字+印次 多重集比较)
  removed: DeckCard[];
}

function multisetDiff(next: DeckCard[], cur: DeckCard[]): { added: DeckCard[]; removed: DeckCard[] } {
  const key = (c: DeckCard) => c.name + '|' + c.printing;
  const cnt: { [k: string]: number } = {};
  for (const c of cur) cnt[key(c)] = (cnt[key(c)] || 0) + 1;
  const added: DeckCard[] = [];
  for (const c of next) {
    const k = key(c);
    if (cnt[k] > 0) cnt[k]--; else added.push(c);
  }
  const removed: DeckCard[] = [];
  const cnt2: { [k: string]: number } = {};
  for (const c of next) cnt2[key(c)] = (cnt2[key(c)] || 0) + 1;
  for (const c of cur) {
    const k = key(c);
    if (cnt2[k] > 0) cnt2[k]--; else removed.push(c);
  }
  return { added, removed };
}

function previewImport(text: string, current: Deck): ImportPreview {
  let obj: DeckFile;
  try { obj = JSON.parse(text); } catch (e) {
    return { entries: [], added: [], removed: [], error: 'JSON 解析失败: ' + (e as Error).message };
  }
  if (obj.format !== 'gsb-deck' || !Array.isArray(obj.main) || !Array.isArray(obj.side)) {
    return { entries: [], added: [], removed: [], error: '格式不正确: 需要 {format:"gsb-deck", main:[...], side:[...]}' };
  }
  const norm = (a: DeckCard[]): DeckCard[] => a.map(c => ({ name: String(c.name), printing: String(c.printing) }));
  const deck: Deck = { name: String(obj.name || '未命名'), main: norm(obj.main), side: norm(obj.side) };
  const entries: ImportEntry[] = [];
  for (const zone of ['main', 'side'] as const) {
    for (const c of deck[zone]) {
      const def = DB_BY_NAME[c.name];
      if (!def) {
        entries.push({ zone, card: c, status: 'no-name', note: '当前版本没有这张牌,按原样保留并标记,不会用同名牌替代' });
      } else if (def.printings.indexOf(c.printing) < 0) {
        entries.push({ zone, card: c, status: 'no-printing', note: '印次不存在(现有:' + def.printings.join('/') + '),按原样保留,不会换成其他印次' });
      } else {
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

const PRESETS: Deck[] = [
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
