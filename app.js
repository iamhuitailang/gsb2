/* =========================================================
 * 模块说明双视图核对台
 * 两套顺序：stages（装配顺序）与 sections（阅读顺序）独立维护，
 * 只通过模块编号互相对位；分析引擎负责报告它们之间的偏差。
 * ========================================================= */
(function () {
  "use strict";

  var STORAGE_KEY = "dual-view-checker-v1";

  /* ---------------- 小工具 ---------------- */
  function $(id) { return document.getElementById(id); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function uid(prefix) {
    return prefix + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
  }
  function now() {
    var d = new Date();
    function p(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) +
      " " + p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
  }
  function findById(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function groupOf(draft, moduleId) {
    for (var i = 0; i < draft.groups.length; i++) {
      if (draft.groups[i].moduleIds.indexOf(moduleId) >= 0) return draft.groups[i];
    }
    return null;
  }

  /* ---------------- 全局状态 ---------------- */
  var state = null;

  function freshState() {
    var datasets = {};
    var published = {};
    var history = {};
    window.SAMPLE_DATASETS.forEach(function (ds) {
      datasets[ds.id] = clone(ds);
      history[ds.id] = { stack: [], ptr: -1 };
      published[ds.id] = [{
        version: 1, note: "样例初始版本 v1", time: now(),
        snapshot: clone(ds)
      }];
    });
    return {
      datasets: datasets,
      published: published,
      history: history,
      activeDatasetId: window.SAMPLE_DATASETS[0].id,
      viewMode: "draft",              // draft | published
      viewVersion: 1,
      selectedModuleId: null,
      selectedSectionId: null,
      locate: null,                   // {moduleId, source} 定位高亮
      groupFilter: "all",
      pending: null,                  // 待确认的拆分/合并
      impact: null                    // 上一步操作对另一边的影响
    };
  }

  function save() {
    try {
      var persist = {
        datasets: state.datasets,
        published: state.published,
        history: state.history,
        activeDatasetId: state.activeDatasetId
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(persist));
    } catch (e) { /* 文件协议下 localStorage 可能不可用，忽略 */ }
  }

  function load() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      var p = JSON.parse(raw);
      if (!p || !p.datasets || !p.datasets[p.activeDatasetId]) return false;
      state = freshState();
      state.datasets = p.datasets;
      state.published = p.published;
      state.history = p.history;
      state.activeDatasetId = p.activeDatasetId;
      state.viewVersion = latestPublishedVersion();
      return true;
    } catch (e) { return false; }
  }

  function draft() { return state.datasets[state.activeDatasetId]; }
  function latestPublishedVersion() {
    var list = state.published[state.activeDatasetId] || [];
    return list.length ? list[list.length - 1].version : 1;
  }
  function activeData() {
    if (state.viewMode === "published") {
      var rec = findById(state.published[state.activeDatasetId], state.viewVersion) ||
        state.published[state.activeDatasetId][state.published[state.activeDatasetId].length - 1];
      return rec.snapshot;
    }
    return draft();
  }
  var isReadonly = function () { return state.viewMode === "published"; };

  /* ---------------- 历史（撤销/重做，每数据集独立） ---------------- */
  function hist() { return state.history[state.activeDatasetId]; }

  function pushHistory(label) {
    var h = hist();
    h.stack = h.stack.slice(0, h.ptr + 1);
    h.stack.push({ label: label, time: now(), data: clone(draft()) });
    h.ptr = h.stack.length - 1;
  }
  function undo() {
    var h = hist();
    if (h.ptr < 0) return;
    h.ptr--;
    if (h.ptr < 0) {
      // 回到最初（未记录的初始草稿）：用最新发布快照重建初始样例
      state.datasets[state.activeDatasetId] =
        clone(state.published[state.activeDatasetId][0].snapshot);
    } else {
      state.datasets[state.activeDatasetId] = clone(h.stack[h.ptr].data);
    }
    state.pending = null;
    afterMutation("撤销");
  }
  function redo() {
    var h = hist();
    if (h.ptr >= h.stack.length - 1) return;
    h.ptr++;
    state.datasets[state.activeDatasetId] = clone(h.stack[h.ptr].data);
    state.pending = null;
    afterMutation("重做");
  }
  function jumpTo(index) {
    var h = hist();
    if (index < -1 || index >= h.stack.length) return;
    h.ptr = index;
    if (index < 0) {
      state.datasets[state.activeDatasetId] =
        clone(state.published[state.activeDatasetId][0].snapshot);
    } else {
      state.datasets[state.activeDatasetId] = clone(h.stack[index].data);
    }
    state.pending = null;
    afterMutation("跳转到历史点");
  }

  /* 所有会改草稿的操作统一走这里：记历史、清待确认、刷新 */
  function mutate(label, fn) {
    if (isReadonly()) { toast("已发布版本只读，请切回「当前草稿」再改"); return; }
    if (state.pending) { toast("请先确认或取消当前的拆分/合并预览"); return; }
    pushHistory(label);
    fn();
    afterMutation(label);
  }

  function afterMutation(label) {
    state.selectedSectionId = null;
    save();
    render();
  }

  /* =========================================================
   * 分析引擎：由当前数据推导两套顺序并互相对照
   * ========================================================= */
  function analyze(d) {
    var stageIndex = {};
    var asmRank = {};            // 模块 -> 全局装配序号（从 1 开始）
    var stageOfModule = {};
    var asmOrder = [];
    var stageModules = {};
    d.stages.forEach(function (st, si) {
      stageIndex[st.id] = si;
      stageModules[st.id] = st.moduleIds.slice();
      st.moduleIds.forEach(function (mid, mi) {
        asmRank[mid] = asmOrder.length + 1;
        stageOfModule[mid] = st.id;
        asmOrder.push(mid);
      });
    });

    // 阅读顺序：按小节数组顺序展开，每个模块取其在阅读中第一次出现的位置
    var readFirstIndex = {};
    var readOwnerSection = {};
    var readOrder = [];
    d.sections.forEach(function (sec) {
      sec.moduleIds.forEach(function (mid) {
        if (!(mid in readFirstIndex)) {
          readFirstIndex[mid] = readOrder.length;
          readOwnerSection[mid] = sec.id;
          readOrder.push(mid);
        }
      });
    });

    // 每个模块的“阅读阶段”=其所在最早小节的阶段位置
    function sectionStagePos(sec) {
      var positions = [];
      sec.moduleIds.forEach(function (mid) {
        if (mid in stageIndex || stageOfModule[mid]) positions.push(stageIndex[stageOfModule[mid]]);
      });
      if (!positions.length) return null;
      return Math.min.apply(null, positions);
    }
    var readStagePos = {};
    Object.keys(readFirstIndex).forEach(function (mid) {
      readStagePos[mid] = sectionStagePos(findById(d.sections, readOwnerSection[mid]));
    });

    var issues = [];
    function addIssue(sev, type, title, desc, loc) {
      issues.push({ sev: sev, type: type, title: title, desc: desc, loc: loc, key: type + "|" + (loc || "") });
    }

    // 1) 漏讲：模块没有出现在任何小节
    asmOrder.forEach(function (mid) {
      if (!(mid in readFirstIndex)) {
        addIssue("warning", "MISSING", "漏讲",
          "模块 " + mid + "「" + (d.modules[mid] ? d.modules[mid].name : mid) + "」在阅读视图中没有任何小节讲到它。",
          mid);
      }
    });

    // 2) 小节悬空：引用了不存在的模块
    d.sections.forEach(function (sec) {
      sec.moduleIds.forEach(function (mid) {
        if (!d.modules[mid]) {
          addIssue("warning", "DANGLING", "悬空引用",
            "小节「" + sec.title + "」引用了不存在的模块 " + mid + "。",
            "sec:" + sec.id);
        }
      });
    });

    // 3) 跨阶段声明漂移
    d.sections.forEach(function (sec) {
      if (!sec.manual || !sec.span) return;
      var actualStages = {};
      sec.moduleIds.forEach(function (mid) { if (stageOfModule[mid]) actualStages[stageOfModule[mid]] = true; });
      var ids = Object.keys(actualStages);
      var actualStart = d.stages.reduce(function (acc, st) { return ids.indexOf(st.id) >= 0 && (acc == null || stageIndex[st.id] < acc) ? stageIndex[st.id] : acc; }, null);
      var actualEnd = d.stages.reduce(function (acc, st) { return ids.indexOf(st.id) >= 0 && (acc == null || stageIndex[st.id] > acc) ? stageIndex[st.id] : acc; }, null);
      var declaredStart = stageIndex[sec.span.startStageId];
      var declaredEnd = stageIndex[sec.span.endStageId];
      if (actualStart == null) {
        addIssue("warning", "SPAN_EMPTY", "跨度失效",
          "跨阶段小节「" + sec.title + "」声明跨度 " + stageLabel(d, sec.span.startStageId) + "–" +
          stageLabel(d, sec.span.endStageId) + "，但其模块当前都不在装配视图中。",
          "sec:" + sec.id);
      } else if (actualStart !== declaredStart || actualEnd !== declaredEnd) {
        addIssue("warning", "SPAN_DRIFT", "跨度漂移",
          "手工跨阶段小节「" + sec.title + "」声明跨度为 " +
          stageLabel(d, sec.span.startStageId) + "–" + stageLabel(d, sec.span.endStageId) +
          "，按当前装配位置实际跨度为 " + stageLabel(d, d.stages[actualStart].id) + "–" +
          stageLabel(d, d.stages[actualEnd].id) + "。阅读分节已保留，请确认是否需要改声明。",
          "sec:" + sec.id);
      }
    });

    // 4) 先讲后用 / 同阶段倒置（跨阶段手工小节内的模块按“有意安排”豁免阶段类报错）
    function inManualCross(secId) {
      var s = findById(d.sections, secId);
      return !!(s && s.manual && s.span);
    }
    asmOrder.forEach(function (mid) {
      if (!(mid in readFirstIndex)) return;
      var ownerId = readOwnerSection[mid];
      var rp = readStagePos[mid];
      if (rp == null) return;
      var ap = stageIndex[stageOfModule[mid]];
      if (rp < ap) {
        // 手工跨阶段小节：跨度与声明一致属于作者有意安排，保持安静；
        // 仅当声明跨度本身已漂移时才给提示（漂移问题已单列，这里不再重复计数）
        if (inManualCross(ownerId)) {
          var ownerSec = findById(d.sections, ownerId);
          var declaredStart = stageIndex[ownerSec.span.startStageId];
          var declaredEnd = stageIndex[ownerSec.span.endStageId];
          var spanOk = issues.some(function (x) {
            return x.type === "SPAN_DRIFT" && x.loc === "sec:" + ownerId;
          });
          if (spanOk || rp < declaredStart || ap > declaredEnd) {
            addIssue("info", "EARLY_MANUAL", "跨阶段提前讲解",
              "模块 " + mid + "「" + d.modules[mid].name + "」在手工跨阶段小节「" +
              ownerSec.title + "」中先于装配阶段 " +
              stageLabel(d, stageOfModule[mid]) + " 讲解，请确认是否符合预期。",
              mid);
          }
        } else {
          addIssue("error", "EARLY", "先讲后用",
            "模块 " + mid + "「" + d.modules[mid].name + "」的说明位于阅读阶段 " +
            stageLabel(d, d.stages[rp].id) + "，但它在装配阶段 " +
            stageLabel(d, stageOfModule[mid]) + " 才上场：读者先读到说明，后看到实物。",
            mid);
        }
      } else if (rp > ap) {
        addIssue("warning", "LATE", "讲得太晚",
          "模块 " + mid + "「" + d.modules[mid].name + "」在装配阶段 " +
          stageLabel(d, stageOfModule[mid]) + " 已上场，阅读说明却排到阶段 " +
          stageLabel(d, d.stages[rp].id) + " 才讲。",
          mid);
      }
    });

    // 同阶段内：装配顺序与阅读首次出现顺序不一致
    d.stages.forEach(function (st) {
      var inStage = st.moduleIds.filter(function (mid) { return mid in readFirstIndex; });
      for (var i = 1; i < inStage.length; i++) {
        var a = inStage[i - 1], b = inStage[i];
        if (readFirstIndex[a] > readFirstIndex[b]) {
          addIssue("warning", "ORDER_IN_STAGE", "同阶段顺序不一致",
            "阶段「" + st.name + "」内装配顺序为 " + a + " → " + b +
            "，但阅读视图中 " + b + " 出现在 " + a + " 之前。",
            b);
        }
      }
    });

    return {
      stageIndex: stageIndex,
      asmRank: asmRank,
      asmOrder: asmOrder,
      stageOfModule: stageOfModule,
      readFirstIndex: readFirstIndex,
      readOwnerSection: readOwnerSection,
      readOrder: readOrder,
      readStagePos: readStagePos,
      issues: issues
    };
  }

  function stageLabel(d, stageId) {
    var st = findById(d.stages, stageId);
    if (!st) return "?";
    return "S" + (d.stages.indexOf(st) + 1) + " " + st.name;
  }
  function sectionNumbering(d) {
    var counters = [0, 0, 0];
    var map = {};
    d.sections.forEach(function (sec) {
      var lvl = sec.level;
      counters[lvl - 1]++;
      for (var i = lvl; i < 3; i++) counters[i] = 0;
      map[sec.id] = counters.slice(0, lvl).join(".");
    });
    return map;
  }

  /* =========================================================
   * 影响分析：一次装配/阅读改动对“另一边”的影响
   * ========================================================= */
  function buildImpact(kind, before, after, label, targetState) {
    var st = targetState || state;
    var a = analyze(before), b = analyze(after);
    var lines = [];
    if (kind === "asm") {
      // 装配侧改动 → 阅读侧受影响的小节与问题
      var moved = [];
      after.stages.forEach(function (st) {
        st.moduleIds.forEach(function (mid) {
          if (a.stageOfModule[mid] !== st.id) {
            moved.push(mid + "「" + after.modules[mid].name + "」 → " + stageLabel(after, st.id));
          }
        });
      });
      if (moved.length) lines.push("装配改动：" + moved.join("；"));
      var hitSecs = {};
      after.sections.forEach(function (sec) {
        var touched = sec.moduleIds.some(function (mid) {
          return a.stageOfModule[mid] !== b.stageOfModule[mid];
        });
        if (touched) hitSecs[sec.id] = true;
      });
      var secNames = Object.keys(hitSecs).map(function (id) {
        return "「" + findById(after.sections, id).title + "」";
      });
      if (secNames.length) lines.push("阅读视图受影响小节（分节内容原样保留）：" + secNames.join("、"));
    } else {
      // 阅读侧改动 → 装配侧受影响的模块定位
      var changedMods = [];
      after.asmOrder.forEach(function (mid) {
        if (a.readOwnerSection[mid] !== b.readOwnerSection[mid] ||
            a.readFirstIndex[mid] !== b.readFirstIndex[mid]) {
          changedMods.push(mid + "「" + after.modules[mid].name + "」");
        }
      });
      if (changedMods.length) lines.push("阅读改动涉及的模块（装配位置未动，可点击定位）：" + changedMods.join("、"));
    }
    var newIssues = b.issues.filter(function (iss) {
      return !a.issues.some(function (old) { return old.key === iss.key; });
    });
    var cleared = a.issues.filter(function (iss) {
      return !b.issues.some(function (n) { return n.key === iss.key; });
    });
    if (newIssues.length) lines.push("新增问题 " + newIssues.length + " 条：" +
      newIssues.map(function (i) { return i.title + "（" + i.loc + "）"; }).join("、"));
    if (cleared.length) lines.push("消除问题 " + cleared.length + " 条：" +
      cleared.map(function (i) { return i.title + "（" + i.loc + "）"; }).join("、"));
    if (!lines.length) lines.push("改动对另一边没有产生顺序或分节影响。");
    st.impact = { label: label, lines: lines };
  }

  /* =========================================================
   * 渲染层
   * ========================================================= */
  function render() {
    renderTop();
    renderBanners();
    renderAsm();
    renderRead();
    renderInspector();
    renderIssues();
  }

  function issueMap(ana) {
    var m = {};
    ana.issues.forEach(function (iss) {
      if (!m[iss.loc]) m[iss.loc] = [];
      m[iss.loc].push(iss);
    });
    return m;
  }

  /* ---- 顶栏 ---- */
  function renderTop() {
    var dsSel = $("datasetSelect");
    dsSel.innerHTML = window.SAMPLE_DATASETS.map(function (ds) {
      return '<option value="' + esc(ds.id) + '">' + esc(ds.name) + "</option>";
    }).join("");
    dsSel.value = state.activeDatasetId;

    var vSel = $("versionSelect");
    var pubs = state.published[state.activeDatasetId];
    var opts = ['<option value="draft">当前草稿（可编辑）</option>'];
    pubs.forEach(function (p) {
      opts.push('<option value="pub-' + p.version + '">已发布 v' + p.version + "（" + esc(p.note) + "）</option>");
    });
    vSel.innerHTML = opts.join("");
    vSel.value = state.viewMode === "draft" ? "draft" : "pub-" + state.viewVersion;

    var badge = $("modeBadge");
    if (isReadonly()) {
      badge.textContent = "只读 · 已发布 v" + state.viewVersion;
      badge.className = "mode-badge published";
    } else {
      badge.textContent = "编辑中 · 当前草稿";
      badge.className = "mode-badge";
    }

    var ro = isReadonly();
    ["btnPublish", "btnUndo", "btnRedo", "btnScenario", "btnReset", "btnAddSection", "btnGroup"].forEach(function (id) {
      $(id).disabled = ro;
    });
    var h = hist();
    $("btnUndo").disabled = ro || h.ptr < 0;
    $("btnRedo").disabled = ro || h.ptr >= h.stack.length - 1;
  }

  function renderBanners() {
    $("readonlyBar").classList.toggle("hidden", !isReadonly());

    var ib = $("impactBar");
    if (state.impact && !isReadonly()) {
      ib.classList.remove("hidden");
      ib.innerHTML = "<b>「" + esc(state.impact.label) + "」对另一边的影响：</b><br>" +
        state.impact.lines.map(esc).join("<br>");
    } else {
      ib.classList.add("hidden");
    }

    var pb = $("pendingBar");
    if (state.pending && !isReadonly()) {
      pb.classList.remove("hidden");
      pb.innerHTML =
        '<span>⚠ 待确认操作：<b>' + esc(state.pending.title) + "</b> —— 两个视图的范围变化已在栏内高亮，" +
        "确认后才会真正写入草稿。</span>" +
        '<button class="btn small teal" data-act="apply-pending">确认应用</button>' +
        '<button class="btn small" data-act="cancel-pending">取消</button>';
    } else {
      pb.classList.add("hidden");
    }
  }

  /* ---- 装配视图 ---- */
  function renderAsm() {
    var d = activeData();
    var ana = analyze(d);
    var imap = issueMap(ana);

    var gf = $("groupFilter");
    var chips = ['<span class="gchip ' + (state.groupFilter === "all" ? "active" : "") +
      '" data-gfilter="all" style="' + (state.groupFilter === "all" ? "background:#334155" : "") + '">全部</span>'];
    d.groups.forEach(function (g) {
      var active = state.groupFilter === g.id;
      chips.push('<span class="gchip ' + (active ? "active" : "") +
        '" data-gfilter="' + esc(g.id) + '" style="' + (active ? "background:" + g.color : "") + '">' +
        '<span class="dot" style="background:' + g.color + '"></span>' + esc(g.name) +
        "（" + g.moduleIds.length + "）</span>");
    });
    gf.innerHTML = chips.join("");

    var html = "";
    d.stages.forEach(function (st, si) {
      html += '<div class="stage">' +
        '<div class="stage-head"><span class="stage-no">S' + (si + 1) + "</span>" + esc(st.name) +
        '<span style="font-weight:400;color:#5b7bb5;font-size:12px">' + st.moduleIds.length + " 个模块</span></div>" +
        '<div class="stage-body" data-stage="' + esc(st.id) + '">';
      st.moduleIds.forEach(function (mid, mi) {
        var m = d.modules[mid];
        var g = groupOf(d, mid);
        var hidden = state.groupFilter !== "all" && (!g || g.id !== state.groupFilter);
        var sel = state.selectedModuleId === mid ? " selected" : "";
        var located = state.locate && state.locate.moduleId === mid && state.locate.source === "read" ? " read-located" : "";
        var ownerSec = ana.readOwnerSection[mid] ? findById(d.sections, ana.readOwnerSection[mid]) : null;
        var crossTag = ownerSec && ownerSec.manual && ownerSec.span ? '<span class="mini-badge cross">跨阶段小节</span>' : "";
        var readBadge = ownerSec
          ? '<span class="mini-badge">阅读 #' + (ana.readFirstIndex[mid] + 1) + " · " + esc(ownerSec.title.slice(0, 10)) + "</span>"
          : '<span class="mini-badge" style="background:#fef2f2;color:#dc2626;border-color:#fecaca">未讲</span>';
        var issueDots = (imap[mid] || []).map(function (iss) {
          var c = iss.sev === "error" ? "#dc2626" : iss.sev === "warning" ? "#b45309" : "#1d4ed8";
          return '<span title="' + esc(iss.title + "：" + iss.desc) + '" style="color:' + c + ';font-weight:700">●</span>';
        }).join("");
        var ops = isReadonly() ? "" :
          '<span class="ops">' +
          '<button class="iconbtn" data-act="asm-up" data-mid="' + esc(mid) + '" title="上移">↑</button>' +
          '<button class="iconbtn" data-act="asm-down" data-mid="' + esc(mid) + '" title="下移">↓</button>' +
          '<button class="iconbtn" data-act="asm-move" data-mid="' + esc(mid) + '" title="移到其他阶段">⇄</button>' +
          "</span>";
        html += '<div class="mcard' + sel + located + (hidden ? " hidden" : "") +
          '" draggable="' + (isReadonly() ? "false" : "true") + '" data-mid="' + esc(mid) +
          '" style="border-left-color:' + (g ? g.color : "#94a3b8") + '">' +
          '<div class="row1"><span class="mcode">' + esc(mid) + "</span>" +
          '<span class="mname">' + esc(m.name) + "</span>" +
          (g ? '<span class="dot" title="' + esc(g.name) + '" style="background:' + g.color + '"></span>' : "") +
          ops + "</div>" +
          '<div class="row2"><span>' + esc(m.desc) + "</span>" + readBadge + crossTag + issueDots + "</div>" +
          "</div>";
      });
      if (!st.moduleIds.length) html += '<div class="empty-hint">（空阶段，可把其他模块拖入）</div>';
      html += "</div></div>";
    });
    $("asmBody").innerHTML = html;
  }

  /* ---- 阅读视图 ---- */
  function renderRead() {
    var d = activeData();
    var ana = analyze(d);
    var nums = sectionNumbering(d);
    var imap = issueMap(ana);

    var html = "";
    d.sections.forEach(function (sec) {
      var sel = state.selectedSectionId === sec.id ? " selected" : "";
      var located = state.locate && state.locate.sectionId === sec.id && state.locate.source === "asm" ? " sec-asm-located" : "";
      var manualCls = sec.manual ? " manual" : "";
      var stageTags = sectionStageTags(d, ana, sec);
      var issues = imap["sec:" + sec.id] || [];
      var issueDots = issues.map(function (iss) {
        var c = iss.sev === "error" ? "#dc2626" : iss.sev === "warning" ? "#b45309" : "#1d4ed8";
        return '<span title="' + esc(iss.title + "：" + iss.desc) + '" style="color:' + c + ';font-weight:700">●</span>';
      }).join("");
      var ops = isReadonly() ? '<span class="ops"><button class="iconbtn" data-act="locate-sec-asm" data-sid="' + esc(sec.id) + '" title="在装配视图定位本小节模块">⇨</button></span>'
        : '<span class="ops">' +
          '<button class="iconbtn" data-act="sec-up" data-sid="' + esc(sec.id) + '" title="上移小节">↑</button>' +
          '<button class="iconbtn" data-act="sec-down" data-sid="' + esc(sec.id) + '" title="下移小节">↓</button>' +
          '<button class="iconbtn" data-act="sec-edit" data-sid="' + esc(sec.id) + '" title="编辑小节">✎</button>' +
          '<button class="iconbtn" data-act="sec-del" data-sid="' + esc(sec.id) + '" title="删除小节">🗑</button>' +
          '<button class="iconbtn" data-act="locate-sec-asm" data-sid="' + esc(sec.id) + '" title="在装配视图定位">⇨</button>' +
          "</span>";
      html += '<div class="sec lvl' + sec.level + manualCls + sel + located + '" data-sid="' + esc(sec.id) + '">' +
        '<div class="sec-head" data-act="sec-toggle" data-sid="' + esc(sec.id) + '">' +
        '<span class="sec-no">' + esc(nums[sec.id]) + "</span>" +
        "<div style='flex:1'><div class='sec-title'>" + esc(sec.title) + issueDots + "</div>" +
        '<div class="sec-tags">' + stageTags +
        (sec.manual ? '<span class="tag manual">手工分节 · 装配调整时保留</span>' : "") +
        '<span class="tag">' + sec.moduleIds.length + " 个模块</span></div></div>" + ops +
        "</div>";
      if (state.collapsed && state.collapsed[sec.id]) {
        html += '<div class="sec-body"><em style="color:#8a94a3">（已折叠，点击标题展开）</em></div>';
      } else {
        html += '<div class="sec-body">' + esc(sec.body || "（无正文）") + "</div>";
        html += '<div class="sec-mods">' + sec.moduleIds.map(function (mid) {
          var exists = !!d.modules[mid];
          return '<span class="mod-chip' + (exists ? "" : " missing") + '" data-act="locate-mod" data-mid="' + esc(mid) +
            '" title="在装配视图定位">' + esc(mid) + (exists ? " " + esc(d.modules[mid].name) : "（不存在）") + "</span>";
        }).join("") + "</div>";
      }
      html += "</div>";
    });
    if (!d.sections.length) html = '<div class="empty-hint">还没有阅读小节，点右上角「＋ 新建小节」。</div>';
    $("readBody").innerHTML = html;
  }

  function sectionStageTags(d, ana, sec) {
    var ids = [];
    sec.moduleIds.forEach(function (mid) {
      var st = ana.stageOfModule[mid];
      if (st && ids.indexOf(st) < 0) ids.push(st);
    });
    ids.sort(function (a, b) { return ana.stageIndex[a] - ana.stageIndex[b]; });
    var tags = ids.map(function (sid) {
      return '<span class="tag stage">' + esc(stageLabel(d, sid)) + "</span>";
    }).join("");
    if (sec.manual && sec.span) {
      tags += '<span class="tag cross">手工跨度 ' + esc(stageLabel(d, sec.span.startStageId)) +
        "–" + esc(stageLabel(d, sec.span.endStageId)) + "</span>";
    }
    return tags;
  }

  /* ---- 检视器：定位 + 草稿/已发布版本对照 ---- */
  function renderInspector() {
    var d = activeData();
    var ana = analyze(d);
    var body = $("inspectorBody");
    var mid = state.selectedModuleId;
    if (!mid || !d.modules[mid]) {
      body.innerHTML = '<div class="empty-hint">点击任意视图中的模块或小节，这里会显示它在<b>装配顺序</b>与' +
        "<b>阅读顺序</b>中的位置，并把当前草稿与已发布版本并排对照。</div>" +
        '<div class="insp-section" style="margin-top:14px"><h4>当前数据概览</h4>' +
        '<div class="kv">' +
        '<span class="k">装配阶段</span><span class="v">' + d.stages.length + " 个</span>" +
        '<span class="k">模块总数</span><span class="v">' + Object.keys(d.modules).length + " 个</span>" +
        '<span class="k">阅读小节</span><span class="v">' + d.sections.length + " 个</span>" +
        '<span class="k">子组</span><span class="v">' + d.groups.length + " 个</span>" +
        '<span class="k">问题</span><span class="v" style="color:#dc2626">' + ana.issues.length + " 条</span>" +
        "</div></div>";
      return;
    }
    var m = d.modules[mid];
    var g = groupOf(d, mid);
    var ownerId = ana.readOwnerSection[mid];
    var owner = ownerId ? findById(d.sections, ownerId) : null;

    // 已发布版本对照（取最新发布版）
    var pubs = state.published[state.activeDatasetId];
    var pubRec = pubs[pubs.length - 1];
    var pd = pubRec.snapshot;
    var pana = analyze(pd);
    function row(label, dv, pv, diffable) {
      var diff = diffable && dv !== pv;
      return "<tr" + (diff ? ' class="diff"' : "") + "><th>" + label + "</th><td>" +
        esc(dv) + "</td><td>" + esc(pv) + (diff ? ' <span title="与已发布版本不同">≠</span>' : "") + "</td></tr>";
    }
    var dStage = ana.stageOfModule[mid] ? stageLabel(d, ana.stageOfModule[mid]) : "—";
    var pStage = pana.stageOfModule[mid] ? stageLabel(pd, pana.stageOfModule[mid]) : "—";
    var dRank = ana.asmRank[mid] ? "#" + ana.asmRank[mid] : "—";
    var pRank = pana.asmRank[mid] ? "#" + pana.asmRank[mid] : "—";
    var dRead = (mid in ana.readFirstIndex)
      ? "#" + (ana.readFirstIndex[mid] + 1) + " " + findById(d.sections, ana.readOwnerSection[mid]).title : "未讲";
    var pRead = (mid in pana.readFirstIndex)
      ? "#" + (pana.readFirstIndex[mid] + 1) + " " + findById(pd.sections, pana.readOwnerSection[mid]).title : "未讲";
    var dg = groupOf(d, mid), pg = groupOf(pd, mid);

    body.innerHTML =
      '<div class="insp-section"><h4>模块 ' + esc(mid) + "</h4>" +
      '<div class="kv"><span class="k">名称</span><span class="v">' + esc(m.name) + "</span>" +
      '<span class="k">说明</span><span>' + esc(m.desc) + "</span>" +
      '<span class="k">所属子组</span><span class="v">' + (dg ? esc(dg.name) : "未分组") + "</span></div></div>" +
      '<div class="insp-section"><h4>两视图定位</h4><div class="kv">' +
      '<span class="k">装配位置</span><span class="v loc-link" data-act="locate-mod" data-mid="' + esc(mid) + '">' + dStage + " · 全局 " + dRank + "</span>" +
      '<span class="k">阅读位置</span><span class="v loc-link teal" ' + (owner ? 'data-act="locate-sec" data-sid="' + esc(owner.id) + '"' : "") + ">" + esc(dRead) + "</span>" +
      "</div></div>" +
      '<div class="insp-section"><h4>草稿 vs 已发布 v' + pubRec.version + " 对照</h4>" +
      '<table class="compare-table"><tr><th></th><th>当前草稿</th><th>已发布 v' + pubRec.version + "</th></tr>" +
      row("装配阶段", dStage, pStage, true) +
      row("装配全局序", dRank, pRank, true) +
      row("阅读位置", dRead, pRead, true) +
      row("所属子组", dg ? dg.name : "未分组", pg ? pg.name : "未分组", true) +
      "</table>" +
      '<div class="help-text">高亮行表示草稿与已发布固定版本之间存在差异；在版本下拉中切到已发布版本可只读核对。</div></div>';
  }

  /* ---- 问题面板 ---- */
  function renderIssues() {
    var d = activeData();
    var ana = analyze(d);
    var errs = ana.issues.filter(function (i) { return i.sev === "error"; });
    var warns = ana.issues.filter(function (i) { return i.sev === "warning"; });
    var infos = ana.issues.filter(function (i) { return i.sev === "info"; });
    $("cntErr").textContent = errs.length + " 先讲后用";
    $("cntWarn").textContent = warns.length + " 漏讲/漂移";
    $("cntInfo").textContent = infos.length + " 提示";

    var body = $("issueBody");
    if (!ana.issues.length) {
      body.innerHTML = '<div class="all-clear">✓ 当前版本装配顺序与阅读顺序完全对得上，没有先讲后用、漏讲或跨度漂移。</div>';
      return;
    }
    body.innerHTML = ana.issues.map(function (iss) {
      var locText = iss.loc.indexOf("sec:") === 0 ? "阅读 " + esc(iss.loc.slice(4)) : "装配 " + esc(iss.loc);
      return '<div class="issue sev-' + iss.sev + '">' +
        '<span class="itype">[' + esc(iss.title) + "]</span>" +
        '<span class="idesc">' + esc(iss.desc) + "</span>" +
        '<span class="iloc" data-act="issue-loc" data-loc="' + esc(iss.loc) + '">' + locText + " → 定位</span>" +
        "</div>";
    }).join("");
  }

  /* =========================================================
   * 动作层：装配侧操作
   * ========================================================= */
  function findModuleSlot(d, mid) {
    for (var i = 0; i < d.stages.length; i++) {
      var idx = d.stages[i].moduleIds.indexOf(mid);
      if (idx >= 0) return { stage: d.stages[i], stageIndex: i, index: idx };
    }
    return null;
  }

  function moveModuleWithin(mid, delta) {
    var before = clone(draft());
    mutate("装配视图内移动模块 " + mid, function () {
      var d = draft();
      var slot = findModuleSlot(d, mid);
      var ni = slot.index + delta;
      if (ni < 0 || ni >= slot.stage.moduleIds.length) return;
      slot.stage.moduleIds.splice(slot.index, 1);
      slot.stage.moduleIds.splice(ni, 0, mid);
    });
    if (!state.pending) buildImpact("asm", before, draft(), "移动模块 " + mid);
    render();
  }

  function moveModuleToStage(mid, targetStageId) {
    var before = clone(draft());
    var label;
    mutate("把模块 " + mid + " 移到 " + targetStageId, function () {
      var d = draft();
      var slot = findModuleSlot(d, mid);
      if (slot.stage.id === targetStageId) return;
      slot.stage.moduleIds.splice(slot.index, 1);
      var target = findById(d.stages, targetStageId);
      target.moduleIds.push(mid);
      label = "把 " + mid + "「" + d.modules[mid].name + "」移到 " + stageLabel(d, targetStageId);
    });
    buildImpact("asm", before, draft(), label || "模块跨阶段移动");
    render();
  }

  function openStageMoveModal(mid) {
    var d = activeData();
    var slot = findModuleSlot(d, mid);
    var opts = d.stages.map(function (st) {
      return '<option value="' + esc(st.id) + '"' + (st.id === slot.stage.id ? " selected" : "") +
        ">S" + (d.stages.indexOf(st) + 1) + " " + esc(st.name) + "</option>";
    }).join("");
    openModal("移动模块 " + mid + "「" + esc(d.modules[mid].name) + "」",
      '<div class="form-row"><label>目标装配阶段</label><select id="mvStage">' + opts + "</select>" +
      '<div class="help-text">移动后阅读小节原样保留，系统重新核对跨度与先讲后用。</div></div>',
      '<button class="btn" data-close="1">取消</button><button class="btn primary" id="mvConfirm">移动</button>');
    $("mvConfirm").onclick = function () {
      closeModal();
      moveModuleToStage(mid, $("mvStage").value);
    };
  }

  /* ---------------- 阅读侧操作 ---------------- */
  function moveSection(sid, delta) {
    var before = clone(draft());
    mutate("调整阅读小节顺序", function () {
      var d = draft();
      var i = d.sections.findIndex(function (s) { return s.id === sid; });
      var ni = i + delta;
      if (ni < 0 || ni >= d.sections.length) return;
      var tmp = d.sections[i];
      d.sections[i] = d.sections[ni];
      d.sections[ni] = tmp;
    });
    buildImpact("read", before, draft(), "阅读小节重排");
    render();
  }

  function deleteSection(sid) {
    var before = clone(draft());
    var d0 = draft();
    var sec = findById(d0.sections, sid);
    if (!confirm('确认删除阅读小节「' + sec.title + "」？装配视图与模块不会受影响。")) return;
    mutate("删除阅读小节", function () {
      var d = draft();
      d.sections = d.sections.filter(function (s) { return s.id !== sid; });
    });
    buildImpact("read", before, draft(), "删除小节「" + sec.title + "」");
    render();
  }

  function openSectionModal(editingId) {
    var d = activeData();
    var editing = editingId ? findById(d.sections, editingId) : null;
    var nums = sectionNumbering(d);
    var checks = Object.keys(d.modules).map(function (mid) {
      var on = editing && editing.moduleIds.indexOf(mid) >= 0;
      return '<label><input type="checkbox" name="secmods" value="' + esc(mid) + '"' +
        (on ? " checked" : "") + "><span><b>" + esc(mid) + "</b> " + esc(d.modules[mid].name) +
        ' <span style="color:#8a94a3">（' + esc(stageLabel(d, analyze(d).stageOfModule[mid])) + "）</span></span></label>";
    }).join("");
    var spanChecked = editing && editing.manual && editing.span;
    var stageOpts = d.stages.map(function (st, i) {
      return '<option value="' + esc(st.id) + '">S' + (i + 1) + " " + esc(st.name) + "</option>";
    }).join("");
    var html =
      '<div class="form-row"><label>小节标题</label>' +
      '<input type="text" id="secTitle" value="' + esc(editing ? editing.title : "") + '" placeholder="例如：3.1 开关与驱动板连接"></div>' +
      '<div class="form-grid"><div class="form-row"><label>层级</label><select id="secLevel">' +
      [1, 2, 3].map(function (lv) {
        return '<option value="' + lv + '"' + (editing && editing.level === lv ? " selected" : "") + ">第 " + lv + " 级</option>";
      }).join("") + "</select></div>" +
      '<div class="form-row"><label>手工分节（装配调整时保留）</label>' +
      '<label style="display:flex;align-items:center;gap:8px;font-weight:400;margin:8px 0">' +
      '<input type="checkbox" id="secManual"' + (spanChecked ? " checked" : "") + ">标记为手工小节</label></div></div>" +
      '<div class="form-row" id="spanRow" style="' + (spanChecked ? "" : "display:none") + '">' +
      "<label>跨阶段声明（手工小节可声明跨度）</label>" +
      '<div class="form-grid"><select id="spanStart">' + stageOpts + "</select>" +
      '<select id="spanEnd">' + stageOpts + "</select></div>" +
      '<div class="help-text">跨度只代表作者意图；模块装配位置变化后，系统按实际位置核对并报告漂移，不会自动改写这里。</div></div>' +
      '<div class="form-row"><label>正文</label><textarea id="secBody" placeholder="小节说明文字…">' +
      esc(editing ? editing.body : "") + "</textarea></div>" +
      '<div class="form-row"><label>关联模块（编号）</label><div class="check-list">' + checks + "</div>" +
      '<div class="help-text">小节通过模块编号与装配视图对位；一个模块可被多个小节引用，阅读顺序按它第一次出现的小节计算。</div></div>';
    openModal(editing ? "编辑阅读小节 " + (nums[editing.id] || "") : "新建阅读小节", html,
      '<button class="btn" data-close="1">取消</button><button class="btn teal" id="secConfirm">' + (editing ? "保存" : "创建") + "</button>");

    $("secManual").onchange = function () { $("spanRow").style.display = this.checked ? "" : "none"; };
    if (spanChecked) {
      $("spanStart").value = editing.span.startStageId;
      $("spanEnd").value = editing.span.endStageId;
    }
    $("secConfirm").onclick = function () {
      var title = $("secTitle").value.trim();
      if (!title) { toast("请填写小节标题"); return; }
      var modIds = Array.prototype.slice.call(document.querySelectorAll('input[name="secmods"]:checked'))
        .map(function (c) { return c.value; });
      var manual = $("secManual").checked;
      var span = null;
      if (manual) {
        var s = $("spanStart").value, e = $("spanEnd").value;
        if (analyze(d).stageIndex[s] > analyze(d).stageIndex[e]) { toast("跨度起点不能晚于终点"); return; }
        span = { startStageId: s, endStageId: e };
      }
      var before = clone(draft());
      var label;
      mutate(editing ? "编辑阅读小节" : "新建阅读小节", function () {
        var dd = draft();
        if (editing) {
          var sec = findById(dd.sections, editing.id);
          sec.title = title;
          sec.level = parseInt($("secLevel").value, 10);
          sec.body = $("secBody").value;
          sec.moduleIds = modIds;
          sec.manual = manual;
          if (manual) sec.span = span; else delete sec.span;
          label = "编辑小节「" + title + "」";
        } else {
          var ns = {
            id: uid("sec"), level: parseInt($("secLevel").value, 10), title: title,
            body: $("secBody").value, moduleIds: modIds, manual: manual
          };
          if (manual) ns.span = span;
          dd.sections.push(ns);
          label = "新建小节「" + title + "」";
        }
      });
      closeModal();
      buildImpact("read", before, draft(), label);
      render();
    };
  }

  /* ---------------- 跨视图定位 ---------------- */
  function locateModule(mid, source) {
    state.selectedModuleId = mid;
    state.locate = { moduleId: mid, source: source || "read" };
    render();
    var card = document.querySelector('.mcard[data-mid="' + mid + '"]');
    if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  function locateSection(sid, source) {
    state.selectedSectionId = sid;
    state.locate = { sectionId: sid, source: source || "asm" };
    render();
    var el = document.querySelector('.sec[data-sid="' + sid + '"]');
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  function locateIssue(loc) {
    if (loc.indexOf("sec:") === 0) {
      locateSection(loc.slice(4), "asm");
    } else {
      locateModule(loc, "read");
    }
  }

  /* =========================================================
   * 子组拆分 / 合并：先预览两个视图的范围变化，确认才应用
   * ========================================================= */
  function openGroupModal() {
    var d = activeData();
    var rows = d.groups.map(function (g) {
      var canSplit = g.moduleIds.length > 1;
      var canMerge = d.groups.length > 1;
      return '<div class="hist-item"><span class="dot" style="background:' + g.color + '"></span>' +
        '<span class="hlabel"><b>' + esc(g.name) + "</b> · " + g.moduleIds.length + " 个模块：" +
        g.moduleIds.map(esc).join("、") + "</span>" +
        '<button class="btn small" data-gact="split" data-gid="' + esc(g.id) + '"' +
        (canSplit ? "" : " disabled") + ">拆分子组</button>" +
        '<button class="btn small" data-gact="merge" data-gid="' + esc(g.id) + '"' +
        (canMerge ? "" : " disabled") + ">并入他组</button></div>";
    }).join("");
    openModal("子组拆分 / 合并",
      '<div class="help-text" style="margin-bottom:10px">操作只改变子组归属，不改装配阶段与阅读小节；提交后先在两栏预览范围变化，确认后写入。</div>' + rows,
      '<button class="btn" data-close="1">关闭</button>');
  }

  function previewSplit(gid) {
    var d = activeData();
    var g = findById(d.groups, gid);
    var checks = g.moduleIds.map(function (mid, i) {
      return '<label><input type="checkbox" name="splitmod" value="' + esc(mid) + '"' + (i === 0 ? " checked" : "") +
        '><span><b>' + esc(mid) + "</b> " + esc(d.modules[mid].name) + "</span></label>";
    }).join("");
    openModal("拆分子组：" + g.name,
      '<div class="form-row"><label>新子组名称</label><input type="text" id="newGroupName" value="' + esc(g.name + "（拆分）") + '"></div>' +
      '<div class="form-row"><label>勾选划入新子组的模块（其余留在原子组）</label>' +
      '<div class="check-list">' + checks + "</div></div>" +
      '<div class="help-text">下一步只生成预览，两个视图的范围变化确认后才应用。</div>',
      '<button class="btn" data-close="1">取消</button><button class="btn primary" id="splitNext">生成预览</button>');
    $("splitNext").onclick = function () {
      var moveIds = Array.prototype.slice.call(document.querySelectorAll('input[name="splitmod"]:checked'))
        .map(function (c) { return c.value; });
      var name = $("newGroupName").value.trim() || "新子组";
      if (!moveIds.length || moveIds.length >= g.moduleIds.length) { toast("新子组至少含 1 个、且不能拿走全部模块"); return; }
      closeModal();
      var newId = uid("g");
      var tentative = clone(draft());
      var tg = findById(tentative.groups, gid);
      tg.moduleIds = tg.moduleIds.filter(function (m) { return moveIds.indexOf(m) < 0; });
      tentative.groups.push({
        id: newId, name: name,
        color: "#" + Math.floor(Math.random() * 0x888888 + 0x444444).toString(16).padStart(6, "0"),
        moduleIds: moveIds
      });
      state.pending = {
        kind: "split", title: "拆分「" + g.name + "」→「" + name + "」",
        tentative: tentative,
        affectedGroups: [gid, newId], movedModules: moveIds
      };
      openPendingPreview();
    };
  }

  function previewMerge(gid) {
    var d = activeData();
    var g = findById(d.groups, gid);
    var others = d.groups.filter(function (x) { return x.id !== gid; });
    var opts = others.map(function (o) {
      return '<option value="' + esc(o.id) + '">' + esc(o.name) + "（" + o.moduleIds.length + " 个模块）</option>";
    }).join("");
    openModal("合并子组：" + g.name,
      '<div class="form-row"><label>把「' + esc(g.name) + "」整体并入</label><select id='mergeTarget'>" + opts + "</select></div>" +
      '<div class="help-text">合并后原子组删除，其模块全部进入目标组；下一步只生成预览。</div>',
      '<button class="btn" data-close="1">取消</button><button class="btn primary" id="mergeNext">生成预览</button>');
    $("mergeNext").onclick = function () {
      var targetId = $("mergeTarget").value;
      closeModal();
      var tentative = clone(draft());
      var from = findById(tentative.groups, gid);
      var to = findById(tentative.groups, targetId);
      var moved = from.moduleIds.slice();
      from.moduleIds.forEach(function (m) { if (to.moduleIds.indexOf(m) < 0) to.moduleIds.push(m); });
      tentative.groups = tentative.groups.filter(function (x) { return x.id !== gid; });
      state.pending = {
        kind: "merge", title: "合并「" + g.name + "」→「" + to.name + "」",
        tentative: tentative,
        affectedGroups: [gid, targetId], movedModules: moved
      };
      openPendingPreview();
    };
  }

  function openPendingPreview() {
    var before = draft();
    var after = state.pending.tentative;
    var gids = state.pending.affectedGroups;
    function scopeBoxes(data) {
      return gids.map(function (gid) {
        var gx = findById(data.groups, gid);
        if (!gx) return '<div class="scope-box"><h5 style="color:#dc2626">' +
          esc(state.pending.kind === "merge" ? "原子组（合并后删除）" : "子组已不存在") + "</h5></div>";
        return '<div class="scope-box"><h5><span class="dot" style="background:' + gx.color + '"></span> ' +
          esc(gx.name) + "（" + gx.moduleIds.length + "）</h5><div class='scope-mods'>" +
          gx.moduleIds.map(function (mid) {
            return '<span class="mod-chip">' + esc(mid) + " " + esc(data.modules[mid].name) + "</span>";
          }).join("") + "</div></div>";
      }).join("");
    }
    function asmScope(data) {
      return data.stages.map(function (st) {
        var hit = st.moduleIds.filter(function (m) { return state.pending.movedModules.indexOf(m) >= 0; });
        if (!hit.length) return "";
        return "<tr><td>" + esc(stageLabel(data, st.id)) + "</td><td>" +
          hit.map(function (m) { return esc(m) + " " + esc(data.modules[m].name); }).join("、") + "</td></tr>";
      }).join("");
    }
    function readScope(data) {
      var nums = sectionNumbering(data);
      return data.sections.map(function (sec) {
        var hit = sec.moduleIds.filter(function (m) { return state.pending.movedModules.indexOf(m) >= 0; });
        if (!hit.length) return "";
        return "<tr><td>" + esc(nums[sec.id]) + " " + esc(sec.title) + "</td><td>" +
          hit.map(esc).join("、") + "</td></tr>";
      }).join("");
    }
    var html =
      '<div class="help-text" style="margin-bottom:8px">下面是<b>预览结果（尚未写入）</b>。点「确认应用」才会改动草稿。</div>' +
      '<div class="pane-scope"><div class="scope-box before"><h5>变更前 · 子组范围</h5><div class="pane-scope">' +
      scopeBoxes(before) + '</div></div>' +
      '<div class="scope-box after"><h5>变更后 · 子组范围（预览）</h5><div class="pane-scope">' +
      scopeBoxes(after) + "</div></div></div>" +
      '<h5 style="margin:14px 0 4px">装配视图中的范围变化</h5>' +
      '<table class="range-table"><tr><th>装配阶段</th><th>涉及模块（归属子组将变化）</th></tr>' + asmScope(after) + "</table>" +
      '<h5 style="margin:14px 0 4px">阅读视图中的范围变化</h5>' +
      '<table class="range-table"><tr><th>阅读小节</th><th>涉及模块编号</th></tr>' + readScope(after) + "</table>";
    openModal("预览：" + state.pending.title, html,
      '<button class="btn" id="pendingCancel">取消预览</button>' +
      '<button class="btn teal" id="pendingApply">确认应用到草稿</button>');
    $("pendingCancel").onclick = function () { closeModal(); state.pending = null; render(); };
    $("pendingApply").onclick = applyPending;
    renderBanners();
  }

  function applyPending() {
    if (!state.pending) return;
    var p = state.pending;
    state.pending = null; // 先清待确认标记，否则 mutate 的 pending 守卫会拦截本次应用
    mutate(p.kind === "split" ? "确认拆分子组" : "确认合并子组", function () {
      state.datasets[state.activeDatasetId] = clone(p.tentative);
    });
    closeModal();
    state.impact = {
      label: p.title,
      lines: [
        "子组范围已更新；装配阶段顺序与阅读小节分节均未改动。",
        "受影响模块：" + p.movedModules.map(esc).join("、") + "（可在两个视图中点编号互相定位）。"
      ]
    };
    save();
    render();
    toast("已应用：" + p.title);
  }

  /* =========================================================
   * 发布 / 历史 / 版本
   * ========================================================= */
  function publishVersion() {
    var note = prompt("给这个已发布版本起个说明：", "v" + (latestPublishedVersion() + 1) + " 于 " + now());
    if (note === null) return;
    var pubs = state.published[state.activeDatasetId];
    var rec = {
      version: pubs.length ? pubs[pubs.length - 1].version + 1 : 1,
      note: note || "未命名版本",
      time: now(),
      snapshot: clone(draft())
    };
    pubs.push(rec);
    state.viewMode = "published";
    state.viewVersion = rec.version;
    save();
    render();
    toast("已发布固定版本 v" + rec.version + "，草稿仍可继续修改");
  }

  function openHistoryModal() {
    var h = hist();
    var pubs = state.published[state.activeDatasetId];
    var pubHtml = pubs.map(function (p) {
      return '<div class="hist-item pub-item"><span class="chip chip-info">v' + p.version + "</span>" +
        '<span class="hlabel"><b>' + esc(p.note) + "</b></span>" +
        '<span class="htime">' + esc(p.time) + "</span>" +
        '<button class="btn small" data-pubview="' + p.version + '">固定版本预览</button></div>';
    }).join("");
    var histHtml = "";
    if (!h.stack.length) {
      histHtml = '<div class="empty-hint">当前数据集还没有草稿改动记录。</div>';
    } else {
      histHtml = '<div class="hist-item' + (h.ptr < 0 ? " current" : "") + '">' +
        '<span class="chip chip-ok">初始</span><span class="hlabel">样例初始草稿</span>' +
        '<button class="btn small" data-jump="-1"' + (h.ptr < 0 ? " disabled" : "") + ">回到这里</button></div>";
      h.stack.forEach(function (item, i) {
        histHtml += '<div class="hist-item' + (i === h.ptr ? " current" : "") + '">' +
          '<span class="chip">' + (i + 1) + "</span><span class='hlabel'>" + esc(item.label) + "</span>" +
          '<span class="htime">' + esc(item.time) + "</span>" +
          '<button class="btn small" data-jump="' + i + '"' + (i === h.ptr ? " disabled" : "") + ">回到这里</button></div>";
      });
    }
    openModal("历史/版本（两套独立）",
      '<div class="insp-section"><h4>已发布固定版本（只读，可随时切换核对）</h4>' + pubHtml + "</div>" +
      '<div class="insp-section"><h4>当前草稿的重排历史（撤销/重做/跳转）</h4>' + histHtml +
      '<div class="help-text">草稿历史与已发布版本各自独立：撤销草稿不会改动任何已发布版本；在已发布版本中做的核对也不触碰草稿。</div></div>',
      '<button class="btn" data-close="1">关闭</button>');
  }

  /* =========================================================
   * 导出：两个视图的实际顺序与各级小节
   * ========================================================= */
  function exportMarkdown() {
    var d = activeData();
    var ana = analyze(d);
    var nums = sectionNumbering(d);
    var L = [];
    L.push("# 模块说明核对导出");
    L.push("");
    var dsMeta = findById(window.SAMPLE_DATASETS, state.activeDatasetId);
    L.push("- 数据集：" + (dsMeta ? dsMeta.name : state.activeDatasetId));
    L.push("- 版本视角：" + (isReadonly() ? ("已发布固定版本 v" + state.viewVersion) : "当前草稿"));
    L.push("- 导出时间：" + now());
    L.push("- 问题计数：先讲后用 " + ana.issues.filter(function (i) { return i.sev === "error"; }).length +
      "，漏讲/漂移 " + ana.issues.filter(function (i) { return i.sev === "warning"; }).length +
      "，提示 " + ana.issues.filter(function (i) { return i.sev === "info"; }).length);
    L.push("");
    L.push("## 一、装配视图实际顺序（按组装阶段）");
    d.stages.forEach(function (st, si) {
      L.push("");
      L.push("### S" + (si + 1) + " " + st.name);
      st.moduleIds.forEach(function (mid, mi) {
        var g = groupOf(d, mid);
        L.push((mi + 1) + ". `" + mid + "` " + d.modules[mid].name +
          "（全局装配序 #" + ana.asmRank[mid] + "，子组：" + (g ? g.name : "未分组") + "）");
      });
    });
    L.push("");
    L.push("## 二、阅读视图实际顺序（按说明小节，含层级）");
    d.sections.forEach(function (sec) {
      var indent = "  ".repeat(sec.level - 1);
      var cross = sec.manual && sec.span ? " ［手工跨阶段 " +
        stageLabel(d, sec.span.startStageId) + "–" + stageLabel(d, sec.span.endStageId) + "］" : "";
      var actualStages = [];
      sec.moduleIds.forEach(function (mid) {
        var sid = ana.stageOfModule[mid];
        if (sid && actualStages.indexOf(sid) < 0) actualStages.push(sid);
      });
      actualStages.sort(function (a, b) { return ana.stageIndex[a] - ana.stageIndex[b]; });
      L.push("");
      L.push(indent + "- **" + nums[sec.id] + " " + sec.title + "**" + cross +
        "（实际涉及阶段：" + actualStages.map(function (s) { return stageLabel(d, s); }).join("、") + "）");
      L.push(indent + "  - 关联模块（阅读展开序）：" + sec.moduleIds.map(function (mid) {
        return "`" + mid + "`";
      }).join(" → "));
      if (sec.body) L.push(indent + "  - " + sec.body.replace(/\n/g, "\n" + indent + "    "));
    });
    L.push("");
    L.push("## 三、问题清单");
    if (!ana.issues.length) {
      L.push("");
      L.push("无问题：两套顺序完全一致。");
    } else {
      ana.issues.forEach(function (iss) {
        L.push("");
        L.push("- [" + iss.sev.toUpperCase() + "][" + iss.title + "] 位置 " + iss.loc + "：" + iss.desc);
      });
    }
    L.push("");
    L.push("## 四、模块对照总表（装配序 / 阅读序）");
    L.push("");
    L.push("| 模块 | 名称 | 装配阶段 | 装配全局序 | 阅读首次出现 | 所属小节 | 子组 |");
    L.push("|---|---|---|---|---|---|---|");
    ana.asmOrder.forEach(function (mid) {
      var owner = ana.readOwnerSection[mid] ? findById(d.sections, ana.readOwnerSection[mid]) : null;
      var g = groupOf(d, mid);
      L.push("| `" + mid + "` | " + d.modules[mid].name + " | " + stageLabel(d, ana.stageOfModule[mid]) +
        " | #" + ana.asmRank[mid] + " | " + ((mid in ana.readFirstIndex) ? ("#" + (ana.readFirstIndex[mid] + 1)) : "漏讲") +
        " | " + (owner ? nums[owner.id] + " " + owner.title : "—") + " | " + (g ? g.name : "未分组") + " |");
    });

    var blob = new Blob([L.join("\n")], { type: "text/markdown;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "dual-view-" + state.activeDatasetId + "-" + (isReadonly() ? "v" + state.viewVersion : "draft") + ".md";
    a.click();
    URL.revokeObjectURL(a.href);
    toast("已导出 Markdown：含两个视图的实际顺序、各级小节与问题清单");
  }

  function exportJSON() {
    var d = activeData();
    var nums = sectionNumbering(d);
    var ana = analyze(d);
    var payload = {
      dataset: state.activeDatasetId,
      viewMode: state.viewMode,
      viewVersion: isReadonly() ? state.viewVersion : null,
      exportedAt: now(),
      assemblyView: d.stages.map(function (st, si) {
        return { stageNo: si + 1, stageId: st.id, stageName: st.name, modules: st.moduleIds };
      }),
      readingView: d.sections.map(function (sec) {
        return {
          number: nums[sec.id], level: sec.level, title: sec.title,
          manual: !!sec.manual, declaredSpan: sec.span || null, moduleIds: sec.moduleIds,
          actualStageIds: sec.moduleIds.map(function (m) { return ana.stageOfModule[m]; })
            .filter(function (v, i, arr) { return v && arr.indexOf(v) === i; })
        };
      }),
      issues: ana.issues
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "dual-view-" + state.activeDatasetId + "-" + (isReadonly() ? "v" + state.viewVersion : "draft") + ".json";
    a.click();
    URL.revokeObjectURL(a.href);
    toast("已导出 JSON 结构化数据");
  }

  function openExportModal() {
    openModal("导出两个视图",
      '<div class="help-text">Markdown 适合人工核对（含实际顺序、各级小节缩进、问题清单、对照表）；JSON 适合给其他工具消费。</div>' +
      '<div class="form-row" style="margin-top:10px"><label>导出视角</label><div>' +
      (isReadonly() ? "已发布固定版本 v" + state.viewVersion : "当前草稿") + "</div></div>",
      '<button class="btn" data-close="1">取消</button>' +
      '<button class="btn" id="expJson">导出 JSON</button>' +
      '<button class="btn teal" id="expMd">导出 Markdown</button>');
    $("expMd").onclick = function () { closeModal(); exportMarkdown(); };
    $("expJson").onclick = function () { closeModal(); exportJSON(); };
  }

  /* =========================================================
   * 场景复现：挪动 + 拆分后的定位问题
   * ========================================================= */
  function openScenarioModal() {
    var d = activeData();
    var isLamp = state.activeDatasetId === "desk-lamp";
    var html =
      '<div class="help-text">下面的操作会在<b>当前草稿</b>上真实执行（可随时撤销），用来复现需求中的定位问题。</div>' +
      '<div class="hist-item" style="margin-top:10px;display:block">' +
      '<b>场景 A · 挪动跨阶段模块（' + (isLamp ? "m4 开关" : "本数据集首个电气模块") + "）</b>" +
      '<div class="help-text">把模块从原阶段移到最后一个装配阶段：手工跨阶段小节保留，但声明跨度与实际跨度不符（漂移），并产生先讲后用/提前讲解提示，影响横幅列出受影响小节。</div>' +
      '<button class="btn small primary" data-scene="move">执行场景 A</button></div>' +
      '<div class="hist-item" style="display:block">' +
      "<b>场景 B · 拆分子组</b>" +
      '<div class="help-text">把第一个子组拆出一个模块到新子组，弹出两个视图的范围变化预览，需手动确认才写入。</div>' +
      '<button class="btn small primary" data-scene="split">执行场景 B</button></div>' +
      '<div class="hist-item" style="display:block"><b>场景 C · 制造漏讲</b>' +
      '<div class="help-text">复制一个现有小节后清空其关联模块（或直接新建空小节），再把某个模块移出所有小节，核对面板出现「漏讲」并可点击定位。</div>' +
      '<button class="btn small primary" data-scene="missing">执行场景 C</button></div>';
    openModal("复现场景", html, '<button class="btn" data-close="1">关闭</button>');
  }

  function runScenario(kind) {
    closeModal();
    if (isReadonly()) { toast("请切回当前草稿再执行场景"); return; }
    var before = clone(draft());
    if (kind === "move") {
      var d0 = draft();
      var target = d0.stages[d0.stages.length - 1].id;
      var mid;
      if (state.activeDatasetId === "desk-lamp") mid = "m4";
      else {
        // 简单数据集：取第二个阶段的第一个模块
        mid = d0.stages[1] ? d0.stages[1].moduleIds[0] : d0.stages[0].moduleIds[0];
      }
      var label;
      mutate("场景A：挪动模块 " + mid, function () {
        var d = draft();
        var slot = findModuleSlot(d, mid);
        slot.stage.moduleIds.splice(slot.index, 1);
        findById(d.stages, target).moduleIds.push(mid);
        label = "场景A：把 " + mid + "「" + d.modules[mid].name + "」挪到 " + stageLabel(d, target);
      });
      buildImpact("asm", before, draft(), label);
      locateModule(mid, "read");
      toast("场景 A 已执行：查看核对面板的跨度漂移与先讲后用，可点撤销还原");
    } else if (kind === "split") {
      var d1 = draft();
      var g = d1.groups[0];
      var moveId = g.moduleIds[0];
      var newId = uid("g");
      var tentative = clone(d1);
      var tg = findById(tentative.groups, g.id);
      tg.moduleIds = tg.moduleIds.filter(function (m) { return m !== moveId; });
      tentative.groups.push({
        id: newId, name: g.name + "（场景拆分）",
        color: "#db2777", moduleIds: [moveId]
      });
      state.pending = {
        kind: "split", title: "场景B：拆分「" + g.name + "」",
        tentative: tentative, affectedGroups: [g.id, newId], movedModules: [moveId]
      };
      openPendingPreview();
      toast("场景 B 已生成预览：确认后才写入，取消则不留痕迹");
    } else if (kind === "missing") {
      var d2 = draft();
      // 找一个只出现一次的模块，把它从所有小节移除
      var counts = {};
      d2.sections.forEach(function (s) {
        s.moduleIds.forEach(function (m) { counts[m] = (counts[m] || 0) + 1; });
      });
      var victim = Object.keys(counts).find(function (m) { return counts[m] === 1; });
      if (!victim) victim = Object.keys(d2.modules)[0];
      var label2;
      mutate("场景C：制造漏讲", function () {
        var d = draft();
        d.sections.forEach(function (s) {
          s.moduleIds = s.moduleIds.filter(function (m) { return m !== victim; });
        });
        label2 = "场景C：把 " + victim + "「" + d.modules[victim].name + "」移出全部阅读小节";
      });
      buildImpact("read", before, draft(), label2);
      locateIssue(victim);
      toast("场景 C 已执行：核对面板出现「漏讲」，点击可定位到装配视图");
    }
  }

  function resetAll() {
    if (!confirm("复位会把当前数据集的草稿、历史、已发布版本全部恢复为样例初始状态，确定吗？")) return;
    var fresh = freshState();
    state.datasets = fresh.datasets;
    state.published = fresh.published;
    state.history = fresh.history;
    state.pending = null;
    state.impact = null;
    state.viewMode = "draft";
    state.viewVersion = 1;
    state.selectedModuleId = null;
    state.selectedSectionId = null;
    state.locate = null;
    state.groupFilter = "all";
    save();
    render();
    toast("已复位到样例初始状态");
  }

  /* ---------------- 弹窗 / toast ---------------- */
  function openModal(title, bodyHtml, footHtml) {
    $("modalTitle").textContent = title;
    $("modalBody").innerHTML = bodyHtml;
    $("modalFoot").innerHTML = footHtml || "";
    $("modalRoot").classList.remove("hidden");
  }
  function closeModal() { $("modalRoot").classList.add("hidden"); }

  var toastTimer = null;
  function toast(msg) {
    var t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add("hidden"); }, 3200);
  }

  /* ---------------- 拖拽（装配视图） ---------------- */
  var dragMid = null;
  function bindDragEvents() {
    var asmBody = $("asmBody");
    asmBody.addEventListener("dragstart", function (e) {
      var card = e.target.closest(".mcard");
      if (!card || isReadonly()) return;
      dragMid = card.dataset.mid;
      card.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      try { e.dataTransfer.setData("text/plain", dragMid); } catch (err) {}
    });
    asmBody.addEventListener("dragend", function () {
      dragMid = null;
      document.querySelectorAll(".mcard.dragging").forEach(function (c) { c.classList.remove("dragging"); });
      document.querySelectorAll(".stage-body.dragover").forEach(function (c) { c.classList.remove("dragover"); });
    });
    asmBody.addEventListener("dragover", function (e) {
      var sb = e.target.closest(".stage-body");
      if (!sb) return;
      e.preventDefault();
      document.querySelectorAll(".stage-body.dragover").forEach(function (c) {
        if (c !== sb) c.classList.remove("dragover");
      });
      sb.classList.add("dragover");
    });
    asmBody.addEventListener("drop", function (e) {
      var sb = e.target.closest(".stage-body");
      if (!sb || !dragMid) return;
      e.preventDefault();
      sb.classList.remove("dragover");
      var targetStage = sb.dataset.stage;
      var before = clone(draft());
      var d = draft();
      var slot = findModuleSlot(d, dragMid);
      var targetCard = e.target.closest(".mcard");
      var label;
      mutate("拖拽移动模块 " + dragMid, function () {
        var dd = draft();
        var sl = findModuleSlot(dd, dragMid);
        sl.stage.moduleIds.splice(sl.index, 1);
        var tStage = findById(dd.stages, targetStage);
        var insertAt = tStage.moduleIds.length;
        if (targetCard && targetCard.dataset.mid !== dragMid) {
          var ti = tStage.moduleIds.indexOf(targetCard.dataset.mid);
          if (ti >= 0) insertAt = ti;
        }
        tStage.moduleIds.splice(insertAt, 0, dragMid);
        label = "拖拽：把 " + dragMid + "「" + dd.modules[dragMid].name + "」放到 " + stageLabel(dd, targetStage);
      });
      buildImpact("asm", before, draft(), label);
      render();
    });
  }

  /* ---------------- 事件委托 ---------------- */
  function bindEvents() {
    bindDragEvents();

    $("datasetSelect").addEventListener("change", function (e) {
      state.activeDatasetId = e.target.value;
      state.viewMode = "draft";
      state.viewVersion = latestPublishedVersion();
      state.selectedModuleId = null;
      state.selectedSectionId = null;
      state.locate = null;
      state.pending = null;
      state.impact = null;
      state.groupFilter = "all";
      render();
    });

    $("versionSelect").addEventListener("change", function (e) {
      var v = e.target.value;
      if (v === "draft") {
        state.viewMode = "draft";
      } else {
        state.viewMode = "published";
        state.viewVersion = parseInt(v.replace("pub-", ""), 10);
      }
      state.selectedModuleId = null;
      state.selectedSectionId = null;
      state.locate = null;
      render();
    });

    $("btnPublish").addEventListener("click", publishVersion);
    $("btnUndo").addEventListener("click", undo);
    $("btnRedo").addEventListener("click", redo);
    $("btnHistory").addEventListener("click", openHistoryModal);
    $("btnScenario").addEventListener("click", openScenarioModal);
    $("btnExport").addEventListener("click", openExportModal);
    $("btnReset").addEventListener("click", resetAll);
    $("btnAddSection").addEventListener("click", function () { openSectionModal(null); });
    $("btnGroup").addEventListener("click", openGroupModal);

    $("btnToggleDock").addEventListener("click", function () {
      var body = $("issueBody");
      var hidden = body.classList.toggle("hidden");
      $("btnToggleDock").textContent = hidden ? "展开" : "收起";
    });

    // 弹窗关闭与内部按钮
    $("modalRoot").addEventListener("click", function (e) {
      // 关闭/取消/确认类按钮自己处理，冒泡到这里不再触发关闭，避免一次点击执行两条路径
      if (e.target.closest("[data-gact],[data-jump],[data-pubview],#pendingApply,#pendingCancel")) return;
      if (e.target.dataset.close === "1") closeModal();
      var gact = e.target.closest("[data-gact]");
      if (gact) {
        if (gact.dataset.gact === "split") previewSplit(gact.dataset.gid);
        else previewMerge(gact.dataset.gid);
        return;
      }
      var jmp = e.target.closest("[data-jump]");
      if (jmp) { jumpTo(parseInt(jmp.dataset.jump, 10)); closeModal(); return; }
      var pv = e.target.closest("[data-pubview]");
      if (pv) {
        state.viewMode = "published";
        state.viewVersion = parseInt(pv.dataset.pubview, 10);
        closeModal();
        render();
        return;
      }
      var scene = e.target.closest("[data-scene]");
      if (scene) runScenario(scene.dataset.scene);
    });

    // 顶部待确认横幅
    $("pendingBar").addEventListener("click", function (e) {
      var act = e.target.dataset.act;
      if (act === "apply-pending") applyPending();
      if (act === "cancel-pending") { state.pending = null; render(); }
    });

    // 装配视图
    $("asmBody").addEventListener("click", function (e) {
      var gfilter = e.target.closest("[data-gfilter]");
      if (gfilter) { state.groupFilter = gfilter.dataset.gfilter; renderAsm(); return; }
      var card = e.target.closest(".mcard");
      var btn = e.target.closest("[data-act]");
      if (btn) {
        var act = btn.dataset.act;
        var mid = btn.dataset.mid;
        if (act === "asm-up") moveModuleWithin(mid, -1);
        if (act === "asm-down") moveModuleWithin(mid, 1);
        if (act === "asm-move") openStageMoveModal(mid);
        return;
      }
      if (card) {
        state.selectedModuleId = card.dataset.mid;
        state.locate = { moduleId: card.dataset.mid, source: "asm" };
        render();
      }
    });

    // 阅读视图
    $("readBody").addEventListener("click", function (e) {
      var el = e.target.closest("[data-act]");
      if (!el) return;
      var act = el.dataset.act;
      if (act === "locate-mod") { locateModule(el.dataset.mid, "read"); return; }
      if (act === "sec-up") { moveSection(el.dataset.sid, -1); return; }
      if (act === "sec-down") { moveSection(el.dataset.sid, 1); return; }
      if (act === "sec-edit") { openSectionModal(el.dataset.sid); return; }
      if (act === "sec-del") { deleteSection(el.dataset.sid); return; }
      if (act === "locate-sec-asm") {
        var sec = findById(activeData().sections, el.dataset.sid);
        if (sec && sec.moduleIds.length) locateModule(sec.moduleIds[0], "read");
        return;
      }
      if (act === "sec-toggle") {
        var sid = el.dataset.sid;
        state.collapsed = state.collapsed || {};
        state.collapsed[sid] = !state.collapsed[sid];
        state.selectedSectionId = sid;
        renderRead();
      }
    });

    // 检视器与问题面板
    $("inspectorBody").addEventListener("click", function (e) {
      var el = e.target.closest("[data-act]");
      if (!el) return;
      if (el.dataset.act === "locate-mod") locateModule(el.dataset.mid, "read");
      if (el.dataset.act === "locate-sec") locateSection(el.dataset.sid, "asm");
    });
    $("issueBody").addEventListener("click", function (e) {
      var el = e.target.closest("[data-act='issue-loc']");
      if (el) locateIssue(el.dataset.loc);
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeModal();
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !isReadonly()) {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
      }
    });
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    if (!load()) state = freshState();
    state.viewMode = "draft";
    state.viewVersion = latestPublishedVersion();
    if (!state.collapsed) state.collapsed = {};
    bindEvents();
    render();
  }

  document.addEventListener("DOMContentLoaded", init);

  /* 仅用于无头测试：浏览器中没有该全局时为空操作 */
  if (typeof window.__DUAL_VIEW_TEST_HOOK__ !== "undefined") {
    window.__DUAL_VIEW_TEST_HOOK__ = {
      freshState: freshState, analyze: analyze, stageLabel: stageLabel,
      sectionNumbering: sectionNumbering, buildImpact: buildImpact,
      findModuleSlot: findModuleSlot, uid: uid
    };
  }
})();
