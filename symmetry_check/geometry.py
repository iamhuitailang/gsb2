"""对称轴的几何表示与反射计算。

坐标约定：像素中心为整数坐标，x 向右、y 向下，图像中心
``c = ((W-1)/2, (H-1)/2)``。

轴用两个参数表示（相对图像中心）：

* ``theta_deg``：轴相对竖直方向的倾角。轴方向单位向量
  ``u = (sin θ, cos θ)``，法向 ``n = (cos θ, -sin θ)``；
* ``offset``：轴相对图像中心沿法向 ``n`` 的平移量（像素），
  轴经过点 ``p0 = c + offset * n``。

θ=0、offset=0 即过图像中心的竖直轴。
"""

from __future__ import annotations

from dataclasses import dataclass
import math
import numpy as np


@dataclass(frozen=True)
class Axis:
    """一条镜像对称轴。"""

    theta_deg: float
    offset: float

    def theta_rad(self) -> float:
        return math.radians(self.theta_deg)

    def direction(self) -> np.ndarray:
        """轴方向单位向量 u，形状 (2,)。"""
        a = self.theta_rad()
        return np.array([math.sin(a), math.cos(a)])

    def normal(self) -> np.ndarray:
        """轴法向单位向量 n，形状 (2,)。"""
        a = self.theta_rad()
        return np.array([math.cos(a), -math.sin(a)])

    def point_on(self, center: np.ndarray) -> np.ndarray:
        """轴上的基准点 p0 = center + offset*n。"""
        return np.asarray(center, dtype=float) + self.offset * self.normal()

    def reflection_matrix(self) -> np.ndarray:
        """2x2 反射矩阵 R，满足 p' = R(p-p0)+p0。"""
        n = self.normal()
        return np.eye(2) - 2.0 * np.outer(n, n)

    def reflect_points(self, points: np.ndarray,
                       center: np.ndarray) -> np.ndarray:
        """把一组点 (N,2) 沿该轴镜像。"""
        pts = np.atleast_2d(np.asarray(points, dtype=float))
        p0 = self.point_on(center)
        r = self.reflection_matrix()
        return (pts - p0) @ r.T + p0

    def describe(self) -> str:
        return f"θ={self.theta_deg:+.3f}°, t={self.offset:+.2f}px"


def axis_from_point_pairs(pairs: np.ndarray,
                          center: np.ndarray) -> Axis:
    """由若干镜像点对反推对称轴（合成数据的地面真值用）。

    每一对 (p, q) 互为镜像：中点在轴上，轴方向与 (q-p) 垂直。
    多对点时取角度（小角展开后）和偏移的均值。
    """
    pairs = np.asarray(pairs, dtype=float)
    if pairs.ndim != 2 or pairs.shape[1] != 4:
        raise ValueError("pairs 形状应为 (N, 4)，每行 x1,y1,x2,y2")
    thetas, offsets = [], []
    center = np.asarray(center, dtype=float)
    for x1, y1, x2, y2 in pairs:
        p, q = np.array([x1, y1]), np.array([x2, y2])
        mid = 0.5 * (p + q)
        diff = q - p
        # 轴方向与连线垂直
        u = np.array([-diff[1], diff[0]])
        u /= np.linalg.norm(u)
        # 统一方向：让 u 的 y 分量为正，与 (sin,cos) 约定一致
        if u[1] < 0:
            u = -u
        theta = math.degrees(math.atan2(u[0], u[1]))
        n = np.array([math.cos(math.radians(theta)),
                      -math.sin(math.radians(theta))])
        thetas.append(theta)
        offsets.append(float((mid - center) @ n))
    # 角度都在 0 附近，直接平均即可；超出 ±90° 时先展开
    arr = np.unwrap(np.radians(thetas))
    theta = math.degrees(float(np.mean(arr)))
    return Axis(theta_deg=theta, offset=float(np.mean(offsets)))


def rotate_points(points: np.ndarray, angle_deg: float,
                  center: np.ndarray) -> np.ndarray:
    """与 PIL Image.rotate 同方向（画面上逆时针）的点变换。

    像素坐标 y 向下，因此矩阵为 [[c, s], [-s, c]]。
    """
    a = math.radians(angle_deg)
    c, s = math.cos(a), math.sin(a)
    q = np.array([[c, s], [-s, c]])
    pts = np.atleast_2d(np.asarray(points, dtype=float))
    return (pts - center) @ q.T + center
