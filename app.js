// app.js — 页面状态、SVG 渲染与交互
import {
  validateProfile, cloneProfile, flatVolume, totalVolume, levelForVolume,
  tiltedLevelForVolume, maxTiltedCapacity,
  roundToTol,
} from "./geometry.js";

/* ---------------- 状态 ---------------- */
const state = {
  profile: [
    { z: 0, r: 0.8 }, { z: 0.6, r: 0.8 }, { z: 2.0, r: 1.6 },
    { z: 5.0, r: 2.2 }, { z: 6.0, r: 2.6 },
  ],
  trial: null,            // 试改中的轮廓副本
  volumeText: "20",
  tolerance: 0.01,
  angle: 0,               // 非负度数
  direction: 0,           // -1 左倾, 0 平放, 1 右倾
};

const EXAMPLES = {
  cylinder: {
    profile: [{ z: 0, r: 2 }, { z: 6, r: 2 }],
    volumeText: "12π", angle: 0, direction: 0,
  },
  narrow: {
    profile: [
      { z: 0, r: 0.8 }, { z: 0.6, r: 0.8 }, { z: 2.0, r: 1.6 },
      { z: 5.0, r: 2.2 }, { z: 6.0, r: 2.6 },
    ],
    volumeText: "20", angle: 0, direction: 0,
  },
  tilt45: {
    profile: [{ z: 0, r: 2 }, { z: 6, r: 2 }],
    volumeText: "24π", angle: 45, direction: 1,
  },
};

/* 解析体积输入: 数值, 或 系数×π (12π / 12pi / 12*pi / π) */
function parseVolume(text) {
  const t = text.trim().toLowerCase().replace(/\s+/g, "");
  if (!t) return { ok: false };
  if (t.includes("pi") || t.includes("π")) {
    const m = t.replace("π", "pi").match(/^(-?\d*\.?\d*)?(?:\*?)pi$/);
    if (!m) return { ok: false };
    const coef = m[1] === "" || m[1] === undefined ? 1 : Number(m[1]);
    if (!isFinite(coef)) return { ok: false };
    return { ok: true, value: coef * Math.PI };
  }
  const v = Number(t);
  if (!isFinite(v) || v < 0) return { ok: false };
  return { ok: true, value: v };
}

const fmt = (x, tol) => roundToTol(x, tol).toLocaleString("zh-CN", { maximumFractionDigits: 8 });
const fmtPi = (x, tol) => `${fmt(x / Math.PI, tol)}π`;

/* ---------------- 几何求解(每个视图共用) ---------------- */
function solve(points, target, angleDeg, direction) {
  const cap = totalVolume(points);
  const signedAngle = angleDeg * direction;
  const tilted = Math.abs(signedAngle) > 1e-9;
  if (!tilted) {
    const level = levelForVolume(points, target);
    const retained = flatVolume(points, level);
    const overflow = Math.max(0, target - cap);
    return {
      tilted: false, level, cap, retained, overflow,
      capped: target > cap + 1e-12,
    };
  }
  const res = tiltedLevelForVolume(points, angleDeg, target);
  return {
    tilted: true,
    level: res.level,                 // 液面世界高度
    cap,
    retained: res.retained,
    overflow: res.spilled,
    capped: res.capped,
    signedAngle,
  };
}

/* ---------------- SVG/HTML 渲染 ---------------- */
const SVG_NS = "http://www.w3.org/2000/svg";
// SVG 元素必须在 SVG 命名空间下创建; 普通 HTML 元素用 createElement
const SVG_TAGS = new Set(["g", "defs", "clipPath", "path", "rect", "line", "circle", "text", "svg", "tspan"]);
function el(name, attrs = {}, parent) {
  const node = SVG_TAGS.has(name)
    ? document.createElementNS(SVG_NS, name)
    : document.createElement(name);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "textContent") node.textContent = v;
    else node.setAttribute(k, v);
  }
  if (parent) parent.appendChild(node);
  return node;
}

// 局部坐标 (x,z) -> 世界坐标
function toWorld(x, z, signedAngleDeg) {
  const t = signedAngleDeg * Math.PI / 180;
  return { X: x * Math.cos(t) + z * Math.sin(t), Z: -x * Math.sin(t) + z * Math.cos(t) };
}

// 杯体所有顶点中最低的世界高度(用于液体填充下界)
function minZWorld(points, signedAngleDeg) {
  let m = Infinity;
  for (const p of points) {
    for (const x of [-p.r, p.r]) m = Math.min(m, toWorld(x, p.z, signedAngleDeg).Z);
  }
  return m;
}

function makeViewScale(profiles, signedAngleDeg) {
  let minX = 0, maxX = 0, maxZ = 0, minZ = 0;
  for (const pts of profiles) {
    for (const p of pts) {
      for (const x of [-p.r, p.r]) {
        const w = toWorld(x, p.z, signedAngleDeg);
        minX = Math.min(minX, w.X); maxX = Math.max(maxX, w.X);
        minZ = Math.min(minZ, w.Z); maxZ = Math.max(maxZ, w.Z);
      }
    }
  }
  // 四周留余量, 给标签和旋转后探出的杯底/杯口留白
  const padX = (maxX - minX) * 0.08 + 4;
  const padZ = (maxZ - minZ) * 0.08 + 4;
  minX -= padX; maxX += padX; minZ -= padZ; maxZ += padZ;
  const W = 480, H = 440;
  const ML = 24, MR = 118, MT = 30, MB = 24; // 右侧预留刻线文字空间
  const sx = (W - ML - MR) / Math.max(1e-9, maxX - minX);
  const sy = (H - MT - MB) / Math.max(1e-9, maxZ - minZ);
  const s = Math.min(sx, sy);
  // 世界 (X,Z) -> 屏幕 (x,y); 让世界包围盒在可用绘图区内居中
  const ox = ML + ((W - ML - MR) - s * (maxX - minX)) / 2 - s * minX;
  const oy = MT + ((H - MT - MB) + s * (maxZ + minZ)) / 2;
  return {
    W, H, ox, oy,
    xy: (X, Z) => [ox + s * X, oy - s * Z],
    s,
  };
}

function drawCup(svg, points, scale, signedAngleDeg, opts) {
  const { xy, s } = scale;
  const group = el("g", {}, svg);

  // 杯体空腔多边形(世界坐标)
  const poly = [];
  for (let i = 0; i < points.length; i++) {
    poly.push(toWorld(-points[i].r, points[i].z, signedAngleDeg));
  }
  for (let i = points.length - 1; i >= 0; i--) {
    poly.push(toWorld(points[i].r, points[i].z, signedAngleDeg));
  }
  const d = poly.map((p, i) => {
    const [sx2, sy2] = xy(p.X, p.Z);
    return `${i === 0 ? "M" : "L"}${sx2.toFixed(2)},${sy2.toFixed(2)}`;
  }).join("") + "Z";

  // 液体填充
  const sol = opts.solution;
  if (sol.retained > 1e-10) {
    const clipId = opts.clipId;
    const defs = el("defs", {}, group);
    el("clipPath", { id: clipId }, defs).appendChild(el("path", { d }));
    // 液面下界取一个足够低的世界高度, 矩形覆盖整个 SVG, 用杯腔裁剪
    const zLow = minZWorld(points, signedAngleDeg) - 2;
    const zTop = sol.tilted ? sol.level + 2 : sol.level;
    const [, yTop] = xy(0, zTop);
    const [, yLow] = xy(0, zLow);
    el("rect", {
      x: 0, y: Math.min(yTop, yLow),
      width: scale.W, height: Math.abs(yLow - yTop),
      fill: opts.liquidFill, "clip-path": `url(#${clipId})`,
    }, group);
  }

  // 杯壁(内联 style 优先于 .wall 类, 使试改杯型能用橙色区分)
  const wallAttrs = { d, class: "wall" };
  if (opts.stroke) wallAttrs.style = `stroke:${opts.stroke}`;
  el("path", wallAttrs, group);
  // 杯口连线
  const top = points[points.length - 1];
  const a = toWorld(-top.r, top.z, signedAngleDeg);
  const b = toWorld(top.r, top.z, signedAngleDeg);
  el("line", {
    x1: xy(a.X, a.Z)[0], y1: xy(a.X, a.Z)[1],
    x2: xy(b.X, b.Z)[0], y2: xy(b.X, b.Z)[1],
    class: "rim-line",
  }, group);

  // 液面线
  if (sol.tilted) {
    drawTiltedSurface(group, points, sol.level, signedAngleDeg, scale, opts);
  } else if (sol.level > points[0].z + 1e-9) {
    drawFlatSurface(group, points, sol.level, scale, opts);
  }

  // 平放: 容量参考刻线 1/4, 1/2, 3/4, 满杯
  if (!sol.tilted) {
    drawTicks(group, points, scale, opts);
  } else {
    // 倾斜: 标出杯口低点
    const low = signedAngleDeg > 0 ? toWorld(-top.r, top.z, signedAngleDeg) : toWorld(top.r, top.z, signedAngleDeg);
    const [lx, ly] = xy(low.X, low.Z);
    el("circle", { cx: lx, cy: ly, r: 3.5, class: "rim-dot" }, group);
    const label = el("text", { x: lx, y: ly - 8, "text-anchor": "middle", class: "svg-label warn" }, group);
    label.textContent = "杯口低点(溢流口)";
  }

  // 点选辅助
  attachPicker(svg, points, scale, signedAngleDeg, opts);
  return group;
}

function drawFlatSurface(group, points, level, scale, opts) {
  const { xy } = scale;
  const rL = radiusAtLocal(points, level);
  const p1 = toWorld(-rL, level, 0), p2 = toWorld(rL, level, 0);
  const [x1, y1] = xy(p1.X, p1.Z);
  const [x2, y2] = xy(p2.X, p2.Z);
  el("line", { x1, y1, x2, y2, class: `level-line${opts.trial ? " trial" : ""}` }, group);
  // 液位标签放液面线内部左上, 与右侧刻线标签错开避免重叠
  const label = el("text", {
    x: x1 + 8, y: y1 - 7, "text-anchor": "start", class: "svg-label strong",
  }, group);
  label.textContent = `液位 z=${opts.fmt(level)}`;
}

function drawTiltedSurface(group, points, L, signedAngleDeg, scale, opts) {
  const { xy } = scale;
  // 液面 Z=L 与杯壁左右两条世界折线的交点
  const hits = surfaceIntersections(points, L, signedAngleDeg);
  if (hits.length >= 2) {
    const [pA, pB] = [hits[0], hits[hits.length - 1]];
    const [xa, ya] = xy(pA.X, L);
    const [xb, yb] = xy(pB.X, L);
    el("line", { x1: xa, y1: ya, x2: xb, y2: yb, class: `level-line${opts.trial ? " trial" : ""}` }, group);
    // 标签放液面线上方居中, 不越过右边界
    const label = el("text", {
      x: (xa + xb) / 2, y: Math.min(ya, yb) - 8, "text-anchor": "middle", class: "svg-label strong",
    }, group);
    label.textContent = `水平液面 · 世界高 ${opts.fmt(L)}`;
  }
}

// 液面 Z=L 与左右杯壁(世界坐标折线)的交点
function surfaceIntersections(points, L, signedAngleDeg) {
  const sides = [
    points.map((p) => toWorld(-p.r, p.z, signedAngleDeg)),
    points.map((p) => toWorld(p.r, p.z, signedAngleDeg)),
  ];
  const hits = [];
  for (const side of sides) {
    for (let i = 0; i < side.length - 1; i++) {
      const a = side[i], b = side[i + 1];
      if ((a.Z - L) * (b.Z - L) <= 0 && Math.abs(b.Z - a.Z) > 1e-12) {
        const t = (L - a.Z) / (b.Z - a.Z);
        hits.push({ X: a.X + t * (b.X - a.X), Z: L });
      }
    }
  }
  hits.sort((a, b) => a.X - b.X);
  return hits;
}

function radiusAtLocal(points, z) {
  if (z <= points[0].z) return points[0].r;
  if (z >= points[points.length - 1].z) return points[points.length - 1].r;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    if (z >= a.z && z <= b.z) {
      return a.r + (b.r - a.r) * ((z - a.z) / (b.z - a.z));
    }
  }
  return points[points.length - 1].r;
}

function drawTicks(group, points, scale, opts) {
  const { xy } = scale;
  const cap = totalVolume(points);
  const rows = [0.25, 0.5, 0.75, 1].map((f) => {
    const v = cap * f;
    const z = levelForVolume(points, v);
    return { f, v, z };
  });
  for (const row of rows) {
    const r = radiusAtLocal(points, row.z);
    const [x1, y1] = xy(-r, row.z);
    const [x2, y2] = xy(r, row.z);
    el("line", { x1, y1, x2, y2, class: "tick-line" }, group);
    const t = el("text", { x: x2 + 6, y: y2 + 4, class: "svg-label" }, group);
    t.textContent = `${Math.round(row.f * 100)}% · z=${opts.fmt(row.z)}`;
  }
}

// 图上点选: 平放 -> 局部高度读容量; 倾斜 -> 提示读水平液面
function attachPicker(svg, points, scale, signedAngleDeg, opts) {
  const { xy, s } = scale;
  const hover = el("line", { class: "hover-line", visibility: "hidden" }, svg);
  const hoverText = el("text", { class: "svg-label", visibility: "hidden" }, svg);

  function eventToWorld(evt) {
    const rect = svg.getBoundingClientRect();
    const px = ((evt.clientX - rect.left) / rect.width) * scale.W;
    const py = ((evt.clientY - rect.top) / rect.height) * scale.H;
    const X = (px - scale.ox) / s;
    const Zw = (scale.oy - py) / s;
    return { X, Z: Zw };
  }

  const overlay = el("rect", {
    x: 0, y: 0, width: scale.W, height: scale.H, class: "pick-overlay",
  }, svg);

  overlay.addEventListener("mousemove", (evt) => {
    const w = eventToWorld(evt);
    if (signedAngleDeg !== 0) {
      hover.setAttribute("visibility", "hidden");
      hoverText.setAttribute("visibility", "hidden");
      return;
    }
    const z = Math.max(points[0].z, Math.min(points[points.length - 1].z, w.Z));
    const r = radiusAtLocal(points, z);
    const [x1, y1] = xy(-r, z), [x2] = xy(r, z);
    hover.setAttribute("x1", x1); hover.setAttribute("y1", y1);
    hover.setAttribute("x2", x2); hover.setAttribute("y2", y1);
    hover.setAttribute("visibility", "visible");
    const v = flatVolume(points, z);
    hoverText.setAttribute("x", x2 + 6);
    hoverText.setAttribute("y", y1 - 6);
    hoverText.setAttribute("visibility", "visible");
    hoverText.textContent = `点选: z=${opts.fmt(z)} → ${opts.fmt(v)} (${opts.fmtPi(v)})`;
  });
  overlay.addEventListener("mouseleave", () => {
    hover.setAttribute("visibility", "hidden");
    hoverText.setAttribute("visibility", "hidden");
  });
  overlay.addEventListener("click", (evt) => {
    if (signedAngleDeg !== 0) return;
    const w = eventToWorld(evt);
    const z = Math.max(points[0].z, Math.min(points[points.length - 1].z, w.Z));
    const v = flatVolume(points, z);
    state.volumeText = opts.fmt(v);
    document.getElementById("volInput").value = state.volumeText;
    render();
  });
}

/* ---------------- 读数面板 ---------------- */
function buildReadouts(points, sol, tol, trial) {
  const lines = [];
  const add = (k, v, cls = "") => lines.push({ k, v, cls });
  add("满杯总容量", `${fmt(sol.cap, tol)} (${fmtPi(sol.cap, tol)})`);
  if (!sol.tilted) {
    add("当前液位刻线高 z", fmt(sol.level, tol));
    add("杯内已装量", `${fmt(sol.retained, tol)} (${fmtPi(sol.retained, tol)})`);
    if (sol.capped) {
      add("超过杯口的量", `${fmt(sol.overflow, tol)} (${fmtPi(sol.overflow, tol)})`, "spill");
    } else {
      add("还可再装", `${fmt(Math.max(0, sol.cap - sol.retained), tol)}`, "ok");
    }
  } else {
    add("液面世界高度", fmt(sol.level, tol));
    add("该倾角下最多留存", `${fmt(maxTiltedCapacity(points, Math.abs(sol.signedAngle)), tol)} (${fmtPi(maxTiltedCapacity(points, Math.abs(sol.signedAngle)), tol)})`);
    add("杯内已装/留存", `${fmt(sol.retained, tol)} (${fmtPi(sol.retained, tol)})`, sol.capped ? "spill" : "ok");
    if (sol.capped) {
      add("溢出量", `${fmt(sol.overflow, tol)} (${fmtPi(sol.overflow, tol)})`, "spill");
    }
    const rightLevel = levelForVolume(points, sol.retained);
    add("若此刻摆正, 刻线高 z", fmt(rightLevel, tol));
  }
  add("结果舍入误差", `±${tol}`);
  return lines;
}

function buildTickTable(points, sol, tol, trial) {
  const cap = totalVolume(points);
  const fracs = [0.25, 0.5, 0.75, 1];
  let html = `<table class="ticks"><thead><tr><th>容量比例</th><th>体积</th><th>体积 (π 形式)</th><th>刻线高 z</th></tr></thead><tbody>`;
  for (const f of fracs) {
    const v = cap * f;
    const z = levelForVolume(points, v);
    const hl = Math.abs(v - sol.retained) <= tol ? `hl${trial ? " trial" : ""}` : "";
    html += `<tr class="${hl}"><td>${Math.round(f * 100)}%</td><td>${fmt(v, tol)}</td><td>${fmtPi(v, tol)}</td><td>${fmt(z, tol)}</td></tr>`;
  }
  html += "</tbody></table>";
  return html;
}

/* ---------------- 顶层渲染 ---------------- */
function render() {
  const views = document.getElementById("views");
  const parsed = parseVolume(state.volumeText);
  const volInput = document.getElementById("volInput");
  volInput.classList.toggle("invalid", state.volumeText.trim() !== "" && !parsed.ok);
  const target = parsed.ok ? parsed.value : 0;
  const tol = state.tolerance;
  const direction = state.direction;
  const angleDeg = state.angle;
  const signedAngle = angleDeg * direction;

  const trialActive = state.trial !== null;
  views.className = `views${trialActive ? "" : " single"}`;
  views.innerHTML = "";

  const panels = trialActive
    ? [
        { points: state.profile, trial: false, title: "原轮廓", stroke: "var(--series-1)", fill: "var(--liquid-fill)" },
        { points: state.trial, trial: true, title: "试改轮廓", stroke: "var(--series-2)", fill: "var(--liquid-fill-2)" },
      ]
    : [{ points: state.profile, trial: false, title: "当前杯型", stroke: "", fill: "var(--liquid-fill)" }];

  // 两视图共用同一世界比例, 便于几何对照
  const scale = makeViewScale(panels.map((p) => p.points), signedAngle);

  for (const panel of panels) {
    const err = validateProfile(panel.points);
    const card = el("div", { class: "card panel" });
    const h2 = el("h2", {}, card);
    const dot = el("span", { class: "dot", style: `background:${panel.stroke || "var(--text-primary)"}` }, h2);
    h2.appendChild(document.createTextNode(` ${panel.title}`));
    const shared = el("div", { class: "shared" }, card);
    shared.textContent = `共用输入: 目标体积 ${state.volumeText || "—"} · 倾角 ${angleDeg}°${direction === 0 ? "(平放)" : direction > 0 ? "(向右)" : "(向左)"} · 误差 ±${tol}`;

    if (err) {
      const e = el("div", { class: "err" }, card);
      e.textContent = `轮廓无效: ${err}`;
      views.appendChild(card);
      continue;
    }

    const sol = solve(panel.points, target, angleDeg, direction);
    const svg = el("svg", { class: "cup", viewBox: `0 0 ${scale.W} ${scale.H}`, role: "img" });
    drawCup(svg, panel.points, { ...scale }, signedAngle, {
      solution: sol,
      trial: panel.trial,
      stroke: panel.stroke,
      clipId: `clip-${panel.trial ? "trial" : "orig"}-${Math.random().toString(36).slice(2, 8)}`,
      liquidFill: panel.fill,
      fmt: (x) => fmt(x, tol),
      fmtPi: (x) => fmtPi(x, tol),
    });
    card.appendChild(svg);

    if (sol.capped) {
      const badge = el("span", { class: "badge" }, h2);
      badge.textContent = sol.tilted ? "已溢出" : "超过杯口";
    }

    const grid = el("div", { class: "readouts" }, card);
    for (const r of buildReadouts(panel.points, sol, tol, panel.trial)) {
      const box = el("div", { class: "ro" }, grid);
      el("div", { class: "k" }, box).textContent = r.k;
      el("div", { class: `v ${r.cls}` }, box).textContent = r.v;
    }
    card.insertAdjacentHTML("beforeend", buildTickTable(panel.points, sol, tol, panel.trial));
    views.appendChild(card);
  }

  document.getElementById("tolNote").textContent =
    `所有结果按误差范围 ±${tol} 舍入显示; 刻线表高亮行表示与当前已装量相符的容量刻度。`;
  document.getElementById("applyTrial").hidden = !trialActive;
  document.getElementById("cancelTrial").hidden = !trialActive;
  document.getElementById("startTrial").disabled = trialActive;
  if (trialActive) {
    document.getElementById("applyTrial").disabled = !!validateProfile(state.trial);
  }
}

/* ---------------- 轮廓表格 ---------------- */
function renderProfileTable() {
  const body = document.getElementById("profileBody");
  const points = state.trial ?? state.profile;
  body.innerHTML = "";
  points.forEach((p, i) => {
    const tr = el("tr", {}, body);
    el("td", {}, tr).textContent = String(i + 1);
    const tdZ = el("td", {}, tr);
    const inZ = el("input", { type: "number", step: "0.1", value: p.z, "aria-label": `第${i + 1}点高度` }, tdZ);
    const tdR = el("td", {}, tr);
    const inR = el("input", { type: "number", step: "0.1", min: "0", value: p.r, "aria-label": `第${i + 1}点内半径` }, tdR);
    const tdX = el("td", {}, tr);
    const del = el("button", { type: "button", "aria-label": "删除该点" }, tdX);
    del.textContent = "×";
    // 空字符串视为 NaN(缺失), 而不是 Number("")=0
    const parseNum = (raw) => (raw.trim() === "" ? NaN : Number(raw));
    inZ.addEventListener("input", () => { p.z = parseNum(inZ.value); refreshAfterEdit(); });
    inR.addEventListener("input", () => { p.r = parseNum(inR.value); refreshAfterEdit(); });
    del.addEventListener("click", () => {
      if (points.length <= 2) return;
      points.splice(i, 1);
      renderProfileTable();
      refreshAfterEdit();
    });
  });
  const err = validateProfile(points);
  document.getElementById("profileErr").textContent = err ?? "";
}

function refreshAfterEdit() {
  const points = state.trial ?? state.profile;
  document.getElementById("profileErr").textContent = validateProfile(points) ?? "";
  render(); // 非法轮廓时 render 会在面板内给出错误并禁用接受按钮
}

/* ---------------- 事件绑定 ---------------- */
document.getElementById("addRow").addEventListener("click", () => {
  const points = state.trial ?? state.profile;
  const last = points[points.length - 1];
  points.push({ z: +(last.z + 1).toFixed(2), r: last.r });
  renderProfileTable();
  refreshAfterEdit();
});

document.getElementById("startTrial").addEventListener("click", () => {
  state.trial = cloneProfile(state.profile);
  renderProfileTable();
  render();
});
document.getElementById("applyTrial").addEventListener("click", () => {
  if (state.trial && !validateProfile(state.trial)) {
    state.profile = state.trial;
    state.trial = null;
    renderProfileTable();
    render();
  }
});
document.getElementById("cancelTrial").addEventListener("click", () => {
  state.trial = null;
  renderProfileTable();
  render();
});

document.querySelectorAll("[data-example]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const ex = EXAMPLES[btn.dataset.example];
    state.profile = cloneProfile(ex.profile);
    state.trial = null;
    state.volumeText = ex.volumeText;
    state.angle = ex.angle;
    state.direction = ex.direction;
    document.getElementById("volInput").value = ex.volumeText;
    document.getElementById("angleInput").value = ex.angle;
    document.getElementById("angleRange").value = ex.angle;
    syncDirSeg();
    renderProfileTable();
    render();
  });
});

document.getElementById("volInput").addEventListener("input", (e) => {
  state.volumeText = e.target.value;
  render();
});
document.getElementById("tolInput").addEventListener("input", (e) => {
  const v = Number(e.target.value);
  if (v > 0) { state.tolerance = v; render(); }
});

const angleInput = document.getElementById("angleInput");
const angleRange = document.getElementById("angleRange");
function setAngle(v) {
  state.angle = Math.max(0, Math.min(60, Number(v) || 0));
  angleInput.value = state.angle;
  angleRange.value = state.angle;
  if (state.angle > 0 && state.direction === 0) state.direction = 1;
  if (state.angle === 0) state.direction = 0;
  syncDirSeg();
  render();
}
angleInput.addEventListener("input", () => setAngle(angleInput.value));
angleRange.addEventListener("input", () => setAngle(angleRange.value));

function syncDirSeg() {
  document.querySelectorAll("#dirSeg button").forEach((b) => {
    b.classList.toggle("on", Number(b.dataset.dir) === state.direction);
  });
}
document.querySelectorAll("#dirSeg button").forEach((b) => {
  b.addEventListener("click", () => {
    state.direction = Number(b.dataset.dir);
    if (state.direction !== 0 && state.angle === 0) state.angle = 15;
    if (state.direction === 0) state.angle = 0;
    angleInput.value = state.angle;
    angleRange.value = state.angle;
    syncDirSeg();
    render();
  });
});

// 摆正: 以当前留存体积作为新的目标体积, 倾角归零
document.getElementById("rightenBtn").addEventListener("click", () => {
  const parsed = parseVolume(state.volumeText);
  const target = parsed.ok ? parsed.value : 0;
  const sol = solve(state.profile, target, state.angle, state.direction);
  state.volumeText = fmt(sol.retained, state.tolerance);
  document.getElementById("volInput").value = state.volumeText;
  state.angle = 0;
  state.direction = 0;
  angleInput.value = 0;
  angleRange.value = 0;
  syncDirSeg();
  render();
});

// 主题切换
const root = document.getElementById("root");
const themeToggle = document.getElementById("themeToggle");
themeToggle.addEventListener("click", () => {
  const cur = document.documentElement.dataset.theme;
  const next = cur === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  themeToggle.textContent = next === "dark" ? "切换浅色" : "切换深色";
});

// 初始化
document.getElementById("volInput").value = state.volumeText;
renderProfileTable();
syncDirSeg();
render();
