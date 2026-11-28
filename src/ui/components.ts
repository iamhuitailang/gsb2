import { COLOR_CSS, COLOR_NAME, cardLabel } from '../game/deck';
import { legalCards } from '../game/rules';
import type { Card, Play, ResolveResult } from '../game/types';
import type { GameState } from '../game/engine';

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 一张牌的可视化 */
export function cardNode(card: Card, opts: { back?: boolean; paired?: boolean; lead?: boolean } = {}): HTMLElement {
  const node = el('div', 'play-card');
  if (opts.back) {
    node.classList.add('back');
    return node;
  }
  if (opts.paired) node.classList.add('paired');
  if (opts.lead) node.classList.add('lead');

  const top = el('div', 'color-name', COLOR_NAME[card.color]);
  const beat = el('div', 'beat', String(card.beat));
  const dot = el('div', 'color-dot');
  dot.style.background = COLOR_CSS[card.color];
  node.append(top, beat, dot);
  node.title = cardLabel(card);
  return node;
}

/** 牌背小图标(表示别人手里剩几张) */
function backIcon(): HTMLElement {
  return el('span', 'mini-card', '🂠');
}

export function scoreboard(state: GameState): HTMLElement {
  const wrap = el('div', 'scoreboard');
  state.scores.forEach((score, i) => {
    const chip = el('div', `score-chip${state.leader === i ? ' leader' : ''}`);
    chip.textContent = `${state.playerNames[i]}${state.leader === i ? '(领出)' : ''} `;
    chip.appendChild(el('b', undefined, String(score)));
    wrap.appendChild(chip);
  });
  return wrap;
}

/** 桌面上本圈已经公开的出牌位(按出牌先后) */
export function tableSlots(state: GameState, highlightPair = true): HTMLElement {
  const wrap = el('div', 'table');
  const pairedPlayers = new Set<number>();
  if (highlightPair && state.lastResult?.selectedPair) {
    state.lastResult.selectedPair.players.forEach((p) => pairedPlayers.add(p));
  }
  const order = [state.leader, (state.leader + 1) % 3, (state.leader + 2) % 3];
  order.forEach((player) => {
    const play: Play | undefined = state.currentTrick.find((p) => p.player === player);
    const slot = el('div', play ? 'slot' : 'slot empty-slot');
    const who = el('div', 'who', `${state.playerNames[player]}${player === state.leader ? ' · 领出' : ''}`);
    slot.appendChild(who);
    if (play) {
      const isLead = play.order === 0;
      slot.appendChild(
        cardNode(play.card, { lead: isLead, paired: pairedPlayers.has(player) }),
      );
    } else {
      slot.appendChild(el('span', undefined, '尚未出牌'));
    }
    wrap.appendChild(slot);
  });
  return wrap;
}

/** 别人的手牌只显示牌背数量 */
export function othersHands(state: GameState, me: number): HTMLElement {
  const wrap = el('div', 'others');
  state.hands.forEach((hand, i) => {
    if (i === me) return;
    const line = el('div', undefined, `${state.playerNames[i]} 剩余 ${hand.length} 张:`);
    const backs = el('span', 'back-count');
    hand.forEach(() => backs.appendChild(backIcon()));
    line.appendChild(backs);
    wrap.appendChild(line);
  });
  return wrap;
}

/** 当前玩家的手牌;不可出的牌置灰但仍可见 */
export function myHand(
  state: GameState,
  me: number,
  onPick: (card: Card) => void,
): HTMLElement {
  const wrap = el('div', 'hand-area');
  wrap.appendChild(el('h3', undefined, `我的手牌(${state.playerNames[me]})`));
  const cards = el('div', 'cards');
  const hand = state.hands[me];
  const legal = new Set(legalCards(hand, state.currentTrick).map((c) => c.id));
  hand.forEach((card) => {
    const node = cardNode(card);
    const canPlay = state.phase === 'turn' && state.activePlayer === me && legal.has(card.id);
    if (canPlay) {
      node.classList.add('selectable');
      node.addEventListener('click', () => onPick(card));
    } else {
      node.classList.add('dimmed');
    }
    cards.appendChild(node);
  });
  wrap.appendChild(cards);

  if (state.currentTrick.length > 0) {
    const leadColor = state.currentTrick[0].card.color;
    const mustFollow = hand.some((c) => c.color === leadColor);
    wrap.appendChild(
      el(
        'div',
        'muted',
        mustFollow
          ? `本圈领牌为${COLOR_NAME[leadColor]}色:你手里还有${COLOR_NAME[leadColor]}色牌,必须跟色。`
          : `本圈领牌为${COLOR_NAME[leadColor]}色:你手里没有该颜色,可以任选一张。`,
      ),
    );
  }
  return wrap;
}

/** 结算原因列表 + 结论横幅 */
export function verdictPanel(result: ResolveResult, names: [string, string, string]): HTMLElement {
  const wrap = el('div');
  const verdict = el('div', `verdict ${result.scores && Object.keys(result.scores).length ? 'score' : 'flat'}`);
  const gain = Object.entries(result.scores)
    .map(([p, g]) => `${names[Number(p)]} +${g}`)
    .join('、');
  const tail = `下一圈由 ${names[result.nextLeader]} 先出`;
  verdict.textContent = gain ? `${gain};${tail}` : `本圈无人得分;${tail}`;
  wrap.appendChild(verdict);

  const ul = el('ul', 'reasons');
  result.reasons.forEach((step) => {
    const li = el('li');
    li.appendChild(el('span', 't', step.title));
    li.appendChild(document.createTextNode(step.detail));
    ul.appendChild(li);
  });
  wrap.appendChild(ul);
  return wrap;
}

/** 历史一圈的紧凑卡片(复盘/场景共用) */
export function miniTrick(
  index: number,
  leaderName: string,
  plays: Play[],
  result: ResolveResult,
  names: [string, string, string],
  consistent?: boolean,
): HTMLElement {
  const item = el('div', 'trick-item');
  const head = el('header');
  const title = el('span', undefined, `第 ${index + 1} 圈 · ${leaderName} 领出`);
  head.appendChild(title);
  if (consistent !== undefined) {
    const badge = el('span', `badge ${consistent ? 'ok' : 'bad'}`, consistent ? '重放一致 ✓' : '不一致 ✗');
    head.appendChild(badge);
  }
  item.appendChild(head);

  const row = el('div', 'mini-cards');
  const paired = new Set<number>(result.selectedPair?.players ?? []);
  plays.forEach((p) => {
    const chip = el('span', 'mini-card', `${names[p.player]} ${cardLabel(p.card)}${paired.has(p.player) ? ' ★' : ''}`);
    if (paired.has(p.player)) chip.style.border = '2px solid var(--accent)';
    row.appendChild(chip);
  });
  item.appendChild(row);

  const details = el('details');
  details.appendChild(el('summary', undefined, '查看逐手原因'));
  details.appendChild(verdictPanel(result, names));
  item.appendChild(details);
  return item;
}
