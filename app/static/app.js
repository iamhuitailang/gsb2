// 小样复称补录台账 —— 纯原生 JS, 无构建步骤。
"use strict";

const state = {
  samples: [],
  selected: null,
  showInternal: false,
  banner: null,
};

const STATUS_LABEL = {
  pending: "待确认",
  confirmed: "当前有效",
  superseded: "已被取代",
  withdrawn: "已撤回",
  rejected: "已驳回",
  sealed: "已封存",
};

const $ = (sel) => document.querySelector(sel);

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined && v !== false) node.setAttribute(k, v);
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || `HTTP ${res.status}`);
    err.code = data.error;
    err.detail = data.detail;
    err.status = res.status;
    throw err;
  }
  return data;
}

function fmtTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return d.toLocaleString("zh-CN", { hour12: false });
}

function setBanner(kind, text) {
  state.banner = text ? { kind, text } : null;
  renderBanner();
}

function renderBanner() {
  const host = $("#banner");
  if (!host) return;
  host.innerHTML = "";
  if (!state.banner) return;
  host.append(el("div", { class: `banner ${state.banner.kind}`, text: state.banner.text }));
}

async function loadSamples() {
  const data = await api("GET", "/api/samples");
  state.samples = data.samples;
  if (!state.selected && state.samples.length) state.selected = state.samples[0].code;
  renderSamples();
}

function renderSamples() {
  const nav = $("#samples");
  nav.innerHTML = "";
  for (const s of state.samples) {
    const eff = s.effective_value_g === null ? "待录入" : `${s.effective_value_g.toFixed(3)} g`;
    const card = el("button", {
      class: `sample-card${s.code === state.selected ? " active" : ""}`,
      onclick: () => selectSample(s.code),
    }, [
      el("div", { class: "code", text: s.code }),
      el("div", { class: "name", text: s.name }),
      el("div", { class: "eff", text: eff }),
      s.pending ? el("div", { class: "tag pending", text: `待确认 ${s.pending}` }) : null,
    ]);
    nav.append(card);
  }
}

async function selectSample(code) {
  state.selected = code;
  renderSamples();
  await refreshDetail();
}

async function refreshDetail() {
  if (!state.selected) return;
  const code = encodeURIComponent(state.selected);
  try {
    const pub = await api("GET", `/api/samples/${code}/public`);
    let full = null;
    if (state.showInternal) full = await api("GET", `/api/samples/${code}/full`);
    renderDetail(pub, full);
  } catch (err) {
    setBanner("error", err.message);
  }
}

function statusTag(status) {
  return el("span", { class: `tag ${status}`, text: STATUS_LABEL[status] || status });
}

function renderDetail(pub, full) {
  const host = $("#detail");
  host.className = "";
  host.innerHTML = "";
  host.append(el("div", { id: "banner" }));

  // 当前有效值
  const eff = pub.effective;
  const effBox = el("div", { class: "section" }, [
    el("h2", { text: "当前有效值" }, [el("span", { class: "hint", text: "公开查询口径" })]),
  ]);
  if (eff) {
    effBox.append(el("div", { class: "effective" }, [
      field("称重", el("span", { class: "v big", text: `${eff.value_g.toFixed(3)} g` })),
      field("测量时间", el("span", { class: "v", text: fmtTime(eff.measured_at) })),
      field("更改原因", el("span", { class: "v", text: eff.reason || "原始称重" })),
      field("记录", el("span", { class: "v mono", text: `#${eff.record_id} · ${eff.kind === "original" ? "原始" : "补录"}` })),
      field("确认时间", el("span", { class: "v", text: fmtTime(eff.confirmed_at) })),
      eff.revision_of
        ? field("相对原始", el("span", { class: "v mono", text: `${signed(eff.revision_of.delta_g)} g` }))
        : null,
    ]));
  } else {
    effBox.append(el("p", { text: "尚无有效称重。" }));
  }
  host.append(effBox);

  // 已确认历史(公开)
  const hist = el("div", { class: "section" }, [
    el("h2", { text: "已确认历史" }, [el("span", { class: "hint", text: "只含已确认记录" })]),
  ]);
  if (pub.history.length) {
    hist.append(recordTable(pub.history, { public: true }));
  } else {
    hist.append(el("p", { text: "暂无。" }));
  }
  host.append(hist);

  // 内部视图
  if (full) {
    const pending = full.records.filter((r) => r.status === "pending");
    const closed = full.records.filter((r) => ["withdrawn", "rejected", "sealed"].includes(r.status));
    const effRecord = full.records.find((r) => r.record_id === full.effective_record_id);

    const box = el("div", { class: "section" }, [
      el("h2", { text: "补录与留档" }, [
        el("span", { class: "hint", text: `共 ${full.records.length} 条记录` }),
      ]),
    ]);
    const actions = el("div", { class: "actions", style: "margin-bottom:.7rem" });
    actions.append(el("button", {
      text: "发起补录",
      disabled: !effRecord || !!full.sample.sealed_at,
      onclick: () => openSupplementDialog(effRecord),
    }));
    box.append(actions);
    box.append(recordTable(full.records, { public: false }));
    host.append(box);

    if (pending.length) {
      host.append(el("p", { class: "hint", text: `${pending.length} 条待确认记录不会出现在公开查询中, 确认后才生效。` }));
    }
    if (closed.length) {
      host.append(el("p", { class: "hint", text: `${closed.length} 条已撤回/已驳回/已封存记录仅此处可见。` }));
    }
  }
  renderBanner();
}

function field(label, valueNode) {
  return el("div", {}, [el("div", { class: "k", text: label }), el("div", {}, [valueNode])]);
}

function signed(n) {
  if (n === null || n === undefined) return "—";
  return (n >= 0 ? "+" : "") + n.toFixed(3);
}

function recordTable(records, { public: isPublic }) {
  const table = el("table");
  const head = el("tr", {}, [
    el("th", { text: "记录" }),
    el("th", { text: "称重" }),
    el("th", { text: "测量时间" }),
    el("th", { text: "更改原因" }),
    el("th", { text: "操作人" }),
    el("th", { text: "状态" }),
    el("th", { text: "确认时间" }),
    el("th", { text: "" }),
  ]);
  table.append(el("thead", {}, [head]));
  const body = el("tbody");
  for (const r of records) {
    const status = r.status || (r.current ? "confirmed" : "superseded");
    const actions = el("td", { class: "row-actions" });
    if (!isPublic && status === "pending") {
      actions.append(el("button", {
        text: "确认",
        onclick: () => confirmRecord(r.record_id),
      }));
      actions.append(el("button", {
        class: "danger",
        text: "撤回",
        onclick: () => withdrawRecord(r.record_id),
      }));
    }
    const tr = el("tr", { class: status === "confirmed" || r.current ? "current" : "" }, [
      el("td", { class: "mono", text: `#${r.record_id}${r.kind === "supplement" ? " 补" : " 原"}` }),
      el("td", { class: "num", text: `${Number(r.value_g).toFixed(3)} g` }),
      el("td", { text: fmtTime(r.measured_at) }),
      el("td", { text: r.reason || "原始称重" }),
      el("td", { text: r.operator || "—" }),
      el("td", {}, [statusTag(status)]),
      el("td", { text: fmtTime(r.confirmed_at) }),
      actions,
    ]);
    body.append(tr);
  }
  table.append(body);
  return table;
}

async function confirmRecord(recordId) {
  const requestId = `ui-confirm-${recordId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    const body = await api("POST", `/api/records/${recordId}/confirm`, {
      operator: "当班复核", request_id: requestId,
    });
    setBanner("ok", body.duplicate
      ? `记录 #${recordId} 已于此前确认(请求编号重复, 未新增记录)`
      : `记录 #${recordId} 已确认, 成为当前有效值`);
    await Promise.all([loadSamples(), refreshDetail()]);
  } catch (err) {
    if (err.code === "CHAIN_STALE" || err.code === "SUPERSEDED_BY_RACE") {
      setBanner("error", `记录 #${recordId} 未能生效: ${err.message}`);
    } else {
      setBanner("error", err.message);
    }
    await Promise.all([loadSamples(), refreshDetail()]);
  }
}

async function withdrawRecord(recordId) {
  try {
    await api("POST", `/api/records/${recordId}/withdraw`, { operator: "当班复核" });
    setBanner("ok", `记录 #${recordId} 已撤回, 其它记录不受影响`);
    await Promise.all([loadSamples(), refreshDetail()]);
  } catch (err) {
    setBanner("error", err.message);
  }
}

// -- 补录对话框 -------------------------------------------------------
function openSupplementDialog(effRecord) {
  const dialog = $("#supplement-dialog");
  if (!dialog) return;
  const form = dialog.querySelector("form");
  form.reset();
  dialog.querySelector(".context").textContent =
    `修订记录 #${effRecord.record_id} · 当前 ${Number(effRecord.value_g).toFixed(3)} g`;
  dialog.dataset.target = effRecord.record_id;
  dialog.querySelector(".err").textContent = "";
  dialog.showModal();
}

function setupDialog() {
  const dialog = $("#supplement-dialog");
  if (!dialog) return;
  const form = dialog.querySelector("form");
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const target = Number(dialog.dataset.target);
    const fd = new FormData(form);
    const payload = {
      revises_record_id: target,
      value_g: Number(fd.get("value_g")),
      measured_at: new Date(fd.get("measured_at")).toISOString(),
      reason: String(fd.get("reason") || "").trim(),
      operator: String(fd.get("operator") || "").trim(),
      request_id: `ui-supp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    };
    try {
      const body = await api("POST", `/api/samples/${encodeURIComponent(state.selected)}/supplements`, payload);
      dialog.close();
      setBanner("ok", `补录 #${body.record_id} 已登记, 待确认后才成为当前有效值`);
      await refreshDetail();
    } catch (err) {
      dialog.querySelector(".err").textContent = err.message;
    }
  });
}

// -- 启动 -------------------------------------------------------------
async function main() {
  $("#btn-reset").addEventListener("click", async () => {
    if (!confirm("将清空所有记录并恢复固定样例, 确定?")) return;
    await api("POST", "/api/admin/reset", {});
    state.selected = null;
    setBanner("ok", "已恢复固定样例");
    await loadSamples();
    await refreshDetail();
  });
  $("#show-internal").addEventListener("change", async (ev) => {
    state.showInternal = ev.target.checked;
    await refreshDetail();
  });
  setupDialog();
  try {
    await loadSamples();
    await refreshDetail();
  } catch (err) {
    setBanner("error", `无法连接服务: ${err.message}`);
  }
}

document.addEventListener("DOMContentLoaded", main);
