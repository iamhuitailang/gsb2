/*
 * export.js —— 工程保存/读取、帧清单与嘴型安排导出、逐帧图像预览、精灵图
 * 全部基于 Blob / dataURL 本地下载，不上传任何数据。
 */
(function () {
  const LS = (globalThis.LS = globalThis.LS || {});
  const { formatTimecode } = LS.engine;
  const { drawCharacter } = LS.character;
  const { VISEMES } = LS.shapes;

  const PROJECT_VERSION = 1;

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function stamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
  }

  /* ---------------- 工程 ---------------- */

  async function saveProject(state, primaryAudio, altAudio, embed) {
    const project = {
      app: "paper-lipsync",
      version: PROJECT_VERSION,
      savedAt: new Date().toISOString(),
      fps: state.fps,
      overlapRule: state.overlapRule,
      defaultTransition: state.defaultTransition,
      minVisible: state.minVisible,
      cues: state.cues,
      primary: audioRef(primaryAudio, embed),
      alt: altAudio ? audioRef(altAudio, embed) : null,
    };
    downloadBlob(new Blob([JSON.stringify(project, null, 2)], { type: "application/json" }),
      `lip_project_${stamp()}.json`);
    return project;
  }

  function audioRef(entry, embed) {
    if (!entry || !entry.buffer) return null;
    const ref = { name: entry.name, kind: entry.kind, duration: entry.buffer.duration };
    if (embed && entry.wavBlob) {
      ref.embedded = { mime: entry.wavBlob.type || "audio/wav", base64: blobToBase64(entry.wavBlob) };
    }
    return ref;
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(",")[1]);
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
  }

  async function base64ToBlob(b64, mime) {
    const res = await fetch(`data:${mime};base64,${b64}`);
    return res.blob();
  }

  /* ---------------- 帧清单 ----------------
   * 每帧同时给出帧号、原始时间点（秒 + 时间码）与该时刻的嘴型，
   * 因此导出时序可以精确对回原始时间点。
   */
  function framesToJson(frames, meta) {
    return JSON.stringify({
      app: "paper-lipsync",
      fps: meta.fps,
      duration: meta.duration,
      frameCount: frames.length,
      frames: frames.map((f) => ({
        frame: f.frame,
        time: f.time,
        timecode: f.timecode,
        viseme: f.viseme,
        inTransition: f.inTransition,
        kind: f.kind,
        cueId: f.cueId,
        mouth: {
          open: round(f.mouth.open), width: round(f.mouth.width),
          round: round(f.mouth.round), bite: round(f.mouth.bite),
        },
      })),
    }, null, 2);
  }

  function framesToCsv(frames) {
    const head = "frame,time,timecode,viseme,visemeLabel,kind,inTransition,cueId,open,width,round,bite";
    const rows = frames.map((f) => [
      f.frame, f.time, f.timecode, f.viseme, VISEMES[f.viseme].label, f.kind,
      f.inTransition ? 1 : 0, f.cueId || "",
      round(f.mouth.open), round(f.mouth.width), round(f.mouth.round), round(f.mouth.bite),
    ].join(","));
    return [head, ...rows].join("\n");
  }

  function cuesToJson(cues) {
    return JSON.stringify({ app: "paper-lipsync", cueCount: cues.length, cues }, null, 2);
  }

  function cuesToCsv(cues) {
    const head = "start,end,viseme,transition";
    const rows = cues.map((c) => [c.start, c.end, c.viseme, c.transition ?? ""].join(","));
    return [head, ...rows].join("\n");
  }

  /* ---------------- 逐帧图像 ---------------- */

  // 分页渲染缩略帧；每页数量有限，避免一次创建上千个 canvas
  function renderFramePage(frames, page, perPage, size = 96) {
    const start = page * perPage;
    const slice = frames.slice(start, start + perPage);
    return slice.map((f) => {
      const canvas = document.createElement("canvas");
      canvas.width = size; canvas.height = size;
      canvas.style.width = "100%";
      drawCharacter(canvas, f.mouth);
      return { frame: f.frame, time: f.time, timecode: f.timecode, viseme: f.viseme, canvas };
    });
  }

  function renderSpriteSheet(frames, cols, cell = 128) {
    const rows = Math.max(1, Math.ceil(frames.length / cols));
    const canvas = document.createElement("canvas");
    canvas.width = cols * cell;
    canvas.height = rows * (cell + 16);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#f4f1ea";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    frames.forEach((f, i) => {
      const x = (i % cols) * cell, y = Math.floor(i / cols) * (cell + 16);
      const cellCanvas = document.createElement("canvas");
      cellCanvas.width = cell; cellCanvas.height = cell;
      drawCharacter(cellCanvas, f.mouth);
      ctx.drawImage(cellCanvas, x, y);
      ctx.fillStyle = "#2c2a26";
      ctx.font = "10px monospace";
      ctx.fillText(`#${f.frame} ${f.timecode} ${f.viseme}`, x + 4, y + cell + 12);
    });
    return canvas;
  }

  function canvasToBlob(canvas) {
    return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  }

  function round(x) { return Math.round(x * 1000) / 1000; }

  LS.exporter = {
    PROJECT_VERSION, downloadBlob, stamp, saveProject, base64ToBlob,
    framesToJson, framesToCsv, cuesToJson, cuesToCsv,
    renderFramePage, renderSpriteSheet, canvasToBlob,
  };
})();
