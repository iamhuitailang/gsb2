import { cardRect, rectsEqual } from "./geometry.js";
import type {
  Card,
  Frame,
  Rect,
  SceneEvent,
  Scenario,
} from "./types.js";

export function cloneCards(cards: Card[]): Card[] {
  return cards.map((c) => ({ ...c, fill: { ...c.fill } }));
}

/** 在一份卡片副本上依次应用事件, 返回新数组(原数组不被修改)。 */
export function applyEvents(cards: Card[], events: SceneEvent[]): Card[] {
  const next = cloneCards(cards);
  for (const ev of events) {
    const idx = next.findIndex((c) => c.id === ev.id);
    if (idx < 0) {
      throw new Error(`事件引用了不存在的卡片 id: ${ev.id}`);
    }
    switch (ev.kind) {
      case "move":
        next[idx] = { ...next[idx], x: ev.x, y: ev.y };
        break;
      case "alpha":
        next[idx] = { ...next[idx], alpha: ev.alpha };
        break;
      case "delete":
        next.splice(idx, 1);
        break;
      case "reorder": {
        const [card] = next.splice(idx, 1);
        const to = Math.max(0, Math.min(ev.toIndex, next.length));
        next.splice(to, 0, card);
        break;
      }
    }
  }
  return next;
}

/**
 * 计算从 oldCards 到 newCards 的脏矩形原始列表(未裁剪)。
 * - 移动: 旧位置 + 新位置(相同则去重)
 * - 删除: 旧位置
 * - 新增: 新位置(本演示没有新增事件, 逻辑一并补上)
 * - 透明度/换序: 卡片当前包围盒
 * 去重由 buildDirtyStats 之外的调用方保证, 这里仅保证同值矩形不重复加入。
 */
export function computeDirtyRects(oldCards: Card[], newCards: Card[]): Rect[] {
  const rects: Rect[] = [];
  const push = (r: Rect) => {
    if (!rects.some((q) => rectsEqual(q, r))) rects.push(r);
  };

  const oldById = new Map(oldCards.map((c) => [c.id, c]));
  const newById = new Map(newCards.map((c) => [c.id, c]));

  for (const [id, oldCard] of oldById) {
    const newCard = newById.get(id);
    if (!newCard) {
      // 删除: 旧位置需要恢复底色与底下的卡片。
      push(cardRect(oldCard));
      continue;
    }
    const oldRect = cardRect(oldCard);
    const newRect = cardRect(newCard);
    if (!rectsEqual(oldRect, newRect)) {
      // 移动: 旧位置(防旧影子)与新位置都要重画。
      push(oldRect);
      push(newRect);
    } else if (oldCard.alpha !== newCard.alpha) {
      push(newRect);
    }
  }

  for (const [id, newCard] of newById) {
    if (!oldById.has(id)) push(cardRect(newCard));
  }

  // 换前后顺序: 位置和透明度都没变, 上面的循环算不出脏矩形。
  // 不能比较数组下标 —— 上一帧的删除/换序会让下标整体平移, 造成误报。
  // 改为比较两帧共有卡片的相对 z 序: 只要某张卡与任一其他卡的上下关系
  // 发生翻转, 它就真正参与了换序, 需要把它的包围盒标脏。
  const common = newCards.filter((c) => oldById.has(c.id));
  const oldRank = new Map(oldCards.map((c, i) => [c.id, i]));
  const newRank = new Map(newCards.map((c, i) => [c.id, i]));
  for (const card of common) {
    const a = newRank.get(card.id)!;
    const oa = oldRank.get(card.id)!;
    const orderChanged = common.some((other) => {
      const b = newRank.get(other.id)!;
      const ob = oldRank.get(other.id)!;
      return Math.sign(a - b) !== Math.sign(oa - ob);
    });
    if (orderChanged) push(cardRect(card));
  }

  return rects;
}

/** 从场景定义展开出每帧的卡片快照, 供两种渲染模式共用。 */
export function expandFrames(scenario: Scenario): Frame[] {
  const frames: Frame[] = [];
  let cards = cloneCards(scenario.initialCards);
  frames.push({
    index: 0,
    title: scenario.frames[0]?.title ?? "初始帧",
    note: scenario.frames[0]?.note ?? "全量与局部都从空画布画出整幅场景。",
    events: [],
    cards,
  });

  for (let i = 1; i < scenario.frames.length; i++) {
    const spec = scenario.frames[i];
    cards = applyEvents(cards, spec.events);
    frames.push({
      index: i,
      title: spec.title,
      note: spec.note,
      events: spec.events,
      cards: cloneCards(cards),
    });
  }
  return frames;
}
