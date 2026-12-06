/*
 * 内置命令、使用范围与默认绑定。
 * 三个范围: global(全局) / editor(编辑区) / list(列表)。
 * 重叠关系: global 与 editor、list 都重叠; editor 与 list 互不重叠。
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = mod;
  else root.DEFAULTS = mod;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SCOPES = [
    { id: 'global', name: '全局', desc: '在所有区域生效, 与编辑区/列表重叠', overlaps: ['editor', 'list'] },
    { id: 'editor', name: '编辑区', desc: '仅编辑区聚焦时生效, 与全局重叠', overlaps: ['global'] },
    { id: 'list', name: '列表', desc: '仅 cue 列表聚焦时生效, 与全局重叠、与编辑区互斥', overlaps: ['global'] },
  ];
  const SCOPE_MAP = Object.fromEntries(SCOPES.map(s => [s.id, s]));

  // home: 命令归属的默认范围; default: 默认绑定(null = 默认不分配)
  const COMMANDS = [
    // ---- 全局 ----
    { id: 'save', home: 'global', name: '保存', desc: '保存当前排练厅配置', default: 'Ctrl+S' },
    { id: 'undo', home: 'global', name: '撤销', desc: '撤销上一次配置改动', default: 'Ctrl+Z' },
    { id: 'redo', home: 'global', name: '重做', desc: '重做已撤销的改动', default: 'Ctrl+Shift+Z' },
    { id: 'search', home: 'global', name: '搜索', desc: '聚焦搜索框', default: 'Ctrl+F' },
    { id: 'settings', home: 'global', name: '打开设置', desc: '打开桌边设置面板', default: 'Ctrl+Comma' },
    { id: 'help', home: 'global', name: '快捷键帮助', desc: '查看当前生效的快捷键清单', default: 'F1' },
    { id: 'play', home: 'global', name: '播放/暂停', desc: '总控台播放状态切换', default: 'Space' },
    { id: 'stop', home: 'global', name: '停止', desc: '停止播放并复位', default: 'Escape' },

    // ---- 编辑区 ----
    { id: 'bold', home: 'editor', name: '加粗', desc: '选中文本加粗', default: 'Ctrl+B' },
    { id: 'italic', home: 'editor', name: '斜体', desc: '选中文本斜体', default: 'Ctrl+I' },
    { id: 'underline', home: 'editor', name: '下划线', desc: '选中文本加下划线', default: 'Ctrl+U' },
    { id: 'comment', home: 'editor', name: '切换注释', desc: '当前行加/去注释标记', default: 'Ctrl+Slash' },
    { id: 'insertTime', home: 'editor', name: '插入时间戳', desc: '插入当前时间', default: 'F8' },
    { id: 'moveLineUp', home: 'editor', name: '上移行', desc: '当前行上移一行', default: 'Alt+ArrowUp' },
    { id: 'moveLineDown', home: 'editor', name: '下移行', desc: '当前行下移一行', default: 'Alt+ArrowDown' },
    { id: 'duplicateLine', home: 'editor', name: '复制行', desc: '复制当前行', default: 'Ctrl+D' },
    { id: 'foldAll', home: 'editor', name: '全部折叠', desc: '两步序列: 先 Ctrl+K 再 Ctrl+0', default: 'Ctrl+K Ctrl+0' },
    { id: 'unfoldAll', home: 'editor', name: '全部展开', desc: '两步序列: 先 Ctrl+K 再 Ctrl+J', default: 'Ctrl+K Ctrl+J' },

    // ---- 列表 ----
    { id: 'newItem', home: 'list', name: '新建条目', desc: '在列表末尾新建 cue', default: 'Ctrl+N' },
    { id: 'deleteItem', home: 'list', name: '删除条目', desc: '删除选中的 cue', default: 'Delete' },
    { id: 'duplicateItem', home: 'list', name: '复制条目', desc: '复制选中的 cue', default: 'Ctrl+D' },
    { id: 'moveItemUp', home: 'list', name: '上移条目', desc: '选中 cue 上移', default: 'Alt+ArrowUp' },
    { id: 'moveItemDown', home: 'list', name: '下移条目', desc: '选中 cue 下移', default: 'Alt+ArrowDown' },
    { id: 'renameItem', home: 'list', name: '重命名', desc: '重命名选中 cue', default: 'F2' },
    { id: 'selectAll', home: 'list', name: '全选', desc: '选中全部 cue', default: 'Ctrl+A' },
    { id: 'jumpTop', home: 'list', name: '跳到开头', desc: '两步序列: G 再 G', default: 'G G' },
    { id: 'jumpBottom', home: 'list', name: '跳到底部', desc: '两步序列: G 再 Shift+G', default: 'G Shift+G' },
  ];
  const COMMAND_MAP = Object.fromEntries(COMMANDS.map(c => [c.id, c]));

  function freshConfig() {
    const scopes = {};
    for (const s of SCOPES) scopes[s.id] = { bindings: {} };
    return { version: 2, app: 'rehearsal-keyboard-configurator', scopes };
  }

  return { SCOPES, SCOPE_MAP, COMMANDS, COMMAND_MAP, freshConfig };
});
