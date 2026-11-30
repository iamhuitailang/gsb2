/*
 * app.js —— 界面装配与状态
 *
 * 单一时间基准原则：
 *   播放、暂停、变速、拖动时间轴、跳帧都只修改 currentTime；
 *   每帧由 rAF 读取 currentTime 后调用 engine.shapeAt(segments, t)，
 *   角色、播放头、时间读数全部从同一个 t 派生，与拖动前的播放历史无关。
 */
(function () {
  const LS = globalThis.LS;
  const { KEYS, VISEMES } = LS.shapes;
  const {
    uid, formatTimecode, parseTimecode, normalizeCues, findOverlaps,
    buildSegments, shapeAt, buildFrames, parseCueText, computeWarnings,
  } = LS.engine;
  const { AudioEngine, renderDemo, decodePromise, encodeWav } = LS.audio;
  const { drawCharacter } = LS.character;
  const { TimelineView } = LS.timeline;
  const exp = LS.exporter;

  const $ = (id) => document.getElementById(id);

  /* ---------------- 状态 ---------------- */
  const state = {
    cues: [],
    selected: new Set(),
    fps: 24,
    overlapRule: "later",
    defaultTransition: 0.08,
    minVisible: 0.05,
    snap: true,
    rate: 1,
    currentTime: 0,
    playing: false,
    audioMode: "primary", // primary | alt
    framePage: 0,
    framesPerPage: 12,
  };
  // 主 / 对照两条音频各自独立的播放引擎与元数据
  const primary = { engine: new AudioEngine(), buffer: null, name: null, kind: null, wavBlob: null, peaks: null };
  const alt = { engine: new AudioEngine(), buffer: null, name: null, kind: null, wavBlob: null, peaks: null };

  let segments = [];
  let framesCache = [];
  let warnings = [];
  let lastRendered = -1;

  /* ---------------- DOM ---------------- */
  const el = {};
  [
    "btnDemo", "btnOpenAudio", "btnImportCues", "btnSaveProject", "btnLoadProject",
    "btnPlay", "btnStop", "btnFrameBack", "btnFrameFwd", "selRate", "seekTime", "durTime",
    "frameReadout", "audioMeta", "charCanvas", "charBadge",
    "selOverlap", "inpTransition", "chkSnap", "timelineCanvas",
    "btnZoomIn", "btnZoomOut", "btnZoomFit", "selNewViseme", "btnAddAtPlayhead",
    "btnDeleteSel", "cueTable", "btnOpenAlt", "altMeta", "warningList",
    "inpFps", "inpMinDur", "btnExportFramesJson", "btnExportFramesCsv",
    "btnExportCuesJson", "btnExportCuesCsv", "btnExportSprite", "chkEmbed",
    "btnPagePrev", "btnPageNext", "pageInfo", "frameGrid",
    "fileAudio", "fileAlt", "fileCues", "fileProject",
  ].forEach((id) => { el[id] = $(id); });

  document.querySelectorAll('input[name="activeAudio"]').forEach((r) => {
    r.addEventListener("change", () => switchAudio(r.value));
  });

  /* ---------------- 初始化 ---------------- */
  let timeline = null;

  function init() {
    KEYS.forEach((k) => {
      const o = document.createElement("option");
      o.value = k; o.textContent = `${k} · ${VISEMES[k].label}`;
      el.selNewViseme.appendChild(o);
    });
    document.querySelectorAll(".swatch").forEach((s) => {
      s.style.background = VISEMES[s.dataset.v].color;
    });

    primary.engine.onEnded = () => onPlaybackEnded("primary");
    alt.engine.onEnded = () => onPlaybackEnded("alt");

    timeline = new TimelineView(el.timelineCanvas, {
      seek: seekTo,
      selectCue: (id, additive) => selectCue(id, additive),
      selectCues: (ids, additive) => selectCues(ids, additive),
      dragCues: applyDrag,
      addCueAt: addCueAt,
    });
    window.addEventListener("resize", () => timeline.render());

    bindTopBar();
    bindTransport();
    bindSidebar();
    bindKeyboard();

    rebuildDerived(true);
    requestAnimationFrame(tick);
  }

  function activeEntry() { return state.audioMode === "alt" ? alt : primary; }
  function activeEngine() { return activeEntry().engine; }
  function activeDuration() { return activeEntry().buffer ? activeEntry().buffer.duration : null; }

  /* ---------------- 派生数据（规则裁决 / 分段 / 帧 / 告警） ---------------- */
  function rebuildDerived(keepFramePage) {
    const normalized = normalizeCues(state.cues, state.overlapRule);
    const dur = activeDuration();
    segments = buildSegments(normalized, {
      defaultTransition: state.defaultTransition,
      endTime: dur != null ? dur : undefined,
    });
    framesCache = dur != null ? buildFrames(segments, state.fps, dur) : [];
    const { overlaps, ids: overlapIds } = findOverlaps(state.cues);
    warnings = computeWarnings(
      state.cues,
      primary.buffer ? primary.buffer.duration : NaN,
      alt.buffer ? alt.buffer.duration : NaN,
      state.minVisible
    );
    const shortIds = new Set(warnings.filter((w) => w.type === "short").map((w) => w.cueId));
    const overIds = new Set(warnings.filter((w) => w.type === "over" || w.type === "altOver").map((w) => w.cueId));

    timeline.setProps({
      peaks: activeEntry().peaks,
      cues: state.cues,
      segments,
      overlaps,
      selected: state.selected,
      playhead: state.currentTime,
      fps: state.fps,
      snap: state.snap,
      altDuration: state.audioMode === "primary" && alt.buffer ? alt.buffer.duration : null,
      shortIds, overIds,
    });
    renderTable(overlapIds, shortIds, overIds);
    renderWarnings();
    if (!keepFramePage) state.framePage = 0;
    renderFrameGrid();
  }

  /* ---------------- rAF：一切渲染从 currentTime 派生 ---------------- */
  function tick(now) {
    const eng = activeEngine();
    if (state.playing) {
      state.currentTime = eng.position;
    }
    const dur = activeDuration();
    if (dur != null) state.currentTime = Math.min(state.currentTime, dur);

    if (now - lastRendered > 16) {
      lastRendered = now;
      const s = shapeAt(segments, state.currentTime);
      drawCharacter(el.charCanvas, s.params);
      el.charBadge.textContent = `${s.viseme} · ${VISEMES[s.viseme].label}${s.inTransition ? "（过渡中）" : ""}`;
      timeline.setProps({ playhead: state.currentTime, selected: state.selected });
      el.seekTime.value = formatTimecode(state.currentTime);
      const frameIdx = framesCache.length
        ? Math.min(framesCache.length - 1, Math.max(0, Math.floor(state.currentTime * state.fps)))
        : 0;
      el.frameReadout.textContent = framesCache.length
        ? `帧 ${frameIdx} / ${framesCache.length - 1}`
        : "帧 —";
      el.durTime.textContent = formatTimecode(dur ?? 0);
      highlightCurrentFrameCell(frameIdx);
    }
    requestAnimationFrame(tick);
  }

  function onPlaybackEnded(mode) {
    if (mode !== state.audioMode) return;
    state.playing = false;
    el.btnPlay.textContent = "▶";
    state.currentTime = activeDuration() ?? 0;
  }

  /* ---------------- 播放控制 ---------------- */
  function play() {
    const eng = activeEngine();
    if (!eng.buffer) { toast("请先导入音频，或生成演示工程", true); return; }
    if (state.currentTime >= eng.buffer.duration - 1e-4) state.currentTime = 0;
    eng.seek(state.currentTime);
    eng.setRate(state.rate);
    eng.play();
    state.playing = true;
    el.btnPlay.textContent = "⏸";
  }

  function pause() {
    activeEngine().pause();
    state.playing = false;
    el.btnPlay.textContent = "▶";
  }

  function seekTo(t, fromInput) {
    const dur = activeDuration();
    if (dur != null) t = Math.max(0, Math.min(t, dur));
    state.currentTime = t;
    if (activeEngine().buffer) {
      if (state.playing) activeEngine().seek(t);
      else activeEngine()._anchorPos = t;
    }
    if (!fromInput) el.seekTime.value = formatTimecode(t);
    timeline.scrollToTime(t);
  }

  function stepFrame(dir) {
    const f = 1 / state.fps;
    seekTo(Number((state.currentTime + dir * f).toFixed(4)));
  }

  function switchAudio(mode) {
    if (mode === "alt" && !alt.buffer) return;
    const wasPlaying = state.playing;
    activeEngine().pause();
    state.audioMode = mode;
    state.playing = false;
    el.btnPlay.textContent = "▶";
    const eng = activeEngine();
    eng.setRate(state.rate);
    const dur = activeDuration();
    if (dur != null) state.currentTime = Math.min(state.currentTime, dur);
    seekTo(state.currentTime);
    rebuildDerived(true);
    updateAudioMeta();
    if (wasPlaying) play();
  }

  function updateAudioMeta() {
    const p = primary.engine.describe();
    const a = alt.engine.describe();
    const role = state.audioMode === "alt" ? "对照" : "主录音";
    const d = state.audioMode === "alt" ? a : p;
    if (d) {
      el.audioMeta.innerHTML = `${role}：<b>${escapeHtml(d.name)}</b> · ${d.duration.toFixed(2)}s · ${d.sampleRate}Hz · ${d.channels}声道`;
    } else if (state.audioMode === "alt" && p) {
      el.audioMeta.innerHTML = `主录音：<b>${escapeHtml(p.name)}</b>（尚未导入对照录音）`;
    } else {
      el.audioMeta.textContent = "尚未导入音频 —— 可先点「生成演示工程」体验完整流程";
    }
    if (a) {
      el.altMeta.innerHTML = `对照：<b>${escapeHtml(a.name)}</b> · ${a.duration.toFixed(2)}s`;
      document.querySelectorAll('input[name="activeAudio"]').forEach((r) => { r.disabled = false; });
    }
    const radios = document.querySelectorAll('input[name="activeAudio"]');
    radios.forEach((r) => { r.checked = r.value === state.audioMode; });
  }

  /* ---------------- 嘴型编辑 ---------------- */
  function selectCue(id, additive) {
    if (!additive) state.selected = new Set([id]);
    else state.selected.has(id) ? state.selected.delete(id) : state.selected.add(id);
    rebuildDerived(true);
  }

  function selectCues(ids, additive) {
    state.selected = additive ? new Set([...state.selected, ...ids]) : new Set(ids);
    rebuildDerived(true);
  }

  function applyDrag(entries) {
    const map = new Map(entries.map((e) => [e.id, e]));
    state.cues = state.cues.map((c) => (map.has(c.id) ? { ...c, ...map.get(c.id) } : c));
    rebuildDerived(true);
  }

  function nudgeSelected(delta) {
    if (!state.selected.size) { toast("先在时间轴或表格里选中嘴型段", true); return; }
    const f = state.snap ? 1 / state.fps : null;
    state.cues = state.cues.map((c) => {
      if (!state.selected.has(c.id)) return c;
      let start = c.start + delta, end = c.end + delta;
      if (start < 0) { end -= start; start = 0; }
      if (f) { start = Math.round(start / f) * f; end = Math.round(end / f) * f; }
      if (end <= start) end = start + 0.02;
      return { ...c, start: Number(start.toFixed(4)), end: Number(end.toFixed(4)) };
    });
    rebuildDerived(true);
  }

  function addCueAt(t) {
    const dur = 1 / state.fps * 2;
    const start = Number(Math.max(0, t).toFixed(4));
    state.cues.push({
      id: uid(), start, end: Number((start + dur).toFixed(4)),
      viseme: el.selNewViseme.value, transition: state.defaultTransition,
    });
    rebuildDerived();
  }

  function deleteSelected() {
    if (!state.selected.size) return;
    state.cues = state.cues.filter((c) => !state.selected.has(c.id));
    state.selected.clear();
    rebuildDerived();
  }

  /* ---------------- 表格 ---------------- */
  function renderTable(overlapIds, shortIds, overIds) {
    const tb = el.cueTable.querySelector("tbody");
    tb.innerHTML = "";
    const sorted = [...state.cues].sort((a, b) => a.start - b.start);
    sorted.forEach((c, i) => {
      const tr = document.createElement("tr");
      if (state.selected.has(c.id)) tr.classList.add("selected");
      const warn = overlapIds.has(c.id) || shortIds.has(c.id) || overIds.has(c.id);
      tr.innerHTML = `
        <td>${i + 1}${warn ? ' <span class="warn-dot" title="存在告警">⚠</span>' : ""}</td>
        <td><input class="t-cell" data-f="start" data-id="${c.id}" value="${c.start.toFixed(3)}"></td>
        <td><input class="t-cell" data-f="end" data-id="${c.id}" value="${c.end.toFixed(3)}"></td>
        <td><select class="v-cell" data-f="viseme" data-id="${c.id}">
          ${KEYS.map((k) => `<option value="${k}" ${k === c.viseme ? "selected" : ""}>${k}</option>`).join("")}
        </select></td>
        <td><input class="x-cell" type="number" step="0.01" min="0" data-f="transition" data-id="${c.id}"
          value="${c.transition ?? ""}" placeholder="默认"></td>
        <td><button class="del-row" data-id="${c.id}" title="删除">✕</button></td>`;
      tr.addEventListener("click", (e) => {
        if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT" || e.target.tagName === "BUTTON") return;
        selectCue(c.id, e.ctrlKey || e.metaKey || e.shiftKey);
      });
      tb.appendChild(tr);
    });

    tb.querySelectorAll("input,select").forEach((inp) => {
      inp.addEventListener("change", () => {
        const cue = state.cues.find((c) => c.id === inp.dataset.id);
        if (!cue) return;
        const f = inp.dataset.f;
        if (f === "viseme") {
          cue.viseme = inp.value;
        } else if (f === "transition") {
          const v = inp.value.trim() === "" ? undefined : Math.max(0, parseFloat(inp.value));
          cue.transition = Number.isFinite(v) ? v : undefined;
        } else {
          const parsed = parseTimecode(inp.value);
          if (parsed == null) { toast("时间格式无效，例如 1:23.450", true); inp.value = cue[f].toFixed(3); return; }
          cue[f] = parsed;
          if (cue.end <= cue.start) { toast("结束时间必须晚于开始", true); inp.value = cue[f].toFixed(3); return; }
        }
        rebuildDerived(true);
      });
    });
    tb.querySelectorAll(".del-row").forEach((b) => {
      b.addEventListener("click", () => {
        state.cues = state.cues.filter((c) => c.id !== b.dataset.id);
        state.selected.delete(b.dataset.id);
        rebuildDerived(true);
      });
    });
  }

  /* ---------------- 告警 ---------------- */
  function renderWarnings() {
    const ul = el.warningList;
    ul.innerHTML = "";
    if (!warnings.length) {
      ul.innerHTML = '<li class="ok">没有发现问题；空白区域已自动回到 A 闭嘴。</li>';
      return;
    }
    for (const w of warnings) {
      const li = document.createElement("li");
      li.className = w.level === "bad" ? "bad" : w.level === "ok" ? "ok" : "";
      const tc = w.start != null ? `<span class="w-time">[${formatTimecode(w.start)}]</span> ` : "";
      li.innerHTML = tc + escapeHtml(w.message);
      if (w.start != null) li.addEventListener("click", () => seekTo(w.start));
      ul.appendChild(li);
    }
  }

  /* ---------------- 逐帧预览 ---------------- */
  function renderFrameGrid() {
    el.frameGrid.innerHTML = "";
    const total = framesCache.length;
    const pages = Math.max(1, Math.ceil(total / state.framesPerPage));
    state.framePage = Math.min(state.framePage, pages - 1);
    el.pageInfo.textContent = total ? `${state.framePage + 1} / ${pages}（共 ${total} 帧）` : "0 / 0";
    if (!total) {
      el.frameGrid.innerHTML = '<p class="muted">导入音频后生成逐帧预览</p>';
      return;
    }
    const cells = exp.renderFramePage(framesCache, state.framePage, state.framesPerPage);
    cells.forEach((cell) => {
      const div = document.createElement("div");
      div.className = "frame-cell";
      div.dataset.frame = cell.frame;
      div.appendChild(cell.canvas);
      const meta = document.createElement("div");
      meta.className = "fc-meta";
      meta.textContent = `#${cell.frame} ${cell.timecode} ${cell.viseme}`;
      div.appendChild(meta);
      div.addEventListener("click", () => seekTo(cell.time));
      el.frameGrid.appendChild(div);
    });
    highlightCurrentFrameCell(Math.floor(state.currentTime * state.fps));
  }

  function highlightCurrentFrameCell(idx) {
    el.frameGrid.querySelectorAll(".frame-cell").forEach((d) => {
      d.classList.toggle("current", Number(d.dataset.frame) === idx);
    });
  }

  /* ---------------- 文件导入 ---------------- */
  async function loadAudioFile(file, entry) {
    try {
      const info = await entry.engine.loadFile(file);
      // 重新编码一份 WAV，供工程内嵌与重新读取
      entry.wavBlob = encodeWav(entry.engine.buffer);
      entry.buffer = entry.engine.buffer;
      entry.name = info.name; entry.kind = "file";
      entry.peaks = entry.engine.peaks;
      entry.engine.setRate(state.rate);
      entry.engine.seek(state.currentTime);
      if (entry === primary) timeline.setDuration(info.duration);
      if (entry === alt) {
        document.querySelectorAll('input[name="activeAudio"]').forEach((r) => { r.disabled = false; });
      }
      updateAudioMeta();
      rebuildDerived();
      toast(`已加载音频：${file.name}`);
    } catch (e) {
      toast("音频解码失败：" + e.message, true);
    }
  }

  async function importCuesFile(file) {
    const text = await file.text();
    const { cues, errors } = parseCueText(text);
    if (!cues.length) { toast("清单中没有有效嘴型：" + (errors[0] || "文件为空"), true); return; }
    state.cues = cues;
    state.selected.clear();
    rebuildDerived();
    toast(`已导入 ${cues.length} 条嘴型${errors.length ? "；" + errors.length + " 条警告见检查面板" : ""}`);
  }

  async function loadProjectFile(file) {
    let project;
    try {
      project = JSON.parse(await file.text());
    } catch (e) { toast("工程文件不是有效 JSON", true); return; }
    if (project.app !== "paper-lipsync") { toast("不是本工具的工程文件", true); return; }

    state.fps = project.fps || 24;
    state.overlapRule = project.overlapRule || "later";
    state.defaultTransition = project.defaultTransition ?? 0.08;
    state.minVisible = project.minVisible ?? 0.05;
    state.cues = (project.cues || []).map((c) => ({
      ...c,
      id: c.id || uid(),
      transition: Number.isFinite(c.transition) ? c.transition : undefined,
    }));
    state.selected.clear();
    el.inpFps.value = state.fps;
    el.inpMinDur.value = state.minVisible;
    el.selOverlap.value = state.overlapRule;
    el.inpTransition.value = state.defaultTransition;

    if (project.primary?.embedded) await hydrateAudio(primary, project.primary);
    if (project.alt?.embedded) await hydrateAudio(alt, project.alt);
    if (primary.buffer) {
      timeline.setDuration(primary.buffer.duration);
      updateAudioMeta();
    }
    seekTo(0);
    rebuildDerived();
    toast("工程已读取" + (project.primary?.embedded ? "（含内嵌音频）" : "（音频需按原名重新导入）"));
  }

  async function hydrateAudio(entry, ref) {
    try {
      const blob = await exp.base64ToBlob(ref.embedded.base64, ref.embedded.mime);
      const ctx = entry.engine.ensureCtx();
      const buf = await decodePromise(ctx, await blob.arrayBuffer());
      entry.engine.setBuffer(buf, { name: ref.name, kind: ref.kind });
      entry.buffer = buf; entry.name = ref.name; entry.kind = ref.kind;
      entry.wavBlob = blob; entry.peaks = entry.engine.peaks;
      entry.engine.setRate(state.rate);
    } catch (e) {
      toast("内嵌音频恢复失败：" + e.message, true);
    }
  }

  /* ---------------- 演示工程 ---------------- */
  async function buildDemo() {
    toast("正在本地合成节奏音…");
    const demo = await renderDemo();
    primary.engine.setBuffer(demo.buffer, demo.meta);
    primary.buffer = demo.buffer;
    primary.name = demo.meta.name; primary.kind = "demo";
    primary.wavBlob = demo.wavBlob;
    primary.peaks = primary.engine.peaks;
    primary.engine.setRate(state.rate);

    alt.buffer = null; alt.name = null; alt.wavBlob = null; alt.peaks = null;
    alt.engine.stopRaw();
    document.querySelectorAll('input[name="activeAudio"]').forEach((r) => { r.disabled = true; r.checked = r.value === "primary"; });
    state.audioMode = "primary";
    state.cues = demo.cues;
    state.selected.clear();
    state.currentTime = 0;
    timeline.setDuration(demo.meta.duration);
    updateAudioMeta();
    rebuildDerived();
    toast("演示工程就绪：110BPM 节奏音 + D/E/F 嘴型，可直接播放校对");
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindTopBar() {
    el.btnDemo.addEventListener("click", buildDemo);
    el.btnOpenAudio.addEventListener("click", () => el.fileAudio.click());
    el.btnImportCues.addEventListener("click", () => el.fileCues.click());
    el.btnSaveProject.addEventListener("click", async () => {
      if (!primary.buffer) { toast("还没有音频，工程仍可保存但无法回放", true); }
      await exp.saveProject(state, primary, alt, el.chkEmbed.checked);
      toast("工程已保存到下载目录");
    });
    el.btnLoadProject.addEventListener("click", () => el.fileProject.click());
    el.fileAudio.addEventListener("change", () => {
      if (el.fileAudio.files[0]) loadAudioFile(el.fileAudio.files[0], primary);
      el.fileAudio.value = "";
    });
    el.fileAlt.addEventListener("change", () => {
      if (el.fileAlt.files[0]) loadAudioFile(el.fileAlt.files[0], alt);
      el.fileAlt.value = "";
    });
    el.fileCues.addEventListener("change", () => {
      if (el.fileCues.files[0]) importCuesFile(el.fileCues.files[0]);
      el.fileCues.value = "";
    });
    el.fileProject.addEventListener("change", () => {
      if (el.fileProject.files[0]) loadProjectFile(el.fileProject.files[0]);
      el.fileProject.value = "";
    });
  }

  function bindTransport() {
    el.btnPlay.addEventListener("click", () => (state.playing ? pause() : play()));
    el.btnStop.addEventListener("click", () => {
      activeEngine().stop();
      state.playing = false;
      el.btnPlay.textContent = "▶";
      seekTo(0);
    });
    el.btnFrameBack.addEventListener("click", () => stepFrame(-1));
    el.btnFrameFwd.addEventListener("click", () => stepFrame(1));
    el.selRate.addEventListener("change", () => {
      state.rate = parseFloat(el.selRate.value);
      // 两条录音的引擎同步速度，切换对照后仍是同一档
      primary.engine.setRate(state.rate);
      alt.engine.setRate(state.rate);
      toast(`播放速度 ${state.rate}×`);
    });
    el.seekTime.addEventListener("change", () => {
      const t = parseTimecode(el.seekTime.value);
      if (t == null) { toast("时间格式无效，例如 1:23.450", true); el.seekTime.value = formatTimecode(state.currentTime); return; }
      seekTo(t, true);
    });
    el.seekTime.addEventListener("keydown", (e) => {
      if (e.key === "Enter") el.seekTime.blur();
    });
  }

  function bindSidebar() {
    el.selOverlap.addEventListener("change", () => { state.overlapRule = el.selOverlap.value; rebuildDerived(true); });
    el.inpTransition.addEventListener("change", () => {
      const v = parseFloat(el.inpTransition.value);
      state.defaultTransition = Number.isFinite(v) && v >= 0 ? v : 0;
      rebuildDerived(true);
    });
    el.chkSnap.addEventListener("change", () => { state.snap = el.chkSnap.checked; });

    el.btnZoomIn.addEventListener("click", () => timeline.zoom(1.4));
    el.btnZoomOut.addEventListener("click", () => timeline.zoom(1 / 1.4));
    el.btnZoomFit.addEventListener("click", () => timeline.fitZoom());

    el.btnAddAtPlayhead.addEventListener("click", () => addCueAt(state.currentTime));
    document.querySelectorAll("[data-nudge]").forEach((b) =>
      b.addEventListener("click", () => nudgeSelected(parseFloat(b.dataset.nudge))));
    el.btnDeleteSel.addEventListener("click", deleteSelected);

    el.btnOpenAlt.addEventListener("click", () => el.fileAlt.click());

    el.inpFps.addEventListener("change", () => {
      const v = parseInt(el.inpFps.value, 10);
      state.fps = Math.min(120, Math.max(1, Number.isFinite(v) ? v : 24));
      el.inpFps.value = state.fps;
      rebuildDerived();
    });
    el.inpMinDur.addEventListener("change", () => {
      const v = parseFloat(el.inpMinDur.value);
      state.minVisible = Number.isFinite(v) && v >= 0 ? v : 0.05;
      rebuildDerived(true);
    });

    el.btnExportFramesJson.addEventListener("click", exportFrames("json"));
    el.btnExportFramesCsv.addEventListener("click", exportFrames("csv"));
    el.btnExportCuesJson.addEventListener("click", () => {
      exp.downloadBlob(new Blob([exp.cuesToJson(state.cues)], { type: "application/json" }), `cues_${exp.stamp()}.json`);
    });
    el.btnExportCuesCsv.addEventListener("click", () => {
      exp.downloadBlob(new Blob([exp.cuesToCsv(state.cues)], { type: "text/csv" }), `cues_${exp.stamp()}.csv`);
    });
    el.btnExportSprite.addEventListener("click", exportSprite);
    el.btnPagePrev.addEventListener("click", () => { state.framePage = Math.max(0, state.framePage - 1); renderFrameGrid(); });
    el.btnPageNext.addEventListener("click", () => {
      const pages = Math.ceil(framesCache.length / state.framesPerPage);
      state.framePage = Math.min(pages - 1, state.framePage + 1);
      renderFrameGrid();
    });
  }

  function exportFrames(kind) {
    return () => {
      if (!framesCache.length) { toast("没有可导出的帧：请先导入或生成音频", true); return; }
      const meta = { fps: state.fps, duration: activeDuration() };
      if (kind === "json") {
        exp.downloadBlob(new Blob([exp.framesToJson(framesCache, meta)], { type: "application/json" }),
          `frames_${state.fps}fps_${exp.stamp()}.json`);
      } else {
        exp.downloadBlob(new Blob([exp.framesToCsv(framesCache)], { type: "text/csv" }),
          `frames_${state.fps}fps_${exp.stamp()}.csv`);
      }
      toast(`已导出 ${framesCache.length} 帧（${state.fps}fps），每帧带原始时间点`);
    };
  }

  async function exportSprite() {
    if (!framesCache.length) { toast("没有可导出的帧", true); return; }
    const cols = Math.min(10, Math.ceil(Math.sqrt(framesCache.length)));
    const canvas = exp.renderSpriteSheet(framesCache, cols);
    const blob = await exp.canvasToBlob(canvas);
    exp.downloadBlob(blob, `sprite_${state.fps}fps_${exp.stamp()}.png`);
    toast(`精灵图已导出：${framesCache.length} 帧 / ${cols} 列`);
  }

  function bindKeyboard() {
    document.addEventListener("keydown", (e) => {
      const tag = e.target.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if (e.code === "Space") { e.preventDefault(); state.playing ? pause() : play(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); stepFrame(-1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); stepFrame(1); }
      else if (e.key === "Home") seekTo(0);
      else if (e.key === "Delete" || e.key === "Backspace") deleteSelected();
      else if (KEYS.includes(e.key.toUpperCase()) && /^[a-g]$/i.test(e.key)) {
        const k = e.key.toUpperCase();
        if (state.selected.size) {
          state.cues = state.cues.map((c) => state.selected.has(c.id) ? { ...c, viseme: k } : c);
          rebuildDerived(true);
          toast(`选中段嘴型改为 ${k}`);
        }
      }
    });
  }

  /* ---------------- 工具 ---------------- */
  let toastTimer = null;
  function toast(msg, isErr) {
    let t = $("toast");
    if (!t) {
      t = document.createElement("div");
      t.id = "toast";
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.className = "show" + (isErr ? " err" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = ""; }, 2600);
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  }

  init();
})();
