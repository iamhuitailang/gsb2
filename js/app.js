/*
 * 应用入口：事件绑定与启动。
 */
(function (global) {
  'use strict';

  const { store } = global.NameplateStore;
  const UI = global.NameplateUI;
  const D = global.NameplateData;

  function $(id) { return document.getElementById(id); }

  function init() {
    store.init();
    fillStaticSelects();
    bindEvents();
    store.subscribe(() => UI.render());
    UI.render();
  }

  function fillStaticSelects() {
    $('ruleField').innerHTML = UI.fieldOptions(true);
    $('ruleLang').innerHTML = UI.langOptions();
    $('protLang').innerHTML = UI.langOptions();
  }

  function bindEvents() {
    /* 视图切换 */
    $('viewSingle').addEventListener('click', () => store.setView('single'));
    $('viewBatch').addEventListener('click', () => store.setView('batch'));

    /* 顶栏操作 */
    $('undoBtn').addEventListener('click', () => {
      if (store.undo()) UI.toast('已撤销上一步操作');
    });
    $('resetBtn').addEventListener('click', () => {
      if (confirm('重置为内置样例？当前草稿（规则、例外、决定、应用记录）将全部清除。')) {
        store.resetAll();
        UI.editMode = false;
        UI.toast('已恢复内置样例');
      }
    });
    $('exportBtn').addEventListener('click', exportFile);
    $('importBtn').addEventListener('click', () => $('importFile').click());
    $('importFile').addEventListener('change', importFile);

    /* 演示指引 */
    $('guideBtn').addEventListener('click', () => $('guideDialog').showModal());
    $('guideClose').addEventListener('click', () => $('guideDialog').close());
    $('guideDialog').addEventListener('click', (e) => {
      if (e.target === $('guideDialog')) $('guideDialog').close();
    });

    /* 规则表单 */
    $('ruleForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const find = $('ruleFind').value.trim();
      const replace = $('ruleReplace').value;
      if (!find) return;
      store.addRule({
        find,
        replace,
        field: $('ruleField').value,
        lang: $('ruleLang').value,
        wholeWord: $('ruleWholeWord').checked,
        enabled: true
      });
      e.target.reset();
      $('ruleField').value = D.FIELD_ANY;
      UI.toast('规则已加入，替换清单已重算');
    });

    /* 例外表单 */
    $('protectedForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const text = $('protText').value.trim();
      if (!text) return;
      store.addProtected({
        text,
        field: D.FIELD_ANY,
        lang: $('protLang').value,
        note: $('protNote').value.trim()
      });
      e.target.reset();
      UI.toast('例外已加入，匹配处将强制保留原样');
    });

    /* 规则列表：停用 / 编辑 / 删除（事件委托） */
    $('ruleList').addEventListener('click', (e) => {
      const item = e.target.closest('.rule-item');
      if (!item) return;
      const ruleId = item.dataset.rule;
      const act = e.target.dataset.act;
      if (act === 'toggle') {
        const rule = store.state.rules.find((r) => r.id === ruleId);
        store.updateRule(ruleId, { enabled: !rule.enabled });
      } else if (act === 'delete') {
        store.removeRule(ruleId);
        UI.toast('规则已删除；已确认的手工决定仍然保留');
      } else if (act === 'edit') {
        if (item.querySelector('.inline-edit')) return;
        const rule = store.state.rules.find((r) => r.id === ruleId);
        item.insertAdjacentHTML('beforeend', UI.ruleEditorHTML(rule));
      } else if (act === 'save') {
        const editor = item.querySelector('.inline-edit');
        const patch = {};
        editor.querySelectorAll('[data-k]').forEach((el) => {
          const k = el.dataset.k;
          patch[k] = el.type === 'checkbox' ? el.checked : el.value;
        });
        if (!patch.find || !patch.replace) { UI.toast('查找词和替换词不能为空'); return; }
        store.updateRule(ruleId, patch);
        UI.toast('规则已更新，手工决定未丢失');
      } else if (act === 'cancel') {
        const editor = item.querySelector('.inline-edit');
        if (editor) editor.remove();
      }
    });

    /* 例外移除 */
    $('protectedList').addEventListener('click', (e) => {
      const id = e.target.dataset.protDel;
      if (id) store.removeProtected(id);
    });

    /* 名牌区域：tab 切换、勾选、批量投影开关（事件委托）。
       注意 1：单张视图的 #projectedToggle 在面板头部、不在 badgeArea 内，单独绑定；
       注意 2：click 监听先于浏览器翻转 checked，故读取推迟到默认动作之后。 */
    $('badgeArea').addEventListener('click', (e) => {
      const tab = e.target.closest('.badge-tab');
      if (tab) { store.selectBadge(tab.dataset.badge); return; }
      const check = e.target.closest('.batch-check');
      if (check) { store.toggleBatchBadge(check.dataset.badge); return; }
      const projectedBatch = e.target.closest('#projectedToggleBatch');
      if (projectedBatch) {
        setTimeout(() => store.setShowProjected(projectedBatch.checked), 0);
        return;
      }
      const editToggle = e.target.closest('#editModeToggle');
      if (editToggle) {
        setTimeout(() => { UI.editMode = editToggle.checked; UI.render(); }, 0);
        return;
      }
      const applyBtn = e.target.closest('#applySelectedBtn');
      if (applyBtn && !applyBtn.disabled) {
        const n = store.state.selectedBadgeIds.length;
        store.applySelected();
        UI.toast(`已应用 ${n} 张名牌，其余仍为待处理草稿`);
      }
    });

    // 单张视图投影开关位于面板头部，直接绑定（该元素不会被重渲染替换）
    $('projectedToggle').addEventListener('click', (e) => {
      setTimeout(() => store.setShowProjected(e.target.checked), 0);
    });

    /* 原文编辑（contenteditable 失焦保存） */
    $('badgeArea').addEventListener('blur', (e) => {
      const el = e.target.closest('.field-text[contenteditable="true"]');
      if (!el) return;
      const { badge, field, lang } = el.dataset;
      const value = el.textContent;
      const current = store.state.badges.find((b) => b.id === badge)[field][lang];
      if (value !== current) store.updateBadgeText(badge, field, lang, value);
    }, true);

    /* 右栏替换清单：手工决定 */
    $('previewArea').addEventListener('change', (e) => {
      const input = e.target.closest('input[type="radio"]');
      if (!input) return;
      const key = input.dataset.key;
      if (input.dataset.type === 'keep') {
        store.decide(key, { type: 'keep' });
        UI.toast('已标记保留原样，该决定不会被后续规则修改冲掉');
      } else {
        store.decide(key, { type: 'rule', ruleId: input.dataset.rule });
        UI.toast('已选择执行规则 ' + input.dataset.rule);
      }
    });
  }

  function exportFile() {
    const blob = new Blob([store.exportJSON()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    a.href = url;
    a.download = `nameplate-draft-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    UI.toast('草稿已导出（含变更日志，可重新导入核对）');
  }

  function importFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        store.importJSON(String(reader.result));
        UI.toast('导入成功，草稿与变更日志已还原');
      } catch (err) {
        UI.toast(err.message);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  document.addEventListener('DOMContentLoaded', init);
})(typeof window !== 'undefined' ? window : globalThis);
