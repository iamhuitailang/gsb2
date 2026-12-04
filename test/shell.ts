/**
 * 浏览器验证页共用的应用外壳。
 * 正式入口 index.html 自带完整 DOM；smoke/preset/shot4/export/png 等
 * headless 验证页通过 mountAppShell() 注入同一份结构，避免 HTML 重复维护。
 */
export function appShellHtml(): string {
  return `
    <div id="app">
      <header class="topbar">
        <h1>皮影戏排位预览</h1>
        <div class="rule-note" id="ruleNote"></div>
        <div class="topbar-actions">
          <label class="file-btn">导入场景<input id="importScene" type="file" hidden /></label>
          <button id="exportSceneBtn">导出场景 JSON</button>
          <button id="exportFrameBtn" class="primary">导出当前帧</button>
        </div>
      </header>
      <main class="layout">
        <section class="canvas-col">
          <div class="canvas-card">
            <div class="canvas-card-head"><h2>后台俯视图</h2><span class="hint"></span></div>
            <canvas id="topCanvas"></canvas>
          </div>
          <div class="canvas-card">
            <div class="canvas-card-head"><h2>幕上成像</h2><span class="hint"></span></div>
            <canvas id="screenCanvas"></canvas>
          </div>
          <div class="canvas-card timeline-card">
            <div class="timeline-row">
              <button id="playBtn">▶ 播放</button>
              <span class="time-label">时间 <b id="timeLabel">0.00</b> 拍</span>
              <span class="hint" id="timelineHint"></span>
            </div>
            <canvas id="timelineCanvas"></canvas>
          </div>
        </section>
        <aside class="side-col">
          <div class="panel"><h3>小样与场景</h3><div class="btn-grid" id="presetBtns"></div></div>
          <div class="panel">
            <h3>剪影片</h3>
            <ul id="pieceList" class="piece-list"></ul>
            <div class="btn-grid">
              <button id="hideOthersBtn">只看选中</button>
              <button id="showAllBtn">全部显示</button>
              <button id="swapDepthBtn">前后对调</button>
            </div>
          </div>
          <div class="panel"><h3>选中形参数</h3><div id="pieceEditor" class="piece-editor"></div></div>
          <div class="panel"><h3>光源</h3><div id="lightEditor" class="piece-editor"></div></div>
          <div class="panel"><h3>点查</h3><div id="queryPanel" class="query-panel"></div></div>
          <div class="panel"><h3>报告</h3><div id="reportPanel" class="report-panel"></div></div>
        </aside>
      </main>
    </div>`;
}

export function mountAppShell(containerId = 'app-slot'): void {
  const slot = document.getElementById(containerId);
  if (slot) slot.innerHTML = appShellHtml();
}
