// 画布视图：缩放与平移。所有吸附与拖动判定都在世界坐标(mm)下进行，
// 屏幕坐标只在「指针事件入口」和「SVG 变换」两处换算，保证任意倍率下
// 吸附提示与实际落点是同一世界位置（需求 4）。

export class Viewport {
  constructor(svg, worldGroup) {
    this.svg = svg;
    this.worldGroup = worldGroup;
    this.zoom = 1;
    this.x = 0; // 世界原点在屏幕上的偏移(px)
    this.y = 0;
    this.minZoom = 0.2;
    this.maxZoom = 5;
  }

  apply() {
    this.worldGroup.setAttribute('transform', `translate(${this.x} ${this.y}) scale(${this.zoom})`);
  }

  /** 指针事件的 client 坐标 -> SVG 屏幕坐标(px，相对 svg 左上角) */
  toSvgPoint(event) {
    const rect = this.svg.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  /** 屏幕 px -> 世界 mm */
  screenToWorld(p) {
    return { x: p.x / this.zoom - this.x / this.zoom, y: p.y / this.zoom - this.y / this.zoom };
  }

  /** 世界 mm -> 屏幕 px */
  worldToScreen(p) {
    return { x: p.x * this.zoom + this.x, y: p.y * this.zoom + this.y };
  }

  /** 屏幕像素位移 -> 世界 mm 位移 */
  screenDeltaToWorld(d) {
    return { x: d.x / this.zoom, y: d.y / this.zoom };
  }

  setZoom(z, centerScreen) {
    const before = this.screenToWorld(centerScreen);
    this.zoom = clamp(z, this.minZoom, this.maxZoom);
    // 以指针为锚点缩放：锚点的世界坐标在缩放前后保持不动
    this.x = centerScreen.x - before.x * this.zoom;
    this.y = centerScreen.y - before.y * this.zoom;
    this.apply();
  }

  zoomBy(factor, centerScreen) {
    this.setZoom(this.zoom * factor, centerScreen);
  }

  panBy(screenDx, screenDy) {
    this.x += screenDx;
    this.y += screenDy;
    this.apply();
  }

  /** 适配整张画板到视口 */
  fitRect(worldW, worldH, padding = 40) {
    const rect = this.svg.getBoundingClientRect();
    const zx = (rect.width - padding * 2) / worldW;
    const zy = (rect.height - padding * 2) / worldH;
    this.zoom = clamp(Math.min(zx, zy), this.minZoom, this.maxZoom);
    this.x = (rect.width - worldW * this.zoom) / 2;
    this.y = (rect.height - worldH * this.zoom) / 2;
    this.apply();
  }

  reset() {
    this.zoom = 1;
    const rect = this.svg.getBoundingClientRect();
    this.x = 24;
    this.y = Math.max(24, (rect.height - 297) / 2);
    this.apply();
  }
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}
