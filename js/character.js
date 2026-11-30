/*
 * character.js —— 二维纸片小人
 * 全部用 Canvas 路径程序化绘制（纸片拼贴风格），不使用任何图片或外部素材。
 * 嘴部由 shapes.js 的四个连续参数驱动，过渡时自动插值。
 */
(function () {
  const LS = (globalThis.LS = globalThis.LS || {});

  function drawCharacter(canvas, mouth, opts = {}) {
    const dpr = globalThis.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || canvas.width;
    const cssH = canvas.clientHeight || canvas.height;
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const cx = cssW / 2;
    const headW = cssW * 0.62;
    const headH = cssH * 0.62;
    const headX = cx - headW / 2;
    const headY = cssH * 0.12;

    // ---- 身体（纸片衣领 + 梯形上身） ----
    ctx.fillStyle = "#dcc9a8";
    ctx.strokeStyle = "#8d7f63";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - headW * 0.42, cssH);
    ctx.lineTo(cx - headW * 0.28, headY + headH * 0.86);
    ctx.lineTo(cx + headW * 0.28, headY + headH * 0.86);
    ctx.lineTo(cx + headW * 0.42, cssH);
    ctx.closePath();
    ctx.fill(); ctx.stroke();

    // 衣领三角（纸片层叠感）
    ctx.fillStyle = "#cbb48d";
    ctx.beginPath();
    ctx.moveTo(cx - headW * 0.2, headY + headH * 0.84);
    ctx.lineTo(cx, headY + headH * 0.98);
    ctx.lineTo(cx + headW * 0.2, headY + headH * 0.84);
    ctx.closePath();
    ctx.fill(); ctx.stroke();

    // ---- 头（略带不规则的纸片圆） ----
    ctx.fillStyle = "#f6e7c8";
    ctx.beginPath();
    ctx.moveTo(headX + headW * 0.5, headY);
    ctx.bezierCurveTo(headX + headW * 0.92, headY, headX + headW, headY + headH * 0.28,
      headX + headW, headY + headH * 0.52);
    ctx.bezierCurveTo(headX + headW, headY + headH * 0.82, headX + headW * 0.8, headY + headH,
      headX + headW * 0.5, headY + headH);
    ctx.bezierCurveTo(headX + headW * 0.18, headY + headH, headX, headY + headH * 0.8,
      headX, headY + headH * 0.5);
    ctx.bezierCurveTo(headX, headY + headH * 0.22, headX + headW * 0.12, headY,
      headX + headW * 0.5, headY);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // ---- 头发纸片 ----
    ctx.fillStyle = "#5c4a36";
    ctx.beginPath();
    ctx.moveTo(headX + headW * 0.16, headY + headH * 0.26);
    ctx.lineTo(headX + headW * 0.22, headY + headH * 0.05);
    ctx.lineTo(headX + headW * 0.4, headY + headH * 0.16);
    ctx.lineTo(headX + headW * 0.58, headY + headH * 0.03);
    ctx.lineTo(headX + headW * 0.72, headY + headH * 0.17);
    ctx.lineTo(headX + headW * 0.86, headY + headH * 0.1);
    ctx.lineTo(headX + headW * 0.84, headY + headH * 0.3);
    ctx.quadraticCurveTo(cx, headY + headH * 0.16, headX + headW * 0.16, headY + headH * 0.26);
    ctx.closePath();
    ctx.fill();

    // ---- 眼睛（随张嘴轻微眨眼缩放） ----
    const eyeY = headY + headH * 0.44;
    const eyeDX = headW * 0.2;
    const eyeR = headW * 0.045 * (1 - mouth.open * 0.15);
    ctx.fillStyle = "#2c2a26";
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.ellipse(cx + side * eyeDX, eyeY, eyeR, eyeR * 1.15, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    // 腮红
    ctx.fillStyle = "rgba(194, 69, 45, 0.18)";
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.ellipse(cx + side * headW * 0.28, headY + headH * 0.58, headW * 0.07, headW * 0.045, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    drawMouth(ctx, cx, headY + headH * 0.72, headW, mouth);
  }

  function drawMouth(ctx, cx, cy, headW, m) {
    const maxW = headW * 0.44;
    const maxH = headW * 0.4;
    const w = maxW * (0.3 + 0.7 * m.width);
    const h = maxH * m.open;
    const lip = Math.max(2.2, headW * 0.018);
    ctx.lineWidth = lip;
    ctx.strokeStyle = "#7a4a3c";
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // 咬唇（G）：上唇被牙齿盖住一块
    if (m.bite > 0.05) {
      ctx.fillStyle = "#f6e7c8";
      ctx.strokeStyle = "#7a4a3c";
      ctx.beginPath();
      const bw = w * (0.9 - m.bite * 0.25);
      roundRectPath(ctx, cx - bw / 2, cy - lip * 1.6, bw, lip * 2.6, lip);
      ctx.fill(); ctx.stroke();
    }

    if (h < 1.5) {
      // 闭嘴：一条微笑线
      ctx.beginPath();
      ctx.moveTo(cx - w / 2, cy);
      ctx.quadraticCurveTo(cx, cy + headW * 0.05 * (0.4 + m.width * 0.6), cx + w / 2, cy);
      ctx.stroke();
      return;
    }

    if (m.round > 0.15) {
      // 拢圆：椭圆孔洞
      ctx.fillStyle = "#4a241d";
      ctx.beginPath();
      ctx.ellipse(cx, cy, w * 0.5, h * 0.55, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // 纸片嘴唇外圈
      ctx.beginPath();
      ctx.ellipse(cx, cy, w * 0.5 + lip * 0.6, h * 0.55 + lip * 0.6, 0, 0, Math.PI * 2);
      ctx.stroke();
      return;
    }

    // 张嘴：上唇弧 + 口腔（深色纸片）+ 舌头
    ctx.fillStyle = "#4a241d";
    ctx.beginPath();
    ctx.moveTo(cx - w / 2, cy);
    ctx.quadraticCurveTo(cx, cy - h * 0.55, cx + w / 2, cy);
    ctx.quadraticCurveTo(cx, cy + h * 1.05, cx - w / 2, cy);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // 舌头
    if (m.open > 0.25) {
      ctx.fillStyle = "#c26a5d";
      ctx.beginPath();
      ctx.ellipse(cx, cy + h * 0.55, w * 0.32, h * 0.26, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    // 上牙纸片
    if (m.open > 0.3) {
      ctx.fillStyle = "#fdf8ec";
      ctx.beginPath();
      roundRectPath(ctx, cx - w * 0.34, cy - h * 0.12, w * 0.68, Math.max(2, h * 0.16), 2);
      ctx.fill();
    }
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // 供逐帧预览使用：在独立离屏 canvas 上画一帧
  function renderFrame(canvas, mouth, opts) {
    drawCharacter(canvas, mouth, opts);
  }

  LS.character = { drawCharacter, renderFrame };
})();
