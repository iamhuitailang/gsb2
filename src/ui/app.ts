import {
  beginTurn,
  confirmPlay,
  continueAfterReveal,
  createGame,
  exportRecord,
  resetGame,
  type GameState,
} from '../game/engine';
import { cardLabel } from '../game/deck';
import { BRANCH_SCENARIOS, FOLLOW_FIXTURE, buildDemoRecord } from '../game/fixtures';
import { replayRecord } from '../game/replay';
import { legalCards, resolveTrick } from '../game/rules';
import type { GameRecord } from '../game/types';
import {
  cardNode,
  el,
  miniTrick,
  myHand,
  othersHands,
  scoreboard,
  tableSlots,
  verdictPanel,
} from './components';

type Tab = 'play' | 'scenarios' | 'replay';

let state: GameState = createGame();
let tab: Tab = 'play';

const root = document.getElementById('app')!;

function dispatch(action: () => { state: GameState; accepted: boolean }): void {
  const r = action();
  state = r.state;
  render();
}

/* ---------------- 对局页 ---------------- */

function handoffScreen(): HTMLElement {
  const panel = el('div', 'panel handoff');
  panel.appendChild(el('div', 'muted', '轮流交接 · 请把设备递给下面这位玩家'));
  panel.appendChild(el('div', 'big-name', state.playerNames[state.activePlayer]));
  panel.appendChild(
    el('div', 'hint', '确认周围只有你能看到屏幕后,再点开你的手牌;其他人的牌不会显示。'),
  );
  const btn = el('button', 'btn', '我已就座,查看我的手牌');
  btn.addEventListener('click', () => dispatch(() => beginTurn(state)));
  panel.appendChild(btn);
  panel.appendChild(othersHands(state, state.activePlayer));
  return panel;
}

function turnScreen(): HTMLElement {
  const me = state.activePlayer;
  const panel = el('div', 'panel');
  panel.appendChild(
    el('h2', undefined, `轮到 ${state.playerNames[me]} 出牌(第 ${state.tricks.length + 1} 圈)`),
  );
  panel.appendChild(scoreboard(state));
  panel.appendChild(el('div', 'muted', '桌面上本圈已公开的牌:'));
  panel.appendChild(tableSlots(state, false));
  panel.appendChild(
    myHand(state, me, (card) => {
      dispatch(() => confirmPlay(state, me, card.id));
    }),
  );
  if (state.notice) {
    panel.appendChild(el('div', 'notice', `⚠ ${state.notice}(牌没有被消耗)`));
  }
  return panel;
}

function revealScreen(): HTMLElement {
  const result = state.lastResult!;
  const panel = el('div', 'panel');
  panel.appendChild(el('h2', undefined, `第 ${state.tricks.length} 圈亮牌 · 逐手原因`));
  panel.appendChild(scoreboard(state));
  panel.appendChild(tableSlots(state, true));
  panel.appendChild(verdictPanel(result, state.playerNames));
  const btn = el('button', 'btn', state.hands[0].length === 0 ? '查看最终结果' : '继续,交接给下一位');
  btn.addEventListener('click', () => dispatch(() => continueAfterReveal(state)));
  panel.appendChild(btn);
  return panel;
}

function finishedScreen(): HTMLElement {
  const panel = el('div', 'panel');
  panel.appendChild(el('h2', undefined, '牌尽局终'));
  panel.appendChild(scoreboard(state));
  const max = Math.max(...state.scores);
  const winners = state.playerNames.filter((_, i) => state.scores[i] === max);
  panel.appendChild(
    el(
      'div',
      'verdict score',
      max === 0 ? '本局无人得分' : `${winners.join('、')} 以 ${max} 分居首`,
    ),
  );
  state.tricks.forEach((t) => {
    panel.appendChild(miniTrick(t.trickIndex, state.playerNames[t.leader], t.plays, t.result, state.playerNames));
  });
  const row = el('div', 'row');
  const again = el('button', 'btn', '重新开局(同一份固定小牌)');
  again.addEventListener('click', () => {
    state = resetGame();
    render();
  });
  const goReplay = el('button', 'btn secondary', '到「出牌复盘」页核对本局');
  goReplay.addEventListener('click', () => {
    tab = 'replay';
    render();
  });
  row.append(again, goReplay);
  panel.appendChild(row);
  return panel;
}

function playTab(): HTMLElement {
  const wrap = el('div');
  const panel = el('div', 'panel');
  const head = el('div', 'row');
  head.appendChild(el('h2', undefined, '合拍牌 · 本机轮流对局'));
  const reset = el('button', 'btn secondary', '重新开局');
  reset.style.marginLeft = 'auto';
  reset.addEventListener('click', () => {
    state = resetGame();
    render();
  });
  head.appendChild(reset);
  panel.appendChild(head);
  panel.appendChild(
    el(
      'div',
      'rule-book',
      '规则:有领牌颜色必须跟色;两张拍数相同且颜色不同即配对,两人各 +1、第三人下圈先出;两对取最先出的一对;三对同时成立不加分、原领出者继续;无配时领牌颜色拍数最大者继续(同拍先出优先)。',
    ),
  );
  wrap.appendChild(panel);

  if (state.phase === 'handoff') wrap.appendChild(handoffScreen());
  else if (state.phase === 'turn') wrap.appendChild(turnScreen());
  else if (state.phase === 'reveal') wrap.appendChild(revealScreen());
  else wrap.appendChild(finishedScreen());

  // 已完成的圈始终公开可查
  if (state.tricks.length > 0 && state.phase !== 'finished') {
    const history = el('div', 'panel');
    history.appendChild(el('h2', undefined, '出牌记录'));
    state.tricks.forEach((t) => {
      history.appendChild(
        miniTrick(t.trickIndex, state.playerNames[t.leader], t.plays, t.result, state.playerNames),
      );
    });
    wrap.appendChild(history);
  }
  return wrap;
}

/* ---------------- 分支演示页 ---------------- */

function scenariosTab(): HTMLElement {
  const wrap = el('div');

  // 强制跟色:同一个领出牌,两种手牌下规则引擎给出的合法集合不同
  const follow = el('div', 'panel');
  follow.appendChild(el('h2', undefined, '强制跟色 · 固定小牌判定'));
  follow.appendChild(
    el('div', 'muted', `领出牌:${FOLLOW_FIXTURE.leadPlay.player + 1}号位置的一张红色 2,领牌颜色为红色。`),
  );
  const legalWith = new Set(legalCards(FOLLOW_FIXTURE.handWithLead, [FOLLOW_FIXTURE.leadPlay]).map((c) => c.id));
  const legalWithout = new Set(
    legalCards(FOLLOW_FIXTURE.handWithoutLead, [FOLLOW_FIXTURE.leadPlay]).map((c) => c.id),
  );
  [
    { hand: FOLLOW_FIXTURE.handWithLead, legal: legalWith, text: '手里有红色 → 只能出红色,其余牌不合法' },
    { hand: FOLLOW_FIXTURE.handWithoutLead, legal: legalWithout, text: '手里没有红色 → 任选一张,三张全部合法' },
  ].forEach(({ hand, legal, text }) => {
    const box = el('div', 'trick-item');
    box.appendChild(el('div', 'muted', text));
    const row = el('div', 'cards');
    hand.forEach((card) => {
      const node = cardNode(card);
      node.classList.add(legal.has(card.id) ? 'selectable' : 'dimmed');
      row.appendChild(node);
    });
    box.appendChild(row);
    follow.appendChild(box);
  });
  wrap.appendChild(follow);

  const panel = el('div', 'panel');
  panel.appendChild(el('h2', undefined, '四种结算分支 · 固定小牌逐手验证'));
  panel.appendChild(
    el('div', 'muted', '每个场景都直接调用规则引擎 resolveTrick,展开可看到每一对的比对过程与结论。'),
  );
  const grid = el('div', 'scenario-grid');
  BRANCH_SCENARIOS.forEach((scenario) => {
    const card = el('div', 'trick-item');
    card.appendChild(el('div', 't', scenario.name));
    card.appendChild(el('div', 'muted', scenario.description));
    const row = el('div', 'mini-cards');
    scenario.plays.forEach((p) => {
      row.appendChild(el('span', 'mini-card', `玩家${p.player + 1}号 ${cardLabel(p.card)}`));
    });
    card.appendChild(row);
    const details = el('details');
    details.appendChild(el('summary', undefined, '查看逐手原因'));
    details.appendChild(verdictPanel(resolveTrick(scenario.plays), ['玩家1号', '玩家2号', '玩家3号']));
    card.appendChild(details);
    grid.appendChild(card);
  });
  panel.appendChild(grid);
  wrap.appendChild(panel);
  return wrap;
}

/* ---------------- 复盘页 ---------------- */

function replayTab(): HTMLElement {
  const wrap = el('div');
  const panel = el('div', 'panel');
  panel.appendChild(el('h2', undefined, '从出牌记录重新走一遍'));

  const row = el('div', 'row');
  const useDemo = el('button', 'btn', '载入内置示例局');
  const useLive = el('button', 'btn secondary', '重放刚才自己打的局');
  row.append(useDemo, useLive);
  panel.appendChild(row);

  const out = el('div');
  panel.appendChild(out);

  function show(record: GameRecord, sourceName: string): void {
    const report = replayRecord(record);
    out.innerHTML = '';
    out.appendChild(el('div', 'muted', `数据来源:${sourceName},共 ${report.totalTricks} 圈`));
    const banner = el(
      'div',
      `verdict ${report.allConsistent ? 'score' : 'flat'}`,
      report.allConsistent
        ? `每手分数与领牌人均与原局一致 ✓ 重算总分 [${report.recomputedScores.join(' : ')}]`
        : '存在不一致的圈,请检查 ✗',
    );
    out.appendChild(banner);
    report.tricks.forEach((t) => {
      out.appendChild(
        miniTrick(
          t.trickIndex,
          record.playerNames[t.leader],
          t.plays,
          t.recomputed,
          record.playerNames,
          t.consistent,
        ),
      );
    });
  }

  useDemo.addEventListener('click', () => show(buildDemoRecord(), '内置示例局(固定 12 张牌库)'));
  useLive.addEventListener('click', () => {
    if (state.tricks.length === 0) {
      out.innerHTML = '';
      out.appendChild(el('div', 'notice', '当前还没有打过任何圈,先到对局页打一圈吧。'));
      return;
    }
    show(exportRecord(state), '本机实时对局导出的记录');
  });

  // 首次进入自动展示内置示例局
  show(buildDemoRecord(), '内置示例局(固定 12 张牌库)');
  wrap.appendChild(panel);
  return wrap;
}

/* ---------------- 框架 ---------------- */

function render(): void {
  root.innerHTML = '';
  const header = el('header', 'top');
  header.appendChild(el('h1', undefined, '合拍牌'));
  header.appendChild(el('div', 'sub', '三人轮流跟色 · 拍数相同颜色不同即合拍 · TypeScript 规则引擎'));
  root.appendChild(header);

  const tabs = el('div', 'tabs');
  const defs: Array<[Tab, string]> = [
    ['play', '轮流对局'],
    ['scenarios', '分支验证'],
    ['replay', '出牌复盘'],
  ];
  defs.forEach(([id, name]) => {
    const btn = el('button', `tab${tab === id ? ' active' : ''}`, name);
    btn.addEventListener('click', () => {
      tab = id;
      render();
    });
    tabs.appendChild(btn);
  });
  root.appendChild(tabs);

  if (tab === 'play') root.appendChild(playTab());
  else if (tab === 'scenarios') root.appendChild(scenariosTab());
  else root.appendChild(replayTab());
}

render();
