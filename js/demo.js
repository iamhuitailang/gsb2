/*
 * 演示区运行时: 编辑区 / 列表 / 全局总控三个区域,
 * 按当前配置实时响应快捷键。输入法组字期间不触发命令(见 ui.js 中分发器)。
 */
(function (root) {
  'use strict';

  const Demo = {
    activeScope: 'editor',
    dispatcher: null,
    els: {},
    cues: [],
    selected: 0,
    renaming: false,
    playing: false,
    activeLine: 0,
    savedAt: null,
    onToast: null,
  };

  function toast(msg) { if (Demo.onToast) Demo.onToast(msg); }

  function isEditableTarget(target) {
    if (!target) return false;
    if (target.isContentEditable) return true;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  /* ---------------- 数据 ---------------- */
  function seedCues() {
    Demo.cues = [
      { id: 'C-01', name: '开场灯光渐亮' },
      { id: 'C-02', name: '背景音乐起' },
      { id: 'C-03', name: '主持人追光' },
      { id: 'C-04', name: '暗场 3 秒' },
      { id: 'C-05', name: '谢幕大幕' },
    ];
    Demo.selected = 0;
  }

  /* ---------------- 列表 ---------------- */
  function renderCues() {
    const ul = Demo.els.cueList;
    ul.innerHTML = '';
    Demo.cues.forEach((cue, i) => {
      const li = document.createElement('li');
      if (i === Demo.selected) li.className = 'selected';
      const id = document.createElement('span');
      id.className = 'cue-id';
      id.textContent = cue.id;
      const name = document.createElement('span');
      name.className = 'cue-name';
      name.textContent = cue.name;
      li.append(id, name);
      li.addEventListener('click', () => { Demo.selected = i; ul.focus(); renderCues(); });
      li.addEventListener('dblclick', () => startRename(i));
      ul.appendChild(li);
    });
  }

  function startRename(i) {
    Demo.renaming = true;
    Demo.selected = i;
    const ul = Demo.els.cueList;
    renderCues();
    const li = ul.children[i];
    const input = document.createElement('input');
    input.className = 'cue-rename';
    input.value = Demo.cues[i].name;
    li.querySelector('.cue-name').replaceWith(input);
    input.focus();
    input.select();
    const commit = () => {
      const v = input.value.trim();
      if (v) Demo.cues[i].name = v;
      Demo.renaming = false;
      renderCues();
    };
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') { ev.preventDefault(); input.blur(); }
      if (ev.key === 'Escape') { input.value = Demo.cues[i].name; input.blur(); }
      ev.stopPropagation();
    });
  }

  const listCommands = {
    newItem() {
      const n = Demo.cues.length + 1;
      Demo.cues.push({ id: 'C-' + String(n).padStart(2, '0'), name: '新建 cue ' + n });
      Demo.selected = Demo.cues.length - 1;
      renderCues();
      toast('已新建 ' + Demo.cues[Demo.selected].id);
    },
    deleteItem() {
      if (!Demo.cues.length) return;
      const removed = Demo.cues[Demo.selected];
      Demo.cues.splice(Demo.selected, 1);
      Demo.selected = Math.max(0, Demo.selected - 1);
      renderCues();
      toast('已删除 ' + removed.id);
    },
    duplicateItem() {
      if (!Demo.cues.length) return;
      const src = Demo.cues[Demo.selected];
      const copy = { id: 'C-' + String(Demo.cues.length + 1).padStart(2, '0'), name: src.name + ' 副本' };
      Demo.cues.splice(Demo.selected + 1, 0, copy);
      Demo.selected++;
      renderCues();
      toast('已复制 ' + src.id);
    },
    moveItemUp() {
      if (Demo.selected <= 0) return;
      [Demo.cues[Demo.selected - 1], Demo.cues[Demo.selected]] =
        [Demo.cues[Demo.selected], Demo.cues[Demo.selected - 1]];
      Demo.selected--;
      renderCues();
    },
    moveItemDown() {
      if (Demo.selected >= Demo.cues.length - 1) return;
      [Demo.cues[Demo.selected + 1], Demo.cues[Demo.selected]] =
        [Demo.cues[Demo.selected], Demo.cues[Demo.selected + 1]];
      Demo.selected++;
      renderCues();
    },
    renameItem() { if (Demo.cues.length) startRename(Demo.selected); },
    selectAll() {
      Demo.els.cueList.querySelectorAll('li').forEach(li => li.classList.add('selected'));
      toast('已全选 ' + Demo.cues.length + ' 条');
    },
    jumpTop() { Demo.selected = 0; renderCues(); Demo.els.cueList.scrollTop = 0; },
    jumpBottom() { Demo.selected = Demo.cues.length - 1; renderCues(); Demo.els.cueList.scrollTop = Demo.els.cueList.scrollHeight; },
  };

  /* ---------------- 编辑区 ---------------- */
  function currentLineInfo() {
    const sel = window.getSelection();
    if (!sel.rangeCount) return null;
    let node = sel.anchorNode;
    while (node && node !== Demo.els.editor && node.parentElement !== Demo.els.editor) {
      node = node.parentElement;
    }
    if (!node || node === Demo.els.editor) return null;
    const lines = Array.from(Demo.els.editor.children);
    const idx = lines.indexOf(node.nodeType === 1 ? node : node.parentElement);
    return { line: idx >= 0 ? lines[idx] : node.parentElement, index: idx };
  }

  const editorCommands = {
    bold() { document.execCommand('bold'); },
    italic() { document.execCommand('italic'); },
    underline() { document.execCommand('underline'); },
    comment() {
      const info = currentLineInfo();
      if (!info) return;
      info.line.classList.toggle('commented');
    },
    insertTime() {
      const now = new Date();
      const stamp = now.toLocaleTimeString('zh-CN', { hour12: false });
      document.execCommand('insertText', false, stamp + ' ');
    },
    moveLineUp() {
      const info = currentLineInfo();
      if (!info || info.index <= 0) return;
      Demo.els.editor.insertBefore(info.line, info.line.previousElementSibling);
    },
    moveLineDown() {
      const info = currentLineInfo();
      if (!info || info.index >= Demo.els.editor.children.length - 1) return;
      Demo.els.editor.insertBefore(info.line.nextElementSibling, info.line);
    },
    duplicateLine() {
      const info = currentLineInfo();
      if (!info) return;
      const copy = info.line.cloneNode(true);
      info.line.after(copy);
    },
    foldAll() {
      Demo.els.editor.style.maxHeight = '70px';
      toast('已折叠(演示): 编辑区高度收起');
    },
    unfoldAll() {
      Demo.els.editor.style.maxHeight = '300px';
      toast('已展开(演示): 编辑区高度恢复');
    },
  };

  /* ---------------- 全局 / 总控 ---------------- */
  function setPlayState(playing) {
    Demo.playing = playing;
    const el = Demo.els.playState;
    el.textContent = playing ? '播放中' : '已停止';
    el.classList.toggle('playing', playing);
  }

  const globalCommands = {
    save() {
      Demo.savedAt = new Date();
      toast('已保存 · ' + Demo.savedAt.toLocaleTimeString('zh-CN', { hour12: false }));
    },
    undo() { window.AppUI && window.AppUI.undo(); },
    redo() { window.AppUI && window.AppUI.redo(); },
    search() {
      const q = window.prompt('搜索 cue / 备注:');
      if (q) toast('搜索「' + q + '」(演示)');
    },
    settings() { toast('设置面板(演示): 这里会放桌边控制页设置'); },
    help() { window.AppUI && window.AppUI.openHelp(); },
    play() { setPlayState(!Demo.playing); },
    stop() { setPlayState(false); Demo.activeLine = 0; renderStageLines(); },
  };

  function renderStageLines() {
    const wrap = Demo.els.stageLines;
    Array.from(wrap.children).forEach((div, i) => {
      div.classList.toggle('active', Demo.playing && i === Demo.activeLine);
    });
  }

  /* ---------------- 分发 ---------------- */
  function handleCommand(commandId, entry) {
    const cmd = window.DEFAULTS.COMMAND_MAP[commandId];
    if (!cmd) { toast('未知命令未执行: ' + commandId); return; }
    const fn = listCommands[commandId] || editorCommands[commandId] || globalCommands[commandId];
    if (!fn) { toast('命令「' + cmd.name + '」在此区域无演示动作'); return; }

    // 非全局命令只在归属范围对应的区域生效; 全局命令任意区域可触发
    if (cmd.home !== 'global' && cmd.home !== Demo.activeScope) {
      toast('「' + cmd.name + '」属于' + window.DEFAULTS.SCOPE_MAP[cmd.home].name +
        '范围, 当前是' + window.DEFAULTS.SCOPE_MAP[Demo.activeScope].name + '区域, 不响应');
      return;
    }
    fn();
    if (commandId === 'play' || commandId === 'stop') renderStageLines();
  }

  function switchScope(scope) {
    Demo.activeScope = scope;
    if (Demo.dispatcher) Demo.dispatcher.reset();
    document.querySelectorAll('.kb-pane').forEach(p => { p.hidden = p.id !== 'pane-' + scope; });
    document.querySelectorAll('#demoTabs .kb-tab').forEach(t => {
      t.classList.toggle('active', t.dataset.scope === scope);
    });
    if (scope === 'list') Demo.els.cueList.focus();
    if (scope === 'editor') Demo.els.editor.focus();
  }

  Demo.init = function (els, onToast) {
    Demo.els = els;
    Demo.onToast = onToast;
    seedCues();
    renderCues();
    setPlayState(false);

    Demo.dispatcher = new window.KeyDispatcher({
      getActiveScope: () => Demo.activeScope,
      getConfig: () => window.AppUI.getConfig(),
      onCommand: handleCommand,
      onToast,
      isEditable: () => {
        const ae = document.activeElement;
        return isEditableTarget(ae) || Demo.renaming;
      },
    });

    document.addEventListener('keydown', e => {
      // 模态框打开时不响应演示快捷键
      if (document.querySelector('.modal-mask')) return;
      if (Demo.dispatcher.dispatch(e)) {
        e.preventDefault();
        e.__kbHandled = true; // 供 ui.js 的全局撤销/重做监听去重
      }
    });

    document.querySelectorAll('#demoTabs .kb-tab').forEach(tab => {
      tab.addEventListener('click', () => switchScope(tab.dataset.scope));
    });
    els.cueList.addEventListener('focus', () => { if (!Demo.renaming) renderCues(); });

    els.stageControls.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', () => handleCommand(btn.dataset.cmd));
    });

    switchScope('editor');
  };

  Demo.isEditableTarget = isEditableTarget;
  window.Demo = Demo;
})(typeof self !== 'undefined' ? self : this);
