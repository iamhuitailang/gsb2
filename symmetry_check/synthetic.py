"""带固定标记的合成贴图（需求 4）。

生成流程：

1. ``build_base`` 造一张关于竖直轴 *严格* 对称的 RGBA 图，左右各放
   两个固定标记（圆点、圆环），记录镜像点对；
2. ``make_rotated`` 整体旋转一个已知角度，旋转后点对仍互为镜像，
   由点对反推出真实轴，作为角度/位置估计的核对标准；
3. ``make_notched`` 在旋转版的一侧抹掉一块已知椭圆，记录真实缺口掩膜；
4. ``make_asymmetric`` 制造一处明显不对称，作为“不能被误判为对称”的对照。
"""

from __future__ import annotations

from dataclasses import dataclass
import numpy as np
from PIL import Image, ImageDraw

from .geometry import axis_from_point_pairs, rotate_points, Axis
from .imaging import image_center


CANVAS = 520          # 旋转用大画布
AXIS_X0 = 260.0       # 基础图的竖直轴（也是画布中心）


@dataclass
class Synthetic:
    image: np.ndarray
    name: str
    center: np.ndarray
    true_axis: Axis | None
    marker_pairs: np.ndarray       # (N,4): x1,y1,x2,y2
    missing_mask: np.ndarray | None
    missing_side: str | None
    note: str

    def save(self, path: str) -> None:
        Image.fromarray(self.image, mode="RGBA").save(path)


def _disc(h: int, w: int, cx: float, cy: float, r: float) -> np.ndarray:
    yy, xx = np.mgrid[0:h, 0:w]
    return (xx - cx) ** 2 + (yy - cy) ** 2 <= r ** 2


def _fill_disc(img: np.ndarray, cx: float, cy: float, r: float,
               color: tuple[int, int, int]) -> None:
    m = _disc(*img.shape[:2], cx, cy, r)
    img[m, :3] = color
    img[m, 3] = 255


def _fill_ring(img: np.ndarray, cx: float, cy: float, r: float,
               width: float, color: tuple[int, int, int]) -> None:
    m = (_disc(*img.shape[:2], cx, cy, r)
         & ~_disc(*img.shape[:2], cx, cy, r - width))
    img[m, :3] = color
    img[m, 3] = 255


def build_base() -> Synthetic:
    """严格左右对称的基础图，固定标记点对写死在同一坐标上。"""
    size = CANVAS
    img = np.zeros((size, size, 4), dtype=np.uint8)
    im = Image.fromarray(img, mode="RGBA")
    d = ImageDraw.Draw(im)

    # 主体：胖椭圆 + 横向圆角“手臂” + 小底座，全部关于 x=AXIS_X0 对称
    d.ellipse((150, 150, 370, 400), fill=(120, 170, 230, 255))
    d.rounded_rectangle((120, 250, 400, 300), radius=22,
                        fill=(120, 170, 230, 255))
    d.rounded_rectangle((215, 380, 305, 430), radius=14,
                        fill=(90, 140, 200, 255))
    # 中心线两侧对称的小方块
    for dx in (35, 70):
        d.rectangle((AXIS_X0 - dx - 8, 200, AXIS_X0 - dx + 8, 216),
                    fill=(240, 200, 90, 255))
        d.rectangle((AXIS_X0 + dx - 8, 200, AXIS_X0 + dx + 8, 216),
                    fill=(240, 200, 90, 255))

    img = np.array(im)  # np.array 得到可写副本（np.asarray 对 PIL 图是只读的）

    # 固定标记（左/右各一套，坐标严格关于 AXIS_X0 镜像）
    pairs = np.array([
        # 红色实心圆
        [205.0, 220.0, 315.0, 220.0],
        # 黄色圆环
        [190.0, 330.0, 330.0, 330.0],
    ])
    for x1, y1, x2, y2 in pairs:
        _fill_disc(img, x1, y1, 11, (220, 70, 70))
        _fill_disc(img, x2, y2, 11, (220, 70, 70))
    _fill_ring(img, 190, 330, 13, 4, (245, 210, 60))
    _fill_ring(img, 330, 330, 13, 4, (245, 210, 60))

    center = image_center(img)
    return Synthetic(
        image=img, name="base_symmetric", center=center,
        true_axis=Axis(0.0, 0.0), marker_pairs=pairs,
        missing_mask=None, missing_side=None,
        note="严格左右对称的基础贴图（竖直轴过中心）")


def _rotate_rgba(img: np.ndarray, angle: float) -> np.ndarray:
    im = Image.fromarray(img, mode="RGBA")
    rot = im.rotate(angle, resample=Image.BICUBIC, expand=False,
                    fillcolor=(0, 0, 0, 0))
    return np.array(rot)


def make_rotated(angle: float = 8.0) -> Synthetic:
    """整体旋转已知角度，点对随动，真实轴由点对反推。"""
    base = build_base()
    rot = _rotate_rgba(base.image, angle)
    pts = base.marker_pairs.reshape(-1, 2)
    moved = rotate_points(pts, angle, base.center)
    pairs = moved.reshape(-1, 4)
    true_axis = axis_from_point_pairs(pairs, base.center)
    return Synthetic(
        image=rot, name=f"rotated_{angle:g}deg", center=base.center,
        true_axis=true_axis, marker_pairs=pairs,
        missing_mask=None, missing_side=None,
        note=f"整体旋转 {angle}°（画面逆时针），标记点对仍互为镜像")


def make_notched(angle: float = 8.0,
                 notch_xy: tuple[float, float] = (320.0, 265.0),
                 notch_radii: tuple[float, float] = (34.0, 26.0),
                 ) -> Synthetic:
    """在旋转版的一侧抹掉一块椭圆，返回真实缺口掩膜与所在侧。"""
    rot = make_rotated(angle)
    h, w = rot.image.shape[:2]
    # 缺口中心随旋转变换（与画面同变换，保证它确实落在原一侧的图案上）
    nc = rotate_points(np.array([notch_xy]), angle, rot.center)[0]
    yy, xx = np.mgrid[0:h, 0:w]
    ell = (((xx - nc[0]) / notch_radii[0]) ** 2
           + ((yy - nc[1]) / notch_radii[1]) ** 2 <= 1)
    content = rot.image[..., 3] > 16
    missing = ell & content          # 只统计真正抹掉的不透明像素
    rot.image[ell, 3] = 0
    rot.image[ell, :3] = 0

    # 用真实轴的法向带符号距离判定缺口在 +n 还是 -n 侧
    n = rot.true_axis.normal()
    p0 = rot.true_axis.point_on(rot.center)
    side = "+n" if (nc - p0) @ n > 0 else "-n"
    rot.missing_mask = missing
    rot.missing_side = side
    rot.name = f"notched_{angle:g}deg"
    rot.note = (f"旋转 {angle}° 后在 {side} 侧抹掉椭圆一块，"
                f"真实缺口 {int(missing.sum())} px")
    return rot


def make_asymmetric() -> Synthetic:
    """明显不对称的对照：一侧改色 + 多一个独有的凸起。"""
    base = build_base()
    img = base.image.copy()
    im = Image.fromarray(img, mode="RGBA")
    d = ImageDraw.Draw(im)
    # 左半手臂改成高饱和绿色，右半保持蓝色（RGB 差异约 150）
    d.rounded_rectangle((120, 250, 255, 300), radius=22,
                        fill=(0, 210, 0, 255))
    # 左半的固定标记换成紫色，右半仍是红色（标记是最醒目的锚点）
    for x1, y1, _, _ in base.marker_pairs:
        d.ellipse((x1 - 12, y1 - 12, x1 + 12, y1 + 12),
                  fill=(170, 0, 220, 255))
    # 右侧多出一个独有的大圆形凸起（左侧无对应物）
    d.ellipse((350, 315, 410, 375), fill=(230, 110, 30, 255))
    img = np.array(im)  # np.array 得到可写副本（np.asarray 对 PIL 图是只读的）
    return Synthetic(
        image=img, name="asymmetric_control", center=base.center,
        true_axis=None, marker_pairs=base.marker_pairs,
        missing_mask=None, missing_side=None,
        note="故意不对称的对照图：左半改色且右侧多一块，不应通过对称检验")


def build_all(angle: float = 8.0) -> list[Synthetic]:
    return [build_base(), make_rotated(angle),
            make_notched(angle), make_asymmetric()]
