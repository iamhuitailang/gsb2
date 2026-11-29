/* 内置虚拟设备说明书。
 * 数据结构:
 *   section: { id, title, scope, blocks[], footnotes[], children[] }
 *   block:   { id, type: 'para'|'aside', text, scope }
 *   footnote:{ id, text, scope }
 * scope: 'inherit' | 'public' | 'internal'  (root 必须显式)
 * 正文中的引用标记: [[#section-id]] 引用章节标题, [[fn:footnote-id]] 引用脚注。
 */
function buildSampleDoc() {
  return {
    id: 'root',
    title: 'GX-200 工业控制器说明书',
    scope: 'public',
    blocks: [
      { id: 'p-0-1', type: 'para', scope: 'inherit',
        text: '本说明书适用于 GX-200 系列工业控制器, 涵盖安装、操作与维护内容。' },
    ],
    footnotes: [],
    children: [
      {
        id: 'sec-1', title: '产品概述', scope: 'inherit',
        blocks: [
          { id: 'p-1-1', type: 'para', scope: 'inherit',
            text: 'GX-200 是一款模块化工业控制器, 典型功耗见[[fn:fn-1a]], 功耗偏差说明见[[fn:fn-1b]], 基本操作见[[#sec-3]]。' },
          { id: 'p-1-2', type: 'para', scope: 'internal',
            text: '内部: 本机型与 X 项目共用主板, 硬件版本号对外保密, 详见[[fn:fn-1b]]。' },
          { id: 'a-1-1', type: 'aside', scope: 'internal',
            text: '内部旁注: 市场部要求外发版强调低功耗卖点, 不要提功耗实测偏差。' },
        ],
        footnotes: [
          { id: 'fn-1a', scope: 'inherit', text: '功耗数据基于 25°C 环境温度、额定负载测得。' },
          { id: 'fn-1b', scope: 'internal', text: '内部脚注: 功耗实测偏差问题见质量报告 Q-118 (未公开)。' },
        ],
        children: [],
      },
      {
        id: 'sec-2', title: '安装', scope: 'inherit',
        blocks: [
          { id: 'p-2-0', type: 'para', scope: 'inherit',
            text: '安装前请确认供电规格与现场环境符合要求。' },
        ],
        footnotes: [],
        children: [
          {
            id: 'sec-2-1', title: '开箱检查', scope: 'inherit',
            blocks: [
              { id: 'p-2-1-1', type: 'para', scope: 'inherit',
                text: '开箱后请核对装箱清单, 检查外壳有无运输损伤。' },
            ],
            footnotes: [],
            children: [],
          },
          {
            id: 'sec-2-2', title: '电气接线', scope: 'inherit',
            blocks: [
              { id: 'p-2-2-1', type: 'para', scope: 'inherit',
                text: '按端子图接线, 接地要求见[[fn:fn-2a]]; 上电异常时参见[[#sec-5]]。' },
              { id: 'p-2-2-2', type: 'para', scope: 'internal',
                text: '内部: 出厂测试工装的临时接线方式 (仅产线使用, 禁止外发)。' },
            ],
            footnotes: [
              { id: 'fn-2a', scope: 'inherit', text: '保护接地电阻应不大于 4Ω。' },
            ],
            children: [],
          },
        ],
      },
      {
        id: 'sec-3', title: '基本操作', scope: 'inherit',
        blocks: [
          { id: 'p-3-1', type: 'para', scope: 'inherit',
            text: '前面板按键可完成启停与参数设置, 详细菜单结构见下表。' },
          { id: 'p-3-2', type: 'para', scope: 'internal',
            text: '内部: 同时按住 SET+DOWN 五秒可进入工厂调试菜单, 该组合键不得外发。' },
        ],
        footnotes: [],
        children: [],
      },
      {
        id: 'sec-4', title: '维护', scope: 'internal',
        blocks: [
          { id: 'p-4-1', type: 'para', scope: 'inherit',
            text: '内部: 固件回滚步骤与 Bootloader 进入方式 (仅售后内部使用)。' },
        ],
        footnotes: [
          { id: 'fn-4a', scope: 'inherit', text: '内部脚注: 回滚失败时的串口恢复流程见维修手册。' },
        ],
        children: [
          {
            id: 'sec-4-1', title: '校准', scope: 'inherit',
            blocks: [
              { id: 'p-4-1-1', type: 'para', scope: 'inherit',
                text: '内部: 校准系数存储于 EEPROM 0x1F00 起始区域。' },
            ],
            footnotes: [],
            children: [],
          },
        ],
      },
      {
        id: 'sec-5', title: '故障排查', scope: 'inherit',
        blocks: [
          { id: 'p-5-1', type: 'para', scope: 'inherit',
            text: '常见告警代码与处理方式如下; 周期性维护要求参考[[#sec-4]]。' },
          { id: 'p-5-2', type: 'para', scope: 'inherit',
            text: '若告警无法清除, 请联系授权服务商并提供序列号。' },
        ],
        footnotes: [],
        children: [],
      },
    ],
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { buildSampleDoc };
}
