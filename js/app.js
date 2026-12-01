/*
 * app.js — 渲染与交互层
 * 依赖 data.js / core.js（UMD 全局 AP_DATA / AP_CORE）。
 */
(function () {
  'use strict';

  const D = window.AP_DATA;
  const C = window.AP_CORE;

  let state = C.loadState() || D.buildInitialState();
  let evalCache = C.evaluate(state);
  let saveTimer = null;

  /* ---------------- 小工具 ---------------- */

  function esc(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function langLabel(id) {
    const l = D.LANGS.find(function (x) {
      return x.id === id;
    });
    return l ? l.label : id;
  }

  function allergenName(id) {
    const a = D.ALLERGENS.find(function (x) {
      return x.id === id;
    });
    return a ? a.name : id;
  }

  function allergenIcon(id) {
    const a = D.ALLERGENS.find(function (x) {
      return x.id === id;
    });
    return a ? a.icon : '•';
  }

  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    const pad = function (n) {
      return String(n).padStart(2, '0');
    };
    return (
      d.getFullYear() +
      '-' +
      pad(d.getMonth() + 1) +
      '-' +
      pad(d.getDate()) +
      ' ' +
      pad(d.getHours()) +
      ':' +
      pad(d.getMinutes())
    );
  }

  function persist(flash) {
    C.saveState(state);
    const el = document.getElementById('save-indicator');
    if (flash) {
      el.textContent = '已保存 ' + new Date().toLocaleTimeString();
      el.classList.remove('dirty');
      clearTimeout(saveTimer);
      saveTimer = setTimeout(function () {
        el.textContent = '';
      }, 2500);
    }
  }

  function refresh() {
    evalCache = C.evaluate(state);
    render();
    persist(true);
  }

  function renderDiff(segments) {
    return segments
      .map(function (s) {
        return '<span class="seg-' + s.type + '">' + esc(s.text) + '</span>';
      })
      .join('');
  }

  /* ---------------- 全局横幅 ---------------- */

  function renderBanner() {
    const chips = [];
    let totalMissing = 0;
    let totalPending = 0;
    let totalDup = 0;
    let intentionalDup = 0;
    let cannotFit = 0;

    D.SIZES.forEach(function (size) {
      const r = evalCache[size.id];
      totalMissing += r.missing.length;
      totalPending += r.pending.length;
      totalDup += r.dupGroups.length;
      intentionalDup += r.dupGroups.filter(function (g) {
        return g.intentional;
      }).length;
      if (r.cannotFitRequired) cannotFit += 1;
    });

    if (totalMissing) {
      chips.push(
        '<span class="banner-chip danger">缺失提示 ×' +
          totalMissing +
          '（按尺寸/语言汇总）</span>'
      );
    }
    if (cannotFit) {
      chips.push(
        '<span class="banner-chip danger">' + cannotFit + ' 个尺寸版面装不齐必备警示</span>'
      );
    }
    if (totalDup - intentionalDup) {
      chips.push(
        '<span class="banner-chip warn">待处理重复 ×' +
          (totalDup - intentionalDup) +
          '</span>'
      );
    }
    if (intentionalDup) {
      chips.push(
        '<span class="banner-chip violet">有意重复 ×' + intentionalDup + '</span>'
      );
    }
    if (totalPending) {
      chips.push(
        '<span class="banner-chip warn">待确认短句 ×' + totalPending + '（主标已改版）</span>'
      );
    }
    if (!chips.length) {
      chips.push('<span class="banner-chip ok">全部尺寸核对通过：无缺失、无未处理重复、无待确认</span>');
    }
    document.getElementById('global-banner').innerHTML = chips.join('');
  }

  /* ---------------- 标签面板 ---------------- */

  function statusBadges(sizeId) {
    const r = evalCache[sizeId];
    const out = [];
    if (r.missing.length) {
      r.missing.forEach(function (m) {
        out.push(
          '<span class="status-badge danger">缺 ' +
            esc(allergenName(m.allergenId)) +
            ' · ' +
            m.langs.map(esc).join('/') +
            '</span>'
        );
      });
    }
    if (r.cannotFitRequired) {
      out.push(
        '<span class="status-badge danger">空间不足：装齐需 ' +
          r.fitAllCost +
          ' ＞ 容量 ' +
          r.capacity +
          '</span>'
      );
    }
    r.dupGroups.forEach(function (g) {
      out.push(
        g.intentional
          ? '<span class="status-badge violet">有意重复 · ' +
              esc(allergenName(g.allergenId)) +
              '（' +
              g.langs.map(esc).join('/') +
              '）</span>'
          : '<span class="status-badge warn">重复待处理 · ' +
              esc(allergenName(g.allergenId)) +
              '（' +
              g.langs.map(esc).join('/') +
              '）</span>'
      );
    });
    if (r.pending.length) {
      r.pending
        .reduce(function (acc, p) {
          const key = p.allergenId;
          const row = acc.find(function (x) {
            return x.name === key;
          });
          if (!row) acc.push({ name: key, langs: [p.lang] });
          else row.langs.push(p.lang);
          return acc;
        }, [])
        .forEach(function (g) {
          out.push(
            '<span class="status-badge warn">待确认 · ' +
              esc(allergenName(g.name)) +
              '（' +
              g.langs.map(esc).join('/') +
              '）</span>'
          );
        });
    }
    if (r.frozen) {
      out.push('<span class="status-badge violet">已冻结待送印</span>');
    }
    if (!out.length) {
      out.push('<span class="status-badge ok">状态干净</span>');
    }
    return out.join('');
  }

  function capBar(r) {
    const ratio = Math.min(1, r.used / r.capacity);
    const cls = r.overflow > 0 || r.cannotFitRequired ? 'danger' : ratio > 0.85 ? 'warn' : '';
    return (
      '<div class="cap-bar"><div class="cap-fill ' +
      cls +
      '" style="width:' +
      Math.round(ratio * 100) +
      '%"></div></div>'
    );
  }

  function renderMainEntry(sizeId, entry) {
    const aid = entry.allergenId;
    const r = evalCache[sizeId];
    const dup = r.dupGroups.find(function (g) {
      return g.allergenId === aid;
    });
    const isBody = entry.location === 'body';

    const variantButtons = isBody
      ? '<div class="entry-actions">' +
        ['v1', 'v2']
          .map(function (v) {
            const current = entry.variantId === v;
            return (
              '<button type="button" class="btn btn-small ' +
              (current ? 'btn-primary' : '') +
              '" data-action="switch-variant" data-size="' +
              sizeId +
              '" data-allergen="' +
              aid +
              '" data-variant="' +
              v +
              '"' +
              (current ? ' disabled' : '') +
              '>' +
              v.toUpperCase() +
              (current ? '（当前 rev' + entry.rev + '）' : '（切到该版）') +
              '</button>'
            );
          })
          .join('') +
        '</div>'
      : '';

    const texts = D.LANGS.map(function (l) {
      return (
        '<p class="entry-text"><span class="lang-tag">' +
        esc(l.id) +
        '</span>' +
        esc(C.entryLangText(entry, l.id)) +
        '</p>'
      );
    }).join('');

    let dupBlock = '';
    if (isBody && dup) {
      dupBlock = dup.intentional
        ? '<div class="dup-note intentional">已标记为<b>有意重复</b>：正文与图标说明各出现一次（' +
          dup.langs.map(esc).join('/') +
          '）。' +
          '<button type="button" class="btn btn-small" data-action="toggle-exception" data-size="' +
          sizeId +
          '" data-allergen="' +
          aid +
          '" data-on="0">取消例外</button></div>'
        : '<div class="dup-note unintentional">检测到<b>重复</b>：同一警示同时写在正文与图标说明（' +
          dup.langs.map(esc).join('/') +
          '）。' +
          '<button type="button" class="btn btn-small" data-action="toggle-exception" data-size="' +
          sizeId +
          '" data-allergen="' +
          aid +
          '" data-on="1">标为有意重复</button></div>';
    }

    return (
      '<div class="paper-entry" data-entry="' +
      entry.entryId +
      '">' +
      '<div class="entry-head"><span class="entry-icon">' +
      esc(allergenIcon(aid)) +
      '</span>' +
      esc(allergenName(aid)) +
      '<span class="entry-loc">' +
      (isBody ? '正文' : '图标说明') +
      '</span></div>' +
      texts +
      variantButtons +
      dupBlock +
      '</div>'
    );
  }

  function renderShortEntry(sizeId, entry) {
    const aid = entry.allergenId;
    const pendingMap = {};
    evalCache[sizeId].pending.forEach(function (p) {
      if (p.allergenId === aid) pendingMap[p.lang] = true;
    });

    const rows = D.LANGS.map(function (l) {
      const s = entry.shorts && entry.shorts[l.id];
      if (!s) {
        return (
          '<div class="lang-row"><div class="lang-row-head"><span class="lang-name">' +
          esc(l.id) +
          '</span><span class="status-badge danger">缺该语言文字</span>' +
          '<button type="button" class="btn btn-small" data-action="open-copy" data-size="' +
          sizeId +
          '" data-allergen="' +
          aid +
          '">从主标复制</button>' +
          '<button type="button" class="btn btn-small" data-action="set-manual" data-size="' +
          sizeId +
          '" data-allergen="' +
          aid +
          '" data-lang="' +
          l.id +
          '">用预置手工短句</button></div></div>'
        );
      }
      const main = state.sizes.standard.entries.find(function (e) {
        return e.allergenId === aid && e.location === 'body';
      });
      const mainText = D.BODY_VARIANTS[aid][main.variantId][l.id];
      const pending = !!pendingMap[l.id];
      const diffHtml = pending
        ? '<p class="diff-line">主标当前：' +
          renderDiff(C.diffTexts(s.text, mainText)) +
          '</p>'
        : '';

      const sourceTag =
        s.sourceType === 'manual'
          ? '<span class="source-tag manual">手工短句（预置池）</span>'
          : pending
          ? '<span class="source-tag copy">抄录自 ' +
            esc(s.sourceVariant) +
            ' rev' +
            s.sourceRev +
            '，落后于主标 rev' +
            main.rev +
            '</span>'
          : '<span class="source-tag copy">抄录自主标 ' +
            esc(s.sourceVariant) +
            ' rev' +
            s.sourceRev +
            '</span>';

      const actions = pending
        ? '<button type="button" class="btn btn-small btn-primary" data-action="confirm-short" data-size="' +
          sizeId +
          '" data-allergen="' +
          aid +
          '" data-lang="' +
          l.id +
          '">按主标当前文字确认</button>'
        : '';

      return (
        '<div class="lang-row">' +
        '<div class="lang-row-head"><span class="lang-name">' +
        esc(l.id) +
        '</span>' +
        (pending
          ? '<span class="status-badge warn">待确认（主标 rev' + main.rev + '）</span>'
          : '<span class="status-badge ok">已确认</span>') +
        sourceTag +
        '<button type="button" class="btn btn-small" data-action="open-copy" data-size="' +
        sizeId +
        '" data-allergen="' +
        aid +
        '">重新从主标复制</button>' +
        '<button type="button" class="btn btn-small" data-action="set-manual" data-size="' +
        sizeId +
        '" data-allergen="' +
        aid +
        '" data-lang="' +
        l.id +
        '">换预置手工短句</button>' +
        (actions) +
        '<button type="button" class="btn btn-small btn-danger" data-action="remove-lang" data-size="' +
        sizeId +
        '" data-allergen="' +
        aid +
        '" data-lang="' +
        l.id +
        '">撤下该语言</button>' +
        '</div>' +
        '<p class="entry-text' +
        (pending ? ' muted' : '') +
        '"><span class="lang-tag">' +
        esc(l.id) +
        '</span>' +
        esc(s.text) +
        '</p>' +
        diffHtml +
        '</div>'
      );
    }).join('');

    return (
      '<div class="paper-entry" data-entry="' +
      entry.entryId +
      '"><div class="entry-head"><span class="entry-icon">' +
      esc(allergenIcon(aid)) +
      '</span>' +
      esc(allergenName(aid)) +
      '<span class="entry-loc">小号短句</span></div>' +
      rows +
      '</div>'
    );
  }

  function renderMissingRows(sizeId) {
    const r = evalCache[sizeId];
    return r.missing
      .map(function (m) {
        return (
          '<div class="missing-row"><div class="missing-title">⚠ 缺少 ' +
          esc(allergenName(m.allergenId)) +
          '（' +
          m.langs.map(esc).join('/') +
          '）</div>' +
          '<div class="missing-detail">该尺寸规范要求此警示；当前条目里没有对应文字。</div>' +
          '<button type="button" class="btn btn-small btn-primary" data-action="open-copy" data-size="' +
          sizeId +
          '" data-allergen="' +
          m.allergenId +
          '">从主标复制该提示</button> ' +
          '<button type="button" class="btn btn-small" data-action="set-manual" data-size="' +
          sizeId +
          '" data-allergen="' +
          m.allergenId +
          '" data-lang="zh">先放预置中文短句</button></div>'
        );
      })
      .join('');
  }

  function renderFrozenBlock(sizeId) {
    const box = state.sizes[sizeId];
    if (!box.frozen) return '';
    const diff = C.diffAgainstFrozen(state, sizeId);
    let body;
    if (!diff.changed.length && !diff.added.length && !diff.removed.length) {
      body = '<p class="diff-empty">冻结后暂无文字变化，当前预览与送印版一致。</p>';
    } else {
      const parts = [];
      diff.changed.forEach(function (ch) {
        parts.push(
          '<p class="diff-line">' +
            esc(allergenName(ch.allergenId)) +
            ' · ' +
            esc(ch.lang) +
            '（' +
            (ch.location === 'short' ? '短句' : ch.location === 'icon' ? '图标' : '正文') +
            '）：' +
            renderDiff(ch.segments) +
            '</p>'
        );
      });
      diff.added.forEach(function (a) {
        parts.push(
          '<p class="diff-line"><span class="seg-add">新增条目：' +
            esc(allergenName(a.allergenId)) +
            '</span></p>'
        );
      });
      diff.removed.forEach(function (x) {
        parts.push(
          '<p class="diff-line"><span class="seg-del">移除条目：' +
            esc(allergenName(x.allergenId)) +
            '</span></p>'
        );
      });
      body = parts.join('');
    }
    return (
      '<div class="frozen-banner">🔒 已固定预览（任务 ' +
      esc(box.frozen.jobId) +
      '，' +
      esc(fmtTime(box.frozen.frozenAt)) +
      (box.frozen.note ? '，备注：' + esc(box.frozen.note) : '') +
      '）。继续编辑主标不会改动冻结版。</div>' +
      '<div class="frozen-diff"><h4>与冻结版的差异</h4>' +
      body +
      '</div>'
    );
  }

  function renderPanel(size) {
    const sizeId = size.id;
    const box = state.sizes[sizeId];
    const r = evalCache[sizeId];
    const isMain = size.role === 'main';

    const entries = box.entries
      .map(function (e) {
        return isMain ? renderMainEntry(sizeId, e) : renderShortEntry(sizeId, e);
      })
      .join('');

    const capText =
      '占用 ' +
      r.used +
      ' / 容量 ' +
      r.capacity +
      (r.overflow > 0
        ? '（超 ' + r.overflow + '）'
        : '（余 ' + (r.capacity - r.used) + '）');

    const foot = isMain
      ? '<button type="button" class="btn" data-action="print" data-size="' +
        sizeId +
        '">标记准备送印（固定预览）</button>'
      : '<button type="button" class="btn" data-action="print" data-size="' +
        sizeId +
        '">标记准备送印（固定预览）</button>' +
        (box.frozen
          ? ' <button type="button" class="btn btn-danger" data-action="unfreeze" data-size="' +
            sizeId +
            '">解除冻结继续改</button>'
          : '');

    return (
      '<section class="label-panel' +
      (box.frozen ? ' frozen' : '') +
      '" id="panel-' +
      sizeId +
      '">' +
      '<div class="panel-head">' +
      '<div class="panel-title">' +
      esc(size.name) +
      '<span class="role-tag">' +
      (isMain ? '主标' : '小号标') +
      '</span></div>' +
      '<div class="panel-meta"><span>版面宽 ' +
      size.paperWidth +
      '</span><span>必备 ' +
      size.required.length +
      ' 条</span><span>' +
      esc(size.note) +
      '</span></div>' +
      '<div class="panel-meta">' +
      esc(capText) +
      '</div>' +
      capBar(r) +
      '</div>' +
      '<div class="panel-status">' +
      statusBadges(sizeId) +
      '</div>' +
      renderFrozenBlock(sizeId) +
      '<div class="paper"><div class="paper-label">纸面预览（实际印刷字号随尺寸缩放）</div>' +
      renderMissingRows(sizeId) +
      entries +
      '</div>' +
      '<div class="panel-foot">' +
      foot +
      '</div></section>'
    );
  }

  /* ---------------- 送印记录 ---------------- */

  function renderJobs() {
    if (!state.printJobs.length) {
      document.getElementById('jobs').innerHTML =
        '<p class="hint">还没有送印任务。在任一标签面板点击“标记准备送印”，会固定当前预览并生成可重读核对的清单。</p>';
      return;
    }
    const html = state.printJobs
      .map(function (job) {
        const v = job.verification;
        const verdict = v
          ? '<span class="verdict ' +
            (v.pass ? 'pass' : 'fail') +
            '">' +
            (v.pass ? '核对通过' : '核对未过') +
            ' · ' +
            esc(fmtTime(v.checkedAt)) +
            '</span>'
          : '<span class="verdict unchecked">尚未重读核对</span>';

        const rows = job.manifest.items
          .map(function (it) {
            return (
              '<tr><td>' +
              esc(it.entryId) +
              '</td><td>' +
              esc(allergenName(it.allergenId)) +
              '</td><td>' +
              esc(it.location) +
              '</td><td>' +
              esc(it.lang) +
              '</td><td>' +
              esc(it.text) +
              '</td></tr>'
            );
          })
          .join('');

        const checkHtml = v
          ? ''
          : '<button type="button" class="btn btn-small btn-primary" data-action="verify" data-job="' +
            esc(job.jobId) +
            '">重读输出并核对</button>';

        return (
          '<div class="job-card"><div class="job-head"><span class="job-id">' +
          esc(job.jobId) +
          '</span><span class="job-size">' +
          esc(job.sizeName) +
          ' · 宽 ' +
          job.paperWidth +
          '</span><span class="hint">' +
          esc(fmtTime(job.createdAt)) +
          (job.note ? ' · ' + esc(job.note) : '') +
          '</span>' +
          verdict +
          checkHtml +
          '</div>' +
          (job.verification
            ? renderCheckList(job)
            : '') +
          '<div class="job-detail"><details><summary>查看送印清单（' +
          job.manifest.itemCount +
          ' 条文字，尺寸 ' +
          esc(job.manifest.sizeId) +
          '）</summary>' +
          '<table class="manifest-table"><thead><tr><th>条目</th><th>警示</th><th>位置</th><th>语言</th><th>印刷文字（预置池）</th>' +
          '</tr></thead><tbody>' +
          rows +
          '</tbody></table></details></div></div>'
        );
      })
      .join('');
    document.getElementById('jobs').innerHTML = html;
  }

  function renderCheckList(job) {
    if (!job.verification || !job.verification.checks) return '';
    const items = job.verification.checks
      .map(function (c) {
        return (
          '<li class="' +
          (c.pass ? 'pass' : 'fail') +
          '"><span class="check-mark">' +
          (c.pass ? '✓' : '✕') +
          '</span><b>' +
          esc(c.label) +
          '</b><span>— ' +
          esc(c.detail) +
          '</span></li>'
        );
      })
      .join('');
    return '<ul class="check-list">' + items + '</ul>';
  }

  /* ---------------- 总渲染 ---------------- */

  function render() {
    renderBanner();
    document.getElementById('board').innerHTML = D.SIZES.map(renderPanel).join('');
    renderJobs();
  }

  /* ---------------- 弹窗 ---------------- */

  const mask = document.getElementById('modal-mask');

  function openModal(title, bodyHtml, footHtml) {
    document.getElementById('modal-title').textContent = title;
    document.getElementById('modal-body').innerHTML = bodyHtml;
    document.getElementById('modal-foot').innerHTML = footHtml;
    mask.hidden = false;
  }

  function closeModal() {
    mask.hidden = true;
  }

  function openCopyModal(sizeId, allergenId) {
    const preview = C.buildCopyPreview(state, sizeId, allergenId);
    if (!preview.ok) {
      openModal('无法复制', '<p class="print-warn">' + esc(preview.error) + '</p>', closeButton());
      return;
    }
    const size = D.SIZES.find(function (s) {
      return s.id === sizeId;
    });
    const main = state.sizes.standard.entries.find(function (e) {
      return e.allergenId === allergenId && e.location === 'body';
    });

    const rows = preview.rows
      .map(function (row, idx) {
        const changeText =
          row.changeKind === 'new'
            ? '<span class="status-badge danger">新增语言</span>'
            : row.changeKind === 'same'
            ? '<span class="status-badge ok">与主标一致</span>'
            : '<span class="status-badge warn">文字会变化</span>';
        const manual = row.currentSourceType === 'manual';
        const diffLine =
          row.changeKind === 'change'
            ? '<p class="diff-line">变化预览：' +
              renderDiff(C.diffTexts(row.currentText, row.sourceText)) +
              '</p>'
            : '';
        const options = [];
        if (row.changeKind !== 'same') {
          options.push(
            '<label class="' +
              (row.action === 'replace' ? 'checked' : '') +
              '"><input type="radio" name="cp-' +
              idx +
              '" value="replace" ' +
              (row.action === 'replace' ? 'checked' : '') +
              '> 用主标文字' +
              (manual ? '覆盖手工句' : '替换') +
              '</label>'
          );
        }
        if (row.currentText) {
          options.push(
            '<label class="' +
              (row.action === 'keep' ? 'checked' : '') +
              '"><input type="radio" name="cp-' +
              idx +
              '" value="keep" ' +
              (row.action === 'keep' ? 'checked' : '') +
              '> 保留现有文字' +
              (manual ? '（手工短句，需你确认去留）' : '') +
              '</label>'
          );
        }
        if (!row.currentText) {
          options.push(
            '<label class="' +
              (row.action === 'skip' ? 'checked' : '') +
              '"><input type="radio" name="cp-' +
              idx +
              '" value="skip" ' +
              (row.action === 'skip' ? 'checked' : '') +
              '> 本次不放该语言</label>'
          );
        }
        return (
          '<div class="copy-preview-row"><div class="cp-head"><b>' +
          esc(langLabel(row.lang)) +
          '</b> ' +
          changeText +
          (manual ? '<span class="source-tag manual">现有为手工短句</span>' : '') +
          '</div>' +
          '<p class="cp-text"><span class="cp-label">主标当前：</span>' +
          esc(row.sourceText) +
          '（' +
          esc(row.sourceVariant) +
          ' rev' +
          row.sourceRev +
          '）</p>' +
          (row.currentText
            ? '<p class="cp-text"><span class="cp-label">小号标现有：</span>' +
              esc(row.currentText) +
              '</p>'
            : '<p class="cp-text"><span class="cp-label">小号标现有：</span>（空）</p>') +
          diffLine +
          '<div class="cp-actions">' +
          options.join('') +
          '</div></div>'
        );
      })
      .join('');

    const body =
      '<p class="hint">从常规标签（主标，' +
      esc(main.variantId) +
      ' rev' +
      main.rev +
      '）复制 <b>' +
      esc(allergenName(allergenId)) +
      '</b> 到「' +
      esc(size.name) +
      '」。确认前逐语言展示文字变化；手工短句默认保留，是否覆盖由你决定。</p>' +
      rows;

    const foot =
      '<button type="button" class="btn" data-action="close-modal">取消</button>' +
      '<button type="button" class="btn btn-primary" id="copy-confirm">确认复制</button>';

    openModal('复制确认：' + allergenName(allergenId), body, foot);

    document.querySelectorAll('.cp-actions input[type=radio]').forEach(function (input) {
      input.addEventListener('change', function () {
        const idx = Number(input.name.replace('cp-', ''));
        preview.rows[idx].action = input.value;
        input.closest('.cp-actions').querySelectorAll('label').forEach(function (lab) {
          lab.classList.toggle('checked', lab.querySelector('input').checked);
        });
      });
    });
    document.getElementById('copy-confirm').onclick = function () {
      C.applyCopy(state, preview);
      closeModal();
      refresh();
    };
  }

  function openPrintModal(sizeId) {
    const size = D.SIZES.find(function (s) {
      return s.id === sizeId;
    });
    const r = evalCache[sizeId];
    const warnings = [];
    if (r.missing.length) {
      warnings.push(
        '仍缺 ' +
          r.missing
            .map(function (m) {
              return allergenName(m.allergenId) + '（' + m.langs.join('/') + '）';
            })
            .join('、')
      );
    }
    if (r.dupGroups.some(function (g) {
      return !g.intentional;
    })) {
      warnings.push('存在未标记为例外的重复警示');
    }
    if (r.pending.length) warnings.push('有 ' + r.pending.length + ' 条短句待确认');
    if (r.cannotFitRequired) warnings.push('版面装不齐必备警示（需 ' + r.fitAllCost + '）');

    const warnHtml = warnings.length
      ? '<div class="print-warn"><b>送印前仍有问题：</b><ul style="margin:6px 0 0 18px;padding:0">' +
        warnings
          .map(function (w) {
            return '<li>' + esc(w) + '</li>';
          })
          .join('') +
        '</ul>仍可强制固定预览，但核对会判定不通过。</div>'
      : '<p class="hint">当前状态干净，固定后将生成送印清单并可随时重读核对。</p>';

    const body =
      warnHtml +
      '<p class="hint">尺寸：<b>' +
      esc(size.name) +
      '</b>（版面宽 ' +
      size.paperWidth +
      '），固定后继续编辑主标不会改动此预览。</p>' +
      '<label class="hint">备注（可选）：<input type="text" id="print-note" class="btn" style="width:320px" placeholder="如：首版 / 修订后重新送印" /></label>';

    const foot =
      '<button type="button" class="btn" data-action="close-modal">取消</button>' +
      '<button type="button" class="btn btn-primary" id="print-confirm">固定预览并生成送印任务</button>';

    openModal('送印确认：' + size.name, body, foot);
    document.getElementById('print-confirm').onclick = function () {
      const note = document.getElementById('print-note').value.trim();
      const res = C.freezeForPrint(state, sizeId, note);
      closeModal();
      if (res.ok) refresh();
    };
  }

  function openGuideModal() {
    const steps = [
      ['同屏核对三种尺寸', '常规/小号/迷你三个面板同屏展示，顶部横幅与每个面板的彩色徽标标出<b>缺失、重复、待确认、空间不足</b>。初始样例里迷你标缺大豆且装不齐，小号标缺大豆并有 3 条待确认。'],
      ['处理重复警示', '常规标签里六条警示都同时出现在正文和图标说明。花生已标“有意重复”（紫色）；其余五条是待处理重复（黄色），可一键标为例外。取消例外后按当前实际文本重新提示。'],
      ['从主标复制到小号标', '点迷你标里“缺 大豆”旁的「从主标复制」。弹窗逐语言显示主标文字、现有文字与字符级变化；遇到手工短句默认<b>保留</b>，覆盖与否由你选择。迷你标英文非规范要求，可对英文选“本次不放该语言”。'],
      ['待确认联动', '在常规标签把任一警示切到 V1/V2，主标 rev 增加，小号标里已抄录的同警示立即变成“待确认”，并展示与主标当前文字的差异；确认后状态恢复。手工短句不参与待确认判定。'],
      ['修订迷你标并送印', '把迷你标乳的英文换为预置手工短句（腾出空间），补齐大豆中文，状态变干净后点「标记准备送印」，预览被冻结（紫色描边）。'],
      ['冻结后对照差异', '冻结后再改主标，迷你标面板顶部出现“与冻结版的差异”，字符级高亮改动；冻结快照本身不变。可解除冻结，或修订后再次送印，历史任务全部保留。'],
      ['重读核对', '在下方送印记录里点「重读输出并核对」，系统核对尺寸对应、必备提示齐全、文字均可回溯预置池、冻结快照一致、版面容量五项，并逐条给出 ✓/✕。刷新页面后全部状态仍在。'],
    ];
    const body = steps
      .map(function (s, i) {
        return (
          '<div class="guide-step"><b>第 ' + (i + 1) + ' 步 · ' + esc(s[0]) + '</b><p style="margin:4px 0 0">' +
          s[1] +
          '</p></div>'
        );
      })
      .join('');
    openModal('演示引导（对应需求第 5 条的完整走查）', body, closeButton());
  }

  function closeButton() {
    return '<button type="button" class="btn btn-primary" data-action="close-modal">知道了</button>';
  }

  /* ---------------- 事件委托 ---------------- */

  document.addEventListener('click', function (ev) {
    const btn = ev.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'close-modal') return closeModal();
    if (action === 'guide') return openGuideModal();
    if (action === 'reset') {
      if (window.confirm('恢复初始样例？当前所有编辑与送印记录会被清除。')) {
        C.clearState();
        state = D.buildInitialState();
        closeModal();
        refresh();
      }
      return;
    }
    if (action === 'switch-variant') {
      C.switchMainVariant(state, btn.dataset.allergen, btn.dataset.variant);
      return refresh();
    }
    if (action === 'toggle-exception') {
      C.setException(state, btn.dataset.size, btn.dataset.allergen, btn.dataset.on === '1');
      return refresh();
    }
    if (action === 'open-copy') {
      return openCopyModal(btn.dataset.size, btn.dataset.allergen);
    }
    if (action === 'set-manual') {
      C.setManualShort(state, btn.dataset.size, btn.dataset.allergen, btn.dataset.lang);
      return refresh();
    }
    if (action === 'confirm-short') {
      C.confirmShort(state, btn.dataset.size, btn.dataset.allergen, btn.dataset.lang);
      return refresh();
    }
    if (action === 'remove-lang') {
      C.removeShortLang(state, btn.dataset.size, btn.dataset.allergen, btn.dataset.lang);
      return refresh();
    }
    if (action === 'print') {
      return openPrintModal(btn.dataset.size);
    }
    if (action === 'unfreeze') {
      C.unfreeze(state, btn.dataset.size);
      return refresh();
    }
    if (action === 'verify') {
      C.verifyPrint(state, btn.dataset.job);
      return refresh();
    }
  });

  mask.addEventListener('click', function (ev) {
    if (ev.target === mask) closeModal();
  });

  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && !mask.hidden) closeModal();
  });

  render();
})();
