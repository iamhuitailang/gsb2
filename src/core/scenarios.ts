import type { Scenario } from "./types.js";

/**
 * 主演示场景。
 * 画布 320x240, 6 张半透明圆角卡片, z 序为数组下标(越小越靠下)。
 * 帧序列刻意覆盖: 前景移开露出底层、一帧两处变化(相叠/分开)、
 * 删除、换前后顺序、改透明度, 以及图外裁剪。
 */
export const mainScenario: Scenario = {
  id: "main",
  name: "半透明卡片脏矩形对照",
  width: 320,
  height: 240,
  background: { r: 245, g: 246, b: 248 },
  initialCards: [
    {
      id: "base",
      label: "底层卡片",
      x: 24,
      y: 150,
      w: 150,
      h: 70,
      radius: 12,
      fill: { r: 46, g: 125, b: 255 },
      alpha: 0.55,
    },
    {
      id: "top",
      label: "前景卡片",
      x: 60,
      y: 120,
      w: 110,
      h: 70,
      radius: 12,
      fill: { r: 255, g: 159, b: 28 },
      alpha: 0.5,
    },
    {
      id: "left",
      label: "左卡",
      x: 200,
      y: 30,
      w: 80,
      h: 60,
      radius: 10,
      fill: { r: 38, g: 198, b: 129 },
      alpha: 0.6,
    },
    {
      id: "right",
      label: "右卡",
      x: 230,
      y: 70,
      w: 80,
      h: 60,
      radius: 10,
      fill: { r: 214, g: 51, b: 132 },
      alpha: 0.45,
    },
    {
      id: "swap-a",
      label: "互换卡A",
      x: 30,
      y: 30,
      w: 70,
      h: 55,
      radius: 10,
      fill: { r: 120, g: 80, b: 220 },
      alpha: 0.5,
    },
    {
      id: "swap-b",
      label: "互换卡B",
      x: 60,
      y: 45,
      w: 70,
      h: 55,
      radius: 10,
      fill: { r: 255, g: 99, b: 71 },
      alpha: 0.5,
    },
  ],
  frames: [
    {
      index: 0,
      title: "初始场景",
      note: "6 张半透明卡片按初始 z 序叠放, 两种模式都全量画出。",
      events: [],
      cards: [],
    },
    {
      index: 1,
      title: "前景移开, 露出底层",
      note: "前景卡片向右上方移走: 旧位置必须重画, 才能露出底下的蓝色卡片而不是旧影子。",
      events: [{ kind: "move", id: "top", x: 190, y: 150 }],
      cards: [],
    },
    {
      index: 2,
      title: "一帧两处变化且区域相叠",
      note: "左卡与右卡同时移动, 两个脏矩形在画布上重叠, 重叠像素只重画一次。",
      events: [
        { kind: "move", id: "left", x: 205, y: 45 },
        { kind: "move", id: "right", x: 220, y: 85 },
      ],
      cards: [],
    },
    {
      index: 3,
      title: "一帧两处变化且区域分开",
      note: "同时改两张互不接触卡片的透明度, 两个脏矩形完全分开, 重画面积为两者之和。",
      events: [
        { kind: "alpha", id: "base", alpha: 0.85 },
        { kind: "alpha", id: "left", alpha: 0.25 },
      ],
      cards: [],
    },
    {
      index: 4,
      title: "两张透明卡片互换前后顺序",
      note: "位置完全不动, 只交换 swap-a 与 swap-b 的 z 序, 重叠区域混合结果改变。",
      events: [{ kind: "reorder", id: "swap-b", toIndex: 4 }],
      cards: [],
    },
    {
      index: 5,
      title: "删除最上层卡片",
      note: "删除 right 卡片, 只需重画它的包围盒, 底色与下层卡片在区域内重新合成。",
      events: [{ kind: "delete", id: "right" }],
      cards: [],
    },
    {
      index: 6,
      title: "移动到图外 + 另一处分开的变化",
      note: "top 卡片部分移出画布边界, 图外面积按实际裁剪剔除; 同时改 swap-a 透明度。",
      events: [
        { kind: "move", id: "top", x: 285, y: 195 },
        { kind: "alpha", id: "swap-a", alpha: 0.9 },
      ],
      cards: [],
    },
    {
      index: 7,
      title: "空帧(无事件)",
      note: "本帧没有任何事件, 局部模式一块像素都不重画, 与全量结果仍应逐像素一致。",
      events: [],
      cards: [],
    },
  ],
};

export const scenarios: Scenario[] = [mainScenario];
