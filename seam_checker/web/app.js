"use strict";

const $ = (id) => document.getElementById(id);
const state = {
  session: null,
  report: null,
  cols: 3, rows: 3,
  tiles: [],
  isSquare: true,
  view: "marked",
  tokens: {},
  cutAxis: "v",
  corner: null,
};

function toast(msg, ms = 2600) {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => (t.hidden = true), ms);
}

async function api(path, body, method = "POST", isForm = false) {
  const headers = {};
  if (state.session) headers["X-Session-Id"] = state.session;
  let payload = body;
  if (!isForm) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body || {});
  }
  const res = await fetch(path, { method, headers, body: payload });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 ${res.status}`);
  return data;
}

// ----------------------------------------------------------- 分析与渲染

function currentSettings() {
  return {
    cols: state.cols, rows: state.rows,
    color_limit: +$("th-color").value,
    angle_limit: +$("th-angle").value,
    alpha_limit: +$("th-alpha").value,
    shift_x: +$("shift-x").value,
    shift_y: +$("shift-y").value,
    show_color: $("sw-color").checked,
    show_orientation: $("sw-orientation").checked,
    show_limited: $("sw-limited").checked,
    show_seams: $("sw-seams").checked,
  };
}

let analyzeTimer = null;
function scheduleAnalyze(ms = 150) {
  clearTimeout(analyzeTimer);
  analyzeTimer = setTimeout(runAnalyze, ms);
}

async function runAnalyze() {
  try {
    const data = await api("/api/analyze", currentSettings());
    applyAnalyze(data);
  } catch (e) {
    toast(e.message, 4000);
  }
}

function applyAnalyze(data) {
  state.report = data.report;
  state.cols = data.cols;
  state.rows = data.rows;
  state.isSquare = data.is_square;
  state.tiles = data.tile_tokens;
  state.tokens = { marked: data.marked_token, clean: data.clean_token };
  state.tileSize = data.tile_size;
  syncShiftRanges(data.tile_size);
  renderStage();
  renderCells(data.cells);
  renderFlags();
  renderCorners();
  renderSummary();
  $("square-note").textContent = state.isSquare
    ? "" : "非方形瓦片：90/270° 旋转已禁用";
}

function syncShiftRanges(size) {
  const [th, tw] = size;
  $("shift-x").max = tw - 1;
  $("shift-y").max = th - 1;
  $("shift-x-v").textContent = $("shift-x").value;
  $("shift-y-v").textContent = $("shift-y").value;
}

function renderStage() {
  const token = state.view === "marked"
    ? state.tokens.marked : state.tokens.clean;
  $("main-img").src = `/img/${token}?t=${Date.now()}`;
}

function renderSummary() {
  const s = state.report.summary;
  $("analysis-summary").textContent =
    `颜色 ${s.color_flags} 处 · 走向 ${s.orientation_flags} 处 · ` +
    `毛点 ${s.speckles} · 长段 ${s.long_runs} · 证据有限位置 ${s.limited_seam_positions}`;
}

// ----------------------------------------------------------- 逐块预览

function renderCells(cells) {
  const grid = $("cell-grid");
  grid.innerHTML = "";
  cells.forEach((cell, idx) => {
    const card = document.createElement("div");
    card.className = "cell";
    card.innerHTML = `
      <img src="/img/${state.tiles[idx]}?t=${Date.now()}" alt="瓦片 ${idx}">
      <div class="idx">#${idx} r${cell.rot * 90}°${cell.flip_h ? " 镜像" : ""}</div>
      <div class="ops">
        <button data-op="rot" title="逆时针旋转90°">↺</button>
        <button data-op="flip" title="水平镜像">⇋</button>
        <button data-op="reset" title="该块复原">⟲</button>
      </div>`;
    card.querySelector('[data-op=rot]').onclick = () =>
      updateCell(idx, { rot: (cell.rot + 1) % 4 });
    card.querySelector('[data-op=flip]').onclick = () =>
      updateCell(idx, { flip_h: !cell.flip_h });
    card.querySelector('[data-op=reset]').onclick = () =>
      updateCell(idx, { rot: 0, flip_h: false });
    if (!state.isSquare) {
      card.querySelector('[data-op=rot]').disabled = true;
      card.querySelector('[data-op=rot]').title = "非方形瓦片不能旋转";
    }
    grid.appendChild(card);
  });
  $("tile-count").textContent =
    `共 ${state.cols * state.rows} 块（${state.cols}×${state.rows}）`;
}

async function updateCell(idx, patch) {
  try {
    const data = await api("/api/cell", { index: idx, ...patch });
    applyAnalyze(data);
  } catch (e) {
    toast(e.message, 4000);
  }
}

// ----------------------------------------------------------- 疑点列表

const KIND_LABEL = { color: "颜色跳变", orientation: "走向不连续" };
const SHAPE_LABEL = { speckle: "单个毛点", short: "短段", long: "长段偏离" };

function renderFlags() {
  const box = $("flag-list");
  box.innerHTML = "";
  const flags = [...state.report.flags];
  const limited = collectLimited();
  if (!flags.length && !limited.length) {
    box.innerHTML = `<div class="hint">当前阈值下没有发现疑点。</div>`;
    return;
  }
  flags.forEach((f) => {
    const div = document.createElement("div");
    div.className = `flag-item ${f.kind}`;
    div.innerHTML = `
      <b>${KIND_LABEL[f.kind]}</b>
      <span class="tag ${f.shape}">${SHAPE_LABEL[f.shape]}</span>
      <div class="hint">${f.seam_kind === "v" ? "竖直接缝" : "水平接缝"} #${f.seam_index}
        ，位置 ${f.start}${f.end > f.start ? "–" + f.end : ""}
        ，长度 ${f.length}，峰值 ${f.peak}</div>`;
    box.appendChild(div);
  });
  limited.forEach((z) => {
    const div = document.createElement("div");
    div.className = "flag-item";
    div.innerHTML = `<b>证据有限</b>
      <span class="tag limited">${reasonLabel(z.reason)}</span>
      <div class="hint">${z.seam_kind === "v" ? "竖直接缝" : "水平接缝"} #${z.seam_index}
        ，位置 ${z.pos}${z.endpoint ? "（接缝端部）" : ""}</div>`;
    box.appendChild(div);
  });
}

function reasonLabel(r) {
  return { transparent: "两侧透明", "one-sided-alpha": "一侧透明",
           "flat-region": "平坦无走向", "sparse-cell": "较空块" }[r] || r;
}

function collectLimited() {
  const out = [];
  for (const rep of [...state.report.seams_v, ...state.report.seams_h]) {
    rep.limited.forEach((z) => out.push({
      ...z, seam_kind: rep.kind, seam_index: rep.index,
      endpoint: rep.endpoint_limited.some((e) => e.pos === z.pos),
    }));
    rep.sparse_cells.forEach((idx) => {
      if (!rep.limited.length) {
        out.push({ pos: 0, reason: "sparse-cell",
                   seam_kind: rep.kind, seam_index: rep.index,
                   endpoint: true });
      }
    });
  }
  return out;
}

// ----------------------------------------------------------- 角点对照

function renderCorners() {
  const picker = $("corner-picker");
  const corners = state.report.corners;
  if (!corners.length) {
    picker.innerHTML = `<span class="hint">当前平铺没有内部角点。</span>`;
    $("corner-detail").innerHTML = "";
    return;
  }
  picker.innerHTML = "";
  corners.forEach((c, i) => {
    const btn = document.createElement("button");
    btn.textContent = `角(${c.corner[0]},${c.corner[1]})`;
    if (state.corner === i) btn.classList.add("active");
    btn.onclick = () => { state.corner = i; renderCorners(); };
    picker.appendChild(btn);
  });
  if (state.corner === null || state.corner >= corners.length) {
    state.corner = 0;
  }
  renderCornerDetail(corners[state.corner]);
}

function renderCornerDetail(c) {
  const names = { tl: "左上", tr: "右上", bl: "左下", br: "右下" };
  const cellHtml = Object.entries(c.cells).map(([k, info]) => `
    <div class="corner-cell">
      <b>${names[k]}</b> · 块 #${info.cell_index}
      网格[${info.grid_position.join(",")}]
      旋转 ${info.rot * 90}°${info.flip_h ? " 镜像" : ""}<br>
      <span class="hint">原图坐标 (y=${info.source_point[0]}, x=${info.source_point[1]})
      采样窗 yx=${JSON.stringify(info.source_bbox)}</span>
    </div>`).join("");
  const v = c.vertical_seam, h = c.horizontal_seam;
  const seamScore = (s, limit) => {
    if (s.angle_mean === null) {
      return `<span class="hint">证据不足（透明/平坦，${s.samples} 个有效像素）</span>`;
    }
    const angleTag = s.over_angle_limit
      ? ` <span class="warn">走向超阈</span>`
      : ` <span class="ok">走向可接受</span>`;
    const colorTag = s.over_color_limit
      ? ` <span class="warn">颜色超阈</span>`
      : ` <span class="ok">颜色可接受</span>`;
    return `颜色距离 ${s.color_mean ?? "—"}${colorTag} · `
      + `走向夹角 ${s.angle_mean}°（阈 ${limit}°）${angleTag}`;
  };
  $("corner-detail").innerHTML = `
    ${cellHtml}
    <div class="corner-seam">
      <div class="box vbox"><b>竖接缝（左右相邻）</b><br>
        ${seamScore(v, +$("th-angle").value)}</div>
      <div class="box hbox"><b>横接缝（上下相邻）</b><br>
        ${seamScore(h, +$("th-angle").value)}</div>
    </div>
    <div class="hint">调整某块后同时观察这两栏：横接缝变好而竖接缝变差时会直接显示为一侧转绿、一侧转红。</div>`;
}

// ----------------------------------------------------------- 切边评分

async function runCuts() {
  try {
    const data = await api("/api/cuts", { axis: state.cutAxis });
    renderCuts(data);
  } catch (e) {
    toast(e.message, 4000);
  }
}

function renderCuts(data) {
  const box = $("cut-result");
  const axisLabel = data.axis === "v" ? "横向偏移" : "纵向偏移";
  const best = data.best.map((c) => cutRow(c, axisLabel, "最佳")).join("");
  const worst = data.worst.map((c) => cutRow(c, axisLabel, "可疑")).join("");
  box.innerHTML = `
    <div class="hint">综合分 = 颜色分/阈值 + 走向分/阈值，越低越好</div>
    <b>推荐换起点</b>${best}
    <b style="display:block;margin-top:6px">可疑切边（最差）</b>${worst}`;
  box.querySelectorAll(".cut-row").forEach((row) => {
    row.onclick = async () => {
      const off = +row.dataset.offset;
      if (data.axis === "v") {
        $("shift-x").value = off;
        $("shift-x-v").textContent = off;
      } else {
        $("shift-y").value = off;
        $("shift-y-v").textContent = off;
      }
      await runAnalyze();
      toast(`已把${axisLabel}换为 ${off}，并重新检查接缝`);
    };
  });
}

function cutRow(c, axisLabel, tag) {
  return `<div class="cut-row ${c.current ? "current" : ""} ${tag === "可疑" ? "bad" : ""}"
      data-offset="${c.offset}">
    <span>${tag} · ${axisLabel} ${c.offset}${c.current ? "（当前）" : ""}</span>
    <span>颜色 ${c.color_score} · 走向 ${c.orientation_score}° · 综合 ${c.combined}</span>
  </div>`;
}

// ----------------------------------------------------------- 对照页

async function runContrast() {
  try {
    const data = await api("/api/contrast", { size: +$("opt-size").value || 96 });
    const box = $("contrast-box");
    box.innerHTML = "";
    for (const [key, title] of [
      ["folded", "折向斜线：同色斜道接出去折向相反（走向标蓝）"],
      ["diagonal", "正确平铺对照：同参数斜纹无缝通过"]]) {
      const d = data[key];
      const card = document.createElement("div");
      card.className = "contrast-card";
      card.innerHTML = `
        <h4>${title}</h4>
        <img src="/img/${d.token}?t=${Date.now()}" alt="${title}">
        <div class="hint">走向疑点 ${d.summary.orientation_flags} 处 ·
          颜色疑点 ${d.summary.color_flags} 处 ·
          <a href="/img/${d.clean_token}" target="_blank">干净版新窗口打开</a></div>`;
      box.appendChild(card);
    }
  } catch (e) {
    toast(e.message, 4000);
  }
}

// ----------------------------------------------------------- 导出

async function exportImages() {
  try {
    const data = await api("/api/export", currentSettings());
    download(`/img/${data.marked_token}`, "seam_marked.png");
    download(`/img/${data.clean_token}`, "seam_clean.png");
    download(`/text/${data.report_token}`, "seam_report.json");
    toast("已导出标记版、干净版 PNG 和疑点 JSON");
  } catch (e) {
    toast(e.message, 4000);
  }
}

function download(url, name) {
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
}

// ----------------------------------------------------------- 会话与事件

async function loadBuiltin() {
  try {
    const body = {
      pattern: $("builtin-select").value,
      size: +$("opt-size").value || 96,
      transparent: $("opt-transparent").checked,
      noisy_edges: $("opt-noisy").checked,
    };
    const data = await api("/api/session/builtin", body);
    state.session = data.session;
    $("src-name").textContent = data.source_name;
    resetControls();
    applyAnalyze(data);
    runCuts();
  } catch (e) {
    toast(e.message, 4000);
  }
}

async function uploadFile(file) {
  try {
    const fd = new FormData();
    fd.append("file", file);
    const data = await api("/api/session/upload", fd, "POST", true);
    state.session = data.session;
    $("src-name").textContent = data.source_name;
    resetControls();
    applyAnalyze(data);
    runCuts();
  } catch (e) {
    toast(e.message, 4000);
  }
}

function resetControls() {
  $("shift-x").value = 0; $("shift-y").value = 0;
  $("shift-x-v").textContent = "0";
  $("shift-y-v").textContent = "0";
  state.corner = null;
  state.view = "marked";
  document.querySelectorAll(".tab").forEach((t) =>
    t.classList.toggle("active", t.dataset.view === "marked"));
}

function initGridSelectors() {
  const layouts = [];
  for (let c = 2; c <= 9; c++)
    for (let r = 2; r <= 9; r++)
      if (4 <= c * r && c * r <= 9) layouts.push([c, r]);
  const uniqCols = [...new Set(layouts.map(([c]) => c))];
  const uniqRows = [...new Set(layouts.map(([r]) => r))];
  $("sel-cols").innerHTML = uniqCols.map((c) =>
    `<option value="${c}" ${c === 3 ? "selected" : ""}>${c}</option>`).join("");
  $("sel-rows").innerHTML = uniqRows.map((r) =>
    `<option value="${r}" ${r === 3 ? "selected" : ""}>${r}</option>`).join("");
}

function bind() {
  $("btn-load-builtin").onclick = loadBuiltin;
  $("file-input").onchange = (e) => {
    if (e.target.files[0]) uploadFile(e.target.files[0]);
  };
  $("sel-cols").onchange = () => {
    state.cols = +$("sel-cols").value;
    if (!validLayout()) {
      toast("块数需在 4 至 9 之间，已自动调整行/列", 3200);
      adjustLayout();
    }
    runAnalyze();
  };
  $("sel-rows").onchange = () => {
    state.rows = +$("sel-rows").value;
    if (!validLayout()) {
      toast("块数需在 4 至 9 之间，已自动调整行/列", 3200);
      adjustLayout();
    }
    runAnalyze();
  };
  ["sw-color", "sw-orientation", "sw-limited", "sw-seams"].forEach((id) =>
    $(id).onchange = scheduleAnalyze);
  for (const [id, out] of [
    ["th-color", "th-color-v"], ["th-angle", "th-angle-v"],
    ["th-alpha", "th-alpha-v"]]) {
    $(id).oninput = () => { $(out).textContent = $(id).value; };
    $(id).onchange = runAnalyze;
  }
  for (const [id, out] of [["shift-x", "shift-x-v"],
                           ["shift-y", "shift-y-v"]]) {
    $(id).oninput = () => { $(out).textContent = $(id).value; };
    $(id).onchange = runAnalyze;
  }
  $("btn-shift-reset").onclick = () => {
    $("shift-x").value = 0; $("shift-y").value = 0;
    $("shift-x-v").textContent = "0";
    $("shift-y-v").textContent = "0";
    runAnalyze();
  };
  document.querySelectorAll('input[name=cut-axis]').forEach((r) =>
    r.onchange = () => { state.cutAxis = r.value; runCuts(); });
  $("btn-cuts").onclick = runCuts;
  $("btn-reset-cells").onclick = async () => {
    try {
      const data = await api("/api/cell",
        { index: 0, reset_all: true });
      applyAnalyze(data);
      toast("所有瓦片已复原");
    } catch (e) { toast(e.message, 4000); }
  };
  document.querySelectorAll(".tab").forEach((tab) =>
    tab.onclick = () => {
      state.view = tab.dataset.view;
      document.querySelectorAll(".tab").forEach((t) =>
        t.classList.toggle("active", t === tab));
      renderStage();
    });
  $("btn-contrast").onclick = runContrast;
  $("btn-export-marked").onclick = exportImages;
  $("btn-export-clean").onclick = exportImages;
  $("btn-export-json").onclick = exportImages;
}

function validLayout() {
  const n = state.cols * state.rows;
  return n >= 4 && n <= 9;
}

function adjustLayout() {
  // 优先保持列数，找一个使块数落在 4..9 的行数
  for (let r = 2; r <= 9; r++) {
    if (4 <= state.cols * r && state.cols * r <= 9) {
      state.rows = r;
      $("sel-rows").value = r;
      return;
    }
  }
  state.cols = 3; state.rows = 3;
  $("sel-cols").value = 3; $("sel-rows").value = 3;
}

initGridSelectors();
bind();
loadBuiltin();
