/* 本地压音乐工具前端：纯原生 JS，无任何外部依赖。 */
"use strict";

const $ = (id) => document.getElementById(id);
let STATE = null;
let selection = null; // {start, end} 秒
let drag = null;      // 画布拖拽状态

const api = async (path, body) => {
  const opt = body
    ? { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body) }
    : {};
  const r = await fetch(path, opt);
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || r.statusText);
  return data;
};

// ------------------------------------------------------------- 载入
$("btn-generate").onclick = async () => {
  try {
    STATE = await api("/api/generate", { out_dir: "generated" });
    $("voice-path").value = STATE.tracks.voice.path;
    $("music-path").value = STATE.tracks.music.path;
    showWorkspace();
  } catch (e) { $("load-msg").textContent = "出错：" + e.message; }
};

$("btn-load").onclick = async () => {
  try {
    STATE = await api("/api/load", {
      voice_path: $("voice-path").value.trim(),
      music_path: $("music-path").value.trim(),
      voice_start: parseFloat($("voice-start").value) || 0,
      music_start: parseFloat($("music-start").value) || 0,
    });
    showWorkspace();
  } catch (e) { $("load-msg").textContent = "出错：" + e.message; }
};

function showWorkspace() {
  $("workspace").hidden = false;
  $("load-msg").textContent =
    `已载入，时间轴总长 ${STATE.timeline_duration.toFixed(2)}s`;
  syncControlsFromState();
  renderAll();
  refreshPreview();
}

function syncControlsFromState() {
  $("sensitivity").value = STATE.vad.sensitivity;
  $("gap-ms").value = STATE.vad.gap_ms;
  $("duck-db").value = STATE.duck.duck_db;
  $("lead-in").value = STATE.duck.lead_in_s;
  $("release").value = STATE.duck.release_s;
  $("voice-gain").value = STATE.tracks.voice.gain_db;
  $("music-gain").value = STATE.tracks.music.gain_db;
}

// ------------------------------------------------------------- 参数变更
const debounce = (fn, ms) => {
  let t = null;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
};

const pushParams = debounce(async (body) => {
  try {
    STATE = await api("/api/params", body);
    renderAll();
    refreshPreview();
  } catch (e) { alert(e.message); }
}, 180);

function currentParamsBody() {
  return {
    vad: {
      sensitivity: parseFloat($("sensitivity").value),
      gap_ms: parseFloat($("gap-ms").value),
    },
    duck: {
      duck_db: parseFloat($("duck-db").value),
      lead_in_s: parseFloat($("lead-in").value),
      release_s: parseFloat($("release").value),
    },
    tracks: {
      voice_gain_db: parseFloat($("voice-gain").value),
      music_gain_db: parseFloat($("music-gain").value),
    },
  };
}

["sensitivity", "gap-ms", "duck-db", "lead-in", "release",
 "voice-gain", "music-gain"].forEach((id) => {
  $(id).addEventListener("input", () => {
    $("v-sens").textContent = $("sensitivity").value;
    $("v-gap").textContent = $("gap-ms").value;
    $("v-duck").textContent = $("duck-db").value;
    $("v-lead").textContent = $("lead-in").value;
    $("v-release").textContent = $("release").value;
    $("v-vgain").textContent = $("voice-gain").value;
    $("v-mgain").textContent = $("music-gain").value;
    pushParams(currentParamsBody());
  });
});

// ------------------------------------------------------------- 人工区域
$("btn-add-keep").onclick = () => addManual("keep");
$("btn-add-duck").onclick = () => addManual("duck");
$("btn-clear-manual").onclick = async () => {
  STATE = await api("/api/params", { manual: [] });
  selection = null;
  renderAll(); refreshPreview();
};

async function addManual(kind) {
  if (!selection) return;
  const manual = STATE.manual.map((m) => ({ ...m }));
  manual.push({ start: selection.start, end: selection.end, kind,
                note: "人工设置" });
  STATE = await api("/api/params", { manual });
  selection = null;
  renderAll(); refreshPreview();
}

async function removeManual(idx) {
  const manual = STATE.manual.filter((_, i) => i !== idx);
  STATE = await api("/api/params", { manual });
  renderAll(); refreshPreview();
}

// ------------------------------------------------------------- 导出
$("btn-export").onclick = async () => {
  const path = $("export-path").value.trim();
  if (!path) { $("export-msg").textContent = "请填写导出绝对路径"; return; }
  try {
    const r = await api("/api/export", { path });
    $("export-msg").innerHTML =
      `已导出 <b>${r.path}</b>（${r.bytes} 字节，与预览逐字节一致）`;
  } catch (e) { $("export-msg").textContent = "出错：" + e.message; }
};

// ------------------------------------------------------------- 预览
function refreshPreview() {
  const p = $("player");
  const t = p.currentTime;
  p.src = "/api/preview?t=" + Date.now();
  p.addEventListener("loadedmetadata", () => {
    if (t < p.duration) p.currentTime = t;
  }, { once: true });
}

// ------------------------------------------------------------- 画布
const PAD_L = 90, PAD_R = 14, ROW_H = 120, GAP = 26, TOP = 28;

function rowY(i) { return TOP + i * (ROW_H + GAP); }

function t2x(t, dur, w) {
  return PAD_L + (t / dur) * (w - PAD_L - PAD_R);
}
function x2t(x, dur, w) {
  return Math.max(0, Math.min(dur,
    (x - PAD_L) / (w - PAD_L - PAD_R) * dur));
}

function drawWave(ctx, wave, x0, w, mid, halfH, color) {
  const n = wave.min.length;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const x = x0 + (i / (n - 1)) * w;
    ctx.moveTo(x, mid + wave.max[i] * halfH);
    ctx.lineTo(x, mid + wave.min[i] * halfH);
  }
  ctx.stroke();
}

function renderAll() {
  if (!STATE) return;
  renderMeta();
  renderSegments();
  renderManualTable();
  drawCanvas();
}

function renderMeta() {
  const t = STATE.tracks;
  $("vad-meta").textContent =
    `阈值：${STATE.vad.threshold_db.toFixed(1)} dBFS\n` +
    `噪声本底：${STATE.vad.noise_floor_db.toFixed(1)} dBFS\n` +
    `旁白 RMS：${t.voice.rms_db.toFixed(1)} dBFS / 峰值 ${t.voice.peak_db.toFixed(1)}\n` +
    `音乐 RMS：${t.music.rms_db.toFixed(1)} dBFS / 峰值 ${t.music.peak_db.toFixed(1)}\n` +
    `旁白覆盖：${t.voice.start.toFixed(2)}–${(t.voice.start + t.voice.duration).toFixed(2)}s\n` +
    `音乐覆盖：${t.music.start.toFixed(2)}–${(t.music.start + t.music.duration).toFixed(2)}s`;
  $("mix-meta").textContent =
    `成片峰值：${STATE.mix_peak_db.toFixed(2)} dBFS\n` +
    (STATE.clipped
      ? `触发峰值保护，整体衰减 ${Math.abs(STATE.headroom_gain_db).toFixed(1)}dB`
      : "未触发峰值保护") +
    `\n自动压低组：${STATE.duck.auto_groups.length} 组\n` +
    `人工区域：${STATE.manual.length} 段`;
}

function renderSegments() {
  const ol = $("seg-list");
  ol.innerHTML = "";
  STATE.vad.segments.forEach(([s, e], i) => {
    const li = document.createElement("li");
    li.textContent = `#${i + 1}  ${s.toFixed(3)}s – ${e.toFixed(3)}s（${(e - s).toFixed(3)}s）`;
    ol.appendChild(li);
  });
}

function renderManualTable() {
  const tb = $("manual-table").querySelector("tbody");
  tb.innerHTML = "";
  STATE.manual.forEach((m, i) => {
    const tr = document.createElement("tr");
    tr.innerHTML =
      `<td><span class="tag ${m.kind}">${m.kind === "keep" ? "保留音乐" : "强制压低"}</span></td>` +
      `<td>${m.start.toFixed(3)}</td><td>${m.end.toFixed(3)}</td>` +
      `<td><button data-i="${i}">删除</button></td>`;
    tr.querySelector("button").onclick = () => removeManual(i);
    tb.appendChild(tr);
  });
}

function drawCanvas() {
  const cv = $("canvas");
  const ctx = cv.getContext("2d");
  const w = cv.width, dur = STATE.timeline_duration;
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.font = "11px sans-serif";
  ctx.fillStyle = "#6b7280";

  // 时间刻度
  const step = dur <= 15 ? 1 : dur <= 60 ? 5 : 10;
  for (let s = 0; s <= dur; s += step) {
    const x = t2x(s, dur, w);
    ctx.strokeStyle = "#eef0f4";
    ctx.beginPath(); ctx.moveTo(x, TOP - 8); ctx.lineTo(x, TOP + 2 * ROW_H + GAP); ctx.stroke();
    ctx.fillText(s + "s", x - 8, TOP - 12);
  }

  const tracks = [
    { key: "voice", label: "旁白", color: "#374151" },
    { key: "music", label: "音乐", color: "#374151" },
  ];
  tracks.forEach((tr, i) => {
    const info = STATE.tracks[tr.key];
    const y = rowY(i);
    ctx.strokeStyle = "#d8dce3";
    ctx.strokeRect(PAD_L, y, w - PAD_L - PAD_R, ROW_H);
    ctx.fillStyle = "#374151";
    ctx.fillText(tr.label, 8, y + ROW_H / 2 + 4);

    // 轨道覆盖区域（缺位留白）
    const x0 = t2x(info.start, dur, w);
    const x1 = t2x(info.start + info.duration, dur, w);
    ctx.fillStyle = "rgba(37,99,235,0.06)";
    ctx.fillRect(x0, y, x1 - x0, ROW_H);

    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y, Math.max(1, x1 - x0), ROW_H);
    ctx.clip();
    drawWave(ctx, info.wave, x0, x1 - x0, y + ROW_H / 2, ROW_H / 2 - 4, tr.color);
    ctx.restore();
  });

  // 旁白检测段（画在旁白行）
  const vy = rowY(0);
  STATE.vad.segments.forEach(([s, e]) => {
    ctx.fillStyle = "rgba(22,163,74,0.25)";
    ctx.fillRect(t2x(s, dur, w), vy, t2x(e, dur, w) - t2x(s, dur, w), ROW_H);
  });

  // 人工区域：两行都标
  STATE.manual.forEach((m) => {
    const color = m.kind === "keep" ? "rgba(8,145,178,0.30)" : "rgba(234,88,12,0.30)";
    [0, 1].forEach((i) => {
      ctx.fillStyle = color;
      ctx.fillRect(t2x(m.start, dur, w), rowY(i),
        t2x(m.end, dur, w) - t2x(m.start, dur, w), ROW_H);
    });
  });

  // 增益包络（叠加在音乐行，0dB 在顶部、duck_db 在底部映射）
  const my = rowY(1);
  const env = STATE.envelope_db;
  const minDb = parseFloat($("duck-db").value);
  ctx.strokeStyle = "#7c3aed";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  env.forEach((db, i) => {
    const x = PAD_L + (i / (env.length - 1)) * (w - PAD_L - PAD_R);
    const frac = Math.max(0, Math.min(1, db / minDb)); // 0 -> 顶, 1 -> 底
    const y = my + 6 + frac * (ROW_H - 12);
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.fillStyle = "#7c3aed";
  ctx.fillText("0dB", w - 48, my + 12);
  ctx.fillText(`${minDb.toFixed(0)}dB`, w - 52, my + ROW_H - 4);

  // 框选
  if (selection) {
    const x0 = t2x(selection.start, dur, w);
    const x1 = t2x(selection.end, dur, w);
    ctx.fillStyle = "rgba(37,99,235,0.14)";
    ctx.fillRect(x0, TOP - 8, x1 - x0, 2 * ROW_H + GAP + 8);
    ctx.strokeStyle = "#2563eb";
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(x0, TOP - 8, x1 - x0, 2 * ROW_H + GAP + 8);
    ctx.setLineDash([]);
  }
}

// 画布拖拽框选
const cv = $("canvas");
cv.addEventListener("mousedown", (e) => {
  const rect = cv.getBoundingClientRect();
  const x = (e.clientX - rect.left) * (cv.width / rect.width);
  const dur = STATE.timeline_duration;
  drag = { x0: x };
  selection = { start: x2t(x, dur, cv.width), end: x2t(x, dur, cv.width) };
});
cv.addEventListener("mousemove", (e) => {
  if (!drag) return;
  const rect = cv.getBoundingClientRect();
  const x = (e.clientX - rect.left) * (cv.width / rect.width);
  const dur = STATE.timeline_duration;
  const t = x2t(x, dur, cv.width);
  selection = {
    start: Math.min(x2t(drag.x0, dur, cv.width), t),
    end: Math.max(x2t(drag.x0, dur, cv.width), t),
  };
  drawCanvas();
  $("sel-info").textContent =
    `框选：${selection.start.toFixed(3)}s – ${selection.end.toFixed(3)}s`;
});
window.addEventListener("mouseup", () => {
  if (!drag) return;
  drag = null;
  const ok = selection && selection.end - selection.start > 0.02;
  $("btn-add-keep").disabled = !ok;
  $("btn-add-duck").disabled = !ok;
  if (!ok) { selection = null; drawCanvas(); }
});
