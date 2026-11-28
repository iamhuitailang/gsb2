// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

/** 按文本找第一个匹配元素 */
function byText<K extends keyof HTMLElementTagNameMap>(tag: K, text: string): HTMLElementTagNameMap[K] {
  const nodes = Array.from(document.querySelectorAll(tag));
  const hit = nodes.find((n) => n.textContent?.includes(text));
  if (!hit) throw new Error(`找不到 ${tag} 文本含「${text}」的元素`);
  return hit as HTMLElementTagNameMap[K];
}

function clickByText(tag: keyof HTMLElementTagNameMap, text: string): void {
  byText(tag, text).click();
}

describe('浏览器界面冒烟(jsdom 真实点击)', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
  });

  it('交接屏 → 出牌 → 非法牌置灰 → 亮牌原因 → 分支页 → 复盘页', async () => {
    await import('./app');

    // 初始:交接屏,只报玩家姓名,不显示手牌
    expect(document.querySelector('.handoff')).not.toBeNull();
    expect(byText('div', '玩家1号')).toBeTruthy();
    expect(document.querySelectorAll('.play-card:not(.back)')).toHaveLength(0);

    // 就座后看到自己的 4 张手牌
    clickByText('button', '我已就座');
    const handCards = document.querySelectorAll('.hand-area .play-card');
    expect(handCards).toHaveLength(4);
    // 领出者所有牌都可点
    expect(document.querySelectorAll('.hand-area .play-card.selectable')).toHaveLength(4);

    // 出第一张(红1),进入 2 号交接屏
    (handCards[0] as HTMLElement).click();
    expect(document.querySelector('.handoff')).not.toBeNull();
    expect(byText('div', '玩家2号')).toBeTruthy();

    clickByText('button', '我已就座');
    // 领牌红色且 2 号手里有红2:绿色牌必须置灰不可点,红色牌可点
    const dimmed = document.querySelectorAll('.hand-area .play-card.dimmed');
    expect(dimmed.length).toBeGreaterThan(0);
    dimmed.forEach((node) => expect(node.classList.contains('selectable')).toBe(false));
    expect(document.querySelector('.hand-area .muted')?.textContent).toContain('必须跟色');

    // 出可出的红2(可点牌中第一张)
    const legal = document.querySelector('.hand-area .play-card.selectable') as HTMLElement;
    legal.click();
    expect(byText('div', '玩家3号')).toBeTruthy();

    clickByText('button', '我已就座');
    // 3 号手里也有红色(红3),同样必须跟色
    const lastLegal = document.querySelector('.hand-area .play-card.selectable') as HTMLElement;
    lastLegal.click();

    // 三红同色无配:亮牌屏展示逐手原因与领牌交接
    expect(document.querySelectorAll('.reasons li').length).toBeGreaterThanOrEqual(4);
    expect(document.querySelector('.verdict')?.textContent).toContain('玩家3号');
    clickByText('button', '继续,交接给下一位');

    // 第二圈交接,领出者应为 3 号
    expect(document.querySelector('.handoff')).not.toBeNull();
    expect(byText('div', '玩家3号')).toBeTruthy();

    // 分支验证页:跟色演示 + 五个结算场景全部渲染
    clickByText('button', '分支验证');
    expect(byText('h2', '强制跟色')).toBeTruthy();
    // 有红色的手牌里只有红色可点(其余置灰),无红色的手牌三张全可点
    expect(document.querySelectorAll('.scenario-grid .trick-item')).toHaveLength(5);
    expect(byText('div', '两对择先')).toBeTruthy();
    expect(byText('div', '三对同时成立')).toBeTruthy();

    // 复盘页:内置示例局 4 圈,逐圈重放一致
    clickByText('button', '出牌复盘');
    const badges = document.querySelectorAll('.badge.ok');
    expect(badges).toHaveLength(4);
    expect(document.querySelector('.verdict')?.textContent).toContain('一致');
  });
});
