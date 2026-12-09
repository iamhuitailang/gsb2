export function fixture({ config, stage, button, report, metric }) {
  const canvas = document.createElement('canvas');
  canvas.width = 720;
  canvas.height = 350;
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', config.unit + '观察图');
  stage.append(canvas);
  const ctx = canvas.getContext('2d', { alpha: false });
  const scene = Array.from({ length: 96000 }, (_, i) => ({
    id: i + 1, x: (i * 97) % 2400, y: (i * 43) % 1200,
    layer: i % 5, heat: (i * 13 + 7) % 130,
  }));
  let x = 0, y = 0, zoom = 1, revision = 0, layer = 4, threshold = 30;
  let center;
  function render(capture) {
    metric('canvas-draw', () => {
      ctx.fillStyle = '#e9efed';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      for (const dot of scene) {
        const screenX = (dot.x - capture.x) * capture.zoom;
        const screenY = (dot.y - capture.y) * capture.zoom;
        if (dot.layer > capture.layer || dot.heat < capture.threshold) continue;
        ctx.fillStyle = ['#173e41', '#253c72', '#ad5031', '#8c6930', '#4a7e65'][dot.layer];
        ctx.fillRect(screenX, screenY, 2 * capture.zoom + dot.layer, 2 * capture.zoom + dot.layer);
      }
    });
    center = capture;
    report('视野 ' + capture.x + ',' + capture.y + ' · ' + capture.zoom + '倍', {
      x: capture.x, y: capture.y, zoom: capture.zoom, frame: capture.revision, layer: capture.layer, threshold: capture.threshold,
    });
  }
  function change() {
    const capture = { x, y, zoom, layer, threshold, revision: ++revision };
    setTimeout(() => render(capture), capture.revision % 2 ? 300 : 35);
  }
  button('left', '平移一格', () => { x += 160; y += 30; change(); });
  button('change', ['再移一格', '切换叠层', '缩放到2倍', '换一张色版', '抬高阈值'][config.mode], () => {
    if (config.mode === 0) x += 160;
    if (config.mode === 1) layer = layer === 4 ? 2 : 4;
    if (config.mode === 2) zoom = zoom === 1 ? 2 : 1;
    if (config.mode === 3) { x += 256; layer = 3; }
    if (config.mode === 4) threshold += 30;
    change();
  });
  canvas.addEventListener('click', event => {
    const targetX = Math.round(center.x + event.offsetX / center.zoom);
    const targetY = Math.round(center.y + event.offsetY / center.zoom);
    const hit = scene.find(dot => Math.abs(dot.x - targetX) <= 3 && Math.abs(dot.y - targetY) <= 3);
    report(hit ? config.unit + ' ' + hit.id : '该点无数据', { hit: hit?.id ?? '', targetX, targetY });
  });
  render({ x, y, zoom, layer, threshold, revision });
}
