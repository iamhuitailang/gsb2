/*
 * timeline.js —— 波形 + 嘴型块时间轴
 * 所有交互最终都换算成「时间」并通过回调交给 app，时间轴本身不持有播放状态。
 */
(function () {
  const LS = (globalThis.LS = globalThis.LS || {});
  const { VISEMES } = LS.shapes;
  const { formatTimecode } = LS.engine;

  const RULER_H = 30;
  const WAVE_H = 96;
  const LANE_H = 118;
  const PAD_X = 24;
  const EDGE_HIT = 7;

  class TimelineView {
    constructor(canvas, callbacks) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.cb = callbacks;
      this.pxPerSec = 160;
      this.duration = 0;
      this.props = {
        peaks: null, cues: [], segments: [], overlaps: [], selected: new Set(),
        playhead: 0, fps: 24, snap: true, altDuration: null,
        shortIds: new Set(), overIds: new Set(),
      };
      this._drag = null;
      this._bind();
    }

    setProps(patch) {
      Object.assign(this.props, patch);
      this.render();
    }

    setDuration(d) {
      this.duration = Number.isFinite(d) && d > 0 ? d : 0;
      this._resize();
      this.render();
    }

    fitZoom() {
      const w = this.canvas.parentElement.clientWidth - PAD_X * 2;
      if (this.duration > 0) this.pxPerSec = Math.max(12, w / this.duration);
      this._resize();
      this.render();
    }

    zoom(factor, centerX) {
      const old = this.pxPerSec;
      this.pxPerSec = Math.min(1400, Math.max(10, old * factor));
      // 以鼠标位置为中心缩放
      const scroll = this.canvas.parentElement;
      if (centerX != null) {
        const t = (centerX + scroll.scrollLeft - PAD_X) / old;
        this._resize();
        scroll.scrollLeft = t * this.pxPerSec + PAD_X - centerX;
      } else {
        this._resize();
      }
      this.render();
    }

    _contentTimeSpan() {
      let span = this.duration;
      for (const c of this.props.cues) span = Math.max(span, c.end);
      return span;
    }

    _resize() {
      const dpr = globalThis.devicePixelRatio || 1;
      const span = Math.max(this._contentTimeSpan(), 2);
      const logicalW = Math.max(this.canvas.parentElement.clientWidth, span * this.pxPerSec + PAD_X * 2);
      const logicalH = RULER_H + WAVE_H + LANE_H + 18;
      this.canvas.style.width = logicalW + "px";
      this.canvas.style.height = logicalH + "px";
      this.canvas.width = Math.round(logicalW * dpr);
      this.canvas.height = Math.round(logicalH * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.logicalW = logicalW;
      this.logicalH = logicalH;
    }

    x(t) { return PAD_X + t * this.pxPerSec; }
    tAt(x) { return Math.max(0, (x - PAD_X) / this.pxPerSec); }

    /* ---------------- 命中测试 ---------------- */
    _hitCue(x, y) {
      const laneTop = RULER_H + WAVE_H + 8;
      if (y < laneTop || y > laneTop + LANE_H) return null;
      const t = this.tAt(x);
      let best = null;
      for (const c of this.props.cues) {
        if (t >= c.start && t <= c.end) {
          const edge = Math.abs(t - c.start) * this.pxPerSec < EDGE_HIT ? "start"
            : Math.abs(t - c.end) * this.pxPerSec < EDGE_HIT ? "end" : "body";
          if (!best || (edge !== "body" && best.edge === "body")) best = { cue: c, edge };
        }
      }
      return best;
    }

    _bind() {
      const c = this.canvas;
      c.addEventListener("dblclick", (e) => {
        const { x, y } = this._local(e);
        const hit = this._hitCue(x, y);
        if (!hit && y > RULER_H + WAVE_H) this.cb.addCueAt(this.tAt(x));
      });

      c.addEventListener("pointerdown", (e) => {
        c.setPointerCapture(e.pointerId);
        const { x, y } = this._local(e);
        const hit = this._hitCue(x, y);
        if (hit) {
          const additive = e.ctrlKey || e.metaKey || e.shiftKey;
          this.cb.selectCue(hit.cue.id, additive);
          this._drag = {
            mode: hit.edge === "body" ? "move" : "edge-" + hit.edge,
            startX: x,
            orig: this.props.cues.map((q) => ({ id: q.id, start: q.start, end: q.end })),
            movedIds: this.props.selected.has(hit.cue.id)
              ? this.props.cues.filter((q) => this.props.selected.has(q.id)).map((q) => q.id)
              : [hit.cue.id],
            edge: hit.edge,
          };
          return;
        }
        // 空白：准备框选或点击定位
        this._drag = { mode: "marquee-pending", startX: x, startY: y, rect: null };
      });

      c.addEventListener("pointermove", (e) => {
        const { x, y } = this._local(e);
        if (!this._drag) {
          c.style.cursor = this._hitCue(x, y)
            ? (this._hitCue(x, y).edge === "body" ? "grab" : "ew-resize")
            : "text";
          return;
        }
        const d = this._drag;
        if (d.mode === "marquee-pending") {
          if (Math.abs(x - d.startX) > 5 || Math.abs(y - d.startY) > 5) d.mode = "marquee";
          else return;
        }
        if (d.mode === "marquee") {
          d.rect = { x0: Math.min(d.startX, x), x1: Math.max(d.startX, x), y0: RULER_H + WAVE_H, y1: RULER_H + WAVE_H + LANE_H };
          this.render();
          return;
        }
        const dx = (x - d.startX) / this.pxPerSec;
        const entries = d.orig.filter((o) => d.movedIds.includes(o.id)).map((o) => {
          let { start, end } = o;
          if (d.mode === "move") { start = o.start + dx; end = o.end + dx; }
          else if (d.mode === "edge-start") start = o.start + dx;
          else if (d.mode === "edge-end") end = o.end + dx;
          if (this.props.snap) {
            const f = 1 / this.props.fps;
            start = Math.round(start / f) * f;
            end = Math.round(end / f) * f;
          }
          start = Math.max(0, start);
          if (end <= start) end = start + Math.min(0.02, 1 / this.props.fps / 2);
          return { id: o.id, start: Number(start.toFixed(4)), end: Number(end.toFixed(4)) };
        });
        this.cb.dragCues(entries);
      });

      c.addEventListener("pointerup", (e) => {
        const d = this._drag;
        this._drag = null;
        if (!d) return;
        const { x, y } = this._local(e);
        if (d.mode === "marquee-pending") {
          this.cb.seek(this.tAt(x));
        } else if (d.mode === "marquee" && d.rect) {
          const t0 = this.tAt(d.rect.x0), t1 = this.tAt(d.rect.x1);
          const ids = this.props.cues.filter((q) => q.end > t0 && q.start < t1).map((q) => q.id);
          this.cb.selectCues(ids, e.shiftKey);
          d.rect = null;
          this.render();
        }
      });

      c.addEventListener("wheel", (e) => {
        e.preventDefault();
        if (e.shiftKey) {
          this.canvas.parentElement.scrollLeft += e.deltaY;
        } else {
          const rect = c.getBoundingClientRect();
          this.zoom(e.deltaY < 0 ? 1.18 : 1 / 1.18, e.clientX - rect.left);
        }
      }, { passive: false });
    }

    _local(e) {
      const r = this.canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    /* ---------------- 绘制 ---------------- */
    render() {
      const ctx = this.ctx;
      this._resize();
      const W = this.logicalW, H = this.logicalH;
      ctx.clearRect(0, 0, W, H);
      this._drawRuler(ctx, W);
      this._drawWave(ctx);
      this._drawLane(ctx);
      if (this._drag && this._drag.rect) this._drawMarquee(ctx);
      this._drawPlayhead(ctx, H);
    }

    _drawRuler(ctx, W) {
      const top = 0;
      ctx.fillStyle = "#efe9dc";
      ctx.fillRect(0, top, W, RULER_H);
      ctx.strokeStyle = "#d8d2c4";
      ctx.beginPath(); ctx.moveTo(0, RULER_H - 0.5); ctx.lineTo(W, RULER_H - 0.5); ctx.stroke();

      const step = niceStep(this.pxPerSec);
      const t0 = 0;
      const tEnd = this._contentTimeSpan();
      ctx.fillStyle = "#6b675e";
      ctx.font = "10px " + getFont();
      ctx.textAlign = "center";
      for (let t = Math.ceil(t0 / step) * step; t <= tEnd + step; t += step) {
        const x = this.x(t);
        ctx.strokeStyle = "#c9c2b2";
        ctx.beginPath(); ctx.moveTo(x, RULER_H - 8); ctx.lineTo(x, RULER_H); ctx.stroke();
        ctx.fillText(formatTimecode(t, false), x, 12);
        // 小刻度
        for (let k = 1; k < 4; k++) {
          const xt = this.x(t + (step * k) / 4);
          ctx.strokeStyle = "#ddd6c7";
          ctx.beginPath(); ctx.moveTo(xt, RULER_H - 4); ctx.lineTo(xt, RULER_H); ctx.stroke();
        }
      }
    }

    _drawWave(ctx) {
      const top = RULER_H + 2;
      const mid = top + WAVE_H / 2;
      ctx.fillStyle = "#faf7ef";
      ctx.fillRect(0, top, this.logicalW, WAVE_H);
      ctx.strokeStyle = "#d8d2c4";
      ctx.strokeRect(0.5, top + 0.5, this.logicalW - 1, WAVE_H - 1);

      const peaks = this.props.peaks;
      const span = this._contentTimeSpan();
      if (peaks && this.duration > 0) {
        const n = peaks.length;
        ctx.fillStyle = "#8fa6b8";
        for (let i = 0; i < n; i++) {
          const t = (i / n) * this.duration;
          const x = this.x(t);
          const bucketW = Math.max(1, this.pxPerSec * (this.duration / n));
          if (x > this.logicalW) break;
          const [mn, mx] = peaks[i];
          const hMin = -mn * (WAVE_H / 2 - 6);
          const hMax = mx * (WAVE_H / 2 - 6);
          ctx.fillRect(x, mid - hMax, bucketW, Math.max(1, hMax + hMin));
        }
      } else {
        ctx.fillStyle = "#b5ad9c";
        ctx.font = "11px " + getFont();
        ctx.textAlign = "left";
        ctx.fillText("未导入音频（演示工程会生成本地节奏音）", PAD_X, mid - 20);
      }
      // 对照录音长度标记
      if (this.props.altDuration != null && Math.abs(this.props.altDuration - this.duration) > 1e-4) {
        const x = this.x(Math.min(this.props.altDuration, span));
        ctx.save();
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = "#c2452d";
        ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, top + WAVE_H); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "#c2452d";
        ctx.font = "10px " + getFont();
        ctx.textAlign = "center";
        ctx.fillText("对照录音结尾", x, top + 12);
        ctx.restore();
      }
    }

    _drawLane(ctx) {
      const top = RULER_H + WAVE_H + 8;
      ctx.fillStyle = "#f3efe4";
      ctx.fillRect(0, top, this.logicalW, LANE_H);
      ctx.strokeStyle = "#d8d2c4";
      ctx.strokeRect(0.5, top + 0.5, this.logicalW - 1, LANE_H - 1);

      // 帧网格（淡）
      const f = 1 / this.props.fps;
      ctx.strokeStyle = "rgba(181,173,156,.25)";
      ctx.beginPath();
      for (let t = 0; t <= this._contentTimeSpan(); t += f) {
        const x = this.x(t);
        if (x > this.logicalW) break;
        ctx.moveTo(x, top); ctx.lineTo(x, top + LANE_H);
      }
      ctx.stroke();

      // 原始嘴型块
      for (const c of this.props.cues) this._drawCueBlock(ctx, c, top);

      // 重叠阴影带
      for (const ov of this.props.overlaps) {
        const x0 = this.x(ov.start), x1 = this.x(ov.end);
        ctx.save();
        ctx.fillStyle = hatchPattern(ctx, "#d9a82b");
        ctx.fillRect(x0, top + 2, Math.max(2, x1 - x0), 10);
        ctx.restore();
      }

      // 解析后的分段边界（细线 + 过渡区提示）
      const segTop = top + LANE_H - 22;
      for (const s of this.props.segments) {
        const x0 = this.x(s.start);
        const x1 = this.x(s.end);
        if (s.kind === "gap") {
          ctx.fillStyle = "rgba(158,151,138,.35)";
          ctx.fillRect(x0, segTop, Math.max(1, x1 - x0), 16);
          if (x1 - x0 > 26) {
            ctx.fillStyle = "#8a8477";
            ctx.font = "9px " + getFont();
            ctx.textAlign = "center";
            ctx.fillText("A 闭嘴", (x0 + x1) / 2, segTop + 11);
          }
        } else {
          const v = VISEMES[s.viseme] || VISEMES.A;
          ctx.fillStyle = hexA(v.color, 0.35);
          ctx.fillRect(x0, segTop, Math.max(1, x1 - x0), 16);
          // 过渡区渐变
          if (s.transitionEnd > s.transitionStart) {
            const gx0 = this.x(s.transitionStart), gx1 = this.x(s.transitionEnd);
            const grad = ctx.createLinearGradient(gx0, 0, gx1, 0);
            grad.addColorStop(0, hexA(v.color, 0.05));
            grad.addColorStop(1, hexA(v.color, 0.55));
            ctx.fillStyle = grad;
            ctx.fillRect(gx0, segTop, Math.max(1, gx1 - gx0), 16);
          }
        }
        ctx.strokeStyle = "rgba(44,42,38,.35)";
        ctx.beginPath(); ctx.moveTo(x0, segTop); ctx.lineTo(x0, segTop + 16); ctx.stroke();
      }

      // 主录音结束线
      if (this.duration > 0) {
        const x = this.x(this.duration);
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = "#6b675e";
        ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, top + LANE_H); ctx.stroke();
        ctx.restore();
      }
    }

    _drawCueBlock(ctx, c, top) {
      const x0 = this.x(c.start), x1 = this.x(c.end);
      const w = Math.max(2, x1 - x0);
      const v = VISEMES[c.viseme] || VISEMES.A;
      const selected = this.props.selected.has(c.id);
      const blockTop = top + 16, blockH = 72;

      ctx.save();
      ctx.fillStyle = v.color;
      ctx.globalAlpha = 0.92;
      roundRectPath(ctx, x0, blockTop, w, blockH, 5);
      ctx.fill();
      ctx.globalAlpha = 1;

      // 过短 / 超时告警纹理
      if (this.props.shortIds.has(c.id) || this.props.overIds.has(c.id)) {
        ctx.fillStyle = hatchPattern(ctx, this.props.overIds.has(c.id) ? "#b0341f" : "#d9a82b");
        roundRectPath(ctx, x0, blockTop, w, blockH, 5);
        ctx.fill();
      }
      ctx.strokeStyle = selected ? "#c2452d" : "rgba(44,42,38,.45)";
      ctx.lineWidth = selected ? 2.4 : 1;
      roundRectPath(ctx, x0, blockTop, w, blockH, 5);
      ctx.stroke();

      // 左右拖动手柄
      ctx.fillStyle = "rgba(255,255,255,.7)";
      ctx.fillRect(x0, blockTop + blockH / 2 - 10, 3, 20);
      ctx.fillRect(x1 - 3, blockTop + blockH / 2 - 10, 3, 20);

      // 文字
      if (w > 14) {
        ctx.fillStyle = "#fff";
        ctx.font = "bold 12px " + getFont();
        ctx.textAlign = "left";
        ctx.fillText(c.viseme, x0 + 5, blockTop + 16);
        if (w > 52) {
          ctx.font = "9px " + getFont();
          ctx.fillText(v.label, x0 + 5, blockTop + 30);
          ctx.fillText(formatTimecode(c.start, false) + "→" + formatTimecode(c.end, false), x0 + 5, blockTop + blockH - 8);
        }
      }
      ctx.restore();
    }

    _drawPlayhead(ctx, H) {
      const x = this.x(this.props.playhead);
      ctx.save();
      ctx.strokeStyle = "#c2452d";
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
      ctx.fillStyle = "#c2452d";
      ctx.beginPath();
      ctx.moveTo(x - 6, 0); ctx.lineTo(x + 6, 0); ctx.lineTo(x, 8); ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    _drawMarquee(ctx) {
      const r = this._drag.rect;
      ctx.save();
      ctx.fillStyle = "rgba(194,69,45,.12)";
      ctx.strokeStyle = "#c2452d";
      ctx.setLineDash([4, 3]);
      ctx.fillRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
      ctx.strokeRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
      ctx.restore();
    }

    scrollToTime(t) {
      const scroll = this.canvas.parentElement;
      const x = this.x(t);
      if (x < scroll.scrollLeft + PAD_X || x > scroll.scrollLeft + scroll.clientWidth - PAD_X) {
        scroll.scrollLeft = x - scroll.clientWidth / 2;
      }
    }
  }

  function niceStep(pxPerSec) {
    const targetPx = 90;
    const raw = targetPx / pxPerSec;
    const pow = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / pow;
    const step = n >= 5 ? 5 * pow : n >= 2 ? 2 * pow : pow;
    return step;
  }

  function getFont() {
    return '"PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif';
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  let _hatch = null;
  function hatchPattern(ctx, color) {
    if (_hatch && _hatch.color === color) return _hatch.pat;
    const c = document.createElement("canvas");
    c.width = c.height = 8;
    const g = c.getContext("2d");
    g.strokeStyle = color;
    g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(-2, 10); g.lineTo(10, -2); g.moveTo(2, 10); g.lineTo(10, 2); g.stroke();
    _hatch = { color, pat: ctx.createPattern(c, "repeat") };
    return _hatch.pat;
  }

  function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  LS.timeline = { TimelineView };
})();
