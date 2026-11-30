// 内置样例：一组覆盖三种状态的展签
//  - 普通项：完全跟随模板
//  - 锁定项：位置与内容锁定，任何批量/参考线操作均不跟随
//  - 手调项：含参考线 override、元素级位移、文字编辑三类例外
import { createDocument, createLabel } from './state.js';

export function createSampleDocument() {
  const doc = createDocument();

  const normalLarge = createLabel(doc, 'tpl-large', 20, 20);
  normalLarge.textOverrides = {
    number: 'No.A-101',
    title: '青釉瓷罐',
    desc: '南宋，龙泉窑，高 18.6 cm。',
  };

  const normalSmall = createLabel(doc, 'tpl-small', 140, 20);
  normalSmall.textOverrides = {
    number: 'No.B-204',
    title: '玉璧',
    desc: '战国时期。',
  };

  // 手调项：参考线被单独拖动 + 元素位移 + 文字编辑
  const manualLarge = createLabel(doc, 'tpl-large', 230, 20);
  manualLarge.textOverrides = {
    number: 'No.A-118',
    title: '三彩马',
    desc: '唐代，陶质施三彩釉，长 32 cm。',
  };
  // 左对齐线在本展签上向右挪 8mm（逐展签参考线例外）
  manualLarge.guideOverrides['g-v-left'] = 20;
  // 说明文字额外向下挪 4mm、向右挪 2mm（元素级例外）
  manualLarge.elementExceptions.desc = { dx: 2, dy: 4 };

  // 锁定项
  const lockedLarge = createLabel(doc, 'tpl-large', 20, 130);
  lockedLarge.textOverrides = {
    number: 'No.A-220',
    title: '鎏金铜炉',
    desc: '明代宣德年间，宫廷御用。',
  };
  lockedLarge.locked = true;

  // 普通小展签（用于批量选择时凑齐多选场景）
  const normalSmall2 = createLabel(doc, 'tpl-small', 140, 130);
  normalSmall2.textOverrides = {
    number: 'No.B-221',
    title: '陶俑',
    desc: '汉代陪葬明器。',
  };

  // 第二张手调小展签：仅文字例外
  const manualSmall = createLabel(doc, 'tpl-small', 230, 130);
  manualSmall.textOverrides = {
    number: 'No.B-260',
    title: '铜镜',
    desc: '海兽葡萄纹，直径 9.8 cm（手调文字）。',
  };
  manualSmall.guideOverrides['g-h-title'] = 24;

  doc.labels.push(normalLarge, normalSmall, manualLarge, lockedLarge, normalSmall2, manualSmall);
  doc.selection = [normalLarge.id, manualLarge.id, lockedLarge.id];
  return doc;
}
