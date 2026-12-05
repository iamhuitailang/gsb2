/*
 * 小剧场词板 —— 自带两段短剧本
 * 行结构: { id, role(角色 id), name(角色名), text(台词) }
 * 角色颜色由 app 按 role 在该剧本中的出现顺序分配。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.THEATER_SCRIPTS = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SCRIPTS = [
    {
      id: 'rain-letter',
      title: '《雨夜来信》',
      subtitle: '两段式对手戏 · 8 句',
      lines: [
        { id: 'p1', role: 'lin',  name: '林晚', text: '雨下了一整夜，信箱里还是没有你的信。' },
        { id: 'p2', role: 'chen', name: '陈默', text: '我在车站等了三个小时，只等到一班晚点的车。' },
        { id: 'p3', role: 'lin',  name: '林晚', text: '你说过，灯亮着的时候，就说明有人在等。' },
        { id: 'p4', role: 'chen', name: '陈默', text: '我把那句话写在车票背面，字被雨水晕开了。' },
        { id: 'p5', role: 'lin',  name: '林晚', text: '那就让雨先停一会儿，我们慢慢把话说完。' },
        { id: 'p6', role: 'chen', name: '陈默', text: '好。这次我不走了，天亮之前都陪着你。' },
        { id: 'p7', role: 'narr', name: '旁白', text: '街角的灯在雨后亮得格外清楚。' },
        { id: 'p8', role: 'lin',  name: '林晚', text: '你看，光终于落到我们身上了。' }
      ]
    },
    {
      id: 'before-curtain',
      title: '《开场之前》',
      subtitle: '后台短场景 · 6 句',
      lines: [
        { id: 'q1', role: 'xia',  name: '小夏', text: '幕布还没拉开，我的手已经在抖了。' },
        { id: 'q2', role: 'zhou', name: '老周', text: '别盯观众席的灯，看我手里这束追光。' },
        { id: 'q3', role: 'xia',  name: '小夏', text: '可我总怕，上台就忘了第一句台词。' },
        { id: 'q4', role: 'zhou', name: '老周', text: '忘了就停半拍，词板会替你接住。' },
        { id: 'q5', role: 'narr', name: '旁白', text: '铃声响起，剧场里的呼吸一起安静下来。' },
        { id: 'q6', role: 'xia',  name: '小夏', text: '（深吸一口气）第一句，我来了。' }
      ]
    }
  ];

  return SCRIPTS;
});
