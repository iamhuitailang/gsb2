"""分析配置的数据结构与 JSON 读写。

配置示例见 config.example.json。一次分析运行的配置会被原样复制进运行目录,
重新设置取样范围后属于一次新的运行, 旧结果不会混入(见 pipeline.py)。
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from pathlib import Path


@dataclass
class Patch:
    """一个灰块采样框, 坐标为像素 (x0, y0) 到 (x1, y1), 左闭右开。"""

    name: str
    x0: int
    y0: int
    x1: int
    y1: int
    # 标称灰阶(可选): 有参考板标称值时用于报告灰度偏差, 没有则留空
    nominal: float | None = None

    def __post_init__(self) -> None:
        if not (self.x0 < self.x1 and self.y0 < self.y1):
            raise ValueError(f"采样框 {self.name} 坐标无效: {self}")

    @property
    def area(self) -> int:
        return (self.x1 - self.x0) * (self.y1 - self.y0)


@dataclass
class Group:
    """一组同机位、同尺寸的灰度图(一次扫描的多帧)。"""

    name: str
    image_dir: str
    # 匹配目录内文件的 glob 模式, 默认常见灰度图后缀
    pattern: str = "*.png"


@dataclass
class Exclusions:
    """手动排除项。被排除的帧/块不参与统计与拟合。"""

    # 帧排除: 按文件路径或文件名匹配(命中任一即可), 例如 ["shot_07.png"]
    frames: list[str] = field(default_factory=list)
    # 灰块排除: 按 Patch.name 匹配, 例如 ["patch_10"]
    patches: list[str] = field(default_factory=list)


@dataclass
class AnalysisConfig:
    patches: list[Patch]
    groups: list[Group]
    exclusions: Exclusions = field(default_factory=Exclusions)
    # 单帧底色去除的多项式阶数: 0=只减块均值, 1=平面(默认), 2=二次曲面
    shading_degree: int = 1
    # 饱和判定: 块内达到该灰度级(含)的像素占比超过 sat_frac 即判不可信
    sat_level: int = 64500
    sat_frac: float = 0.01
    # 帧间位移判定阈值(像素, 亚像素估计): 超过则该帧判不可信
    shift_tol: float = 0.5
    # 输出运行目录的根目录
    output_root: str = "runs"

    def __post_init__(self) -> None:
        if self.shading_degree not in (0, 1, 2):
            raise ValueError("shading_degree 只支持 0/1/2")
        names = [p.name for p in self.patches]
        if len(names) != len(set(names)):
            raise ValueError("采样框名称必须唯一")
        gnames = [g.name for g in self.groups]
        if len(gnames) != len(set(gnames)):
            raise ValueError("分组名称必须唯一")

    # ---- JSON 读写 ----

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, obj: dict) -> "AnalysisConfig":
        patches = [Patch(**p) for p in obj["patches"]]
        groups = [Group(**g) for g in obj["groups"]]
        exclusions = Exclusions(**obj.get("exclusions", {}))
        known = {
            "patches",
            "groups",
            "exclusions",
            "shading_degree",
            "sat_level",
            "sat_frac",
            "shift_tol",
            "output_root",
        }
        kwargs = {k: v for k, v in obj.items() if k in known}
        return cls(patches=patches, groups=groups, exclusions=exclusions, **{
            k: v for k, v in kwargs.items()
            if k not in ("patches", "groups", "exclusions")
        })

    @classmethod
    def load(cls, path: str | Path) -> "AnalysisConfig":
        with open(path, "r", encoding="utf-8") as f:
            return cls.from_dict(json.load(f))

    def save(self, path: str | Path) -> None:
        Path(path).write_text(
            json.dumps(self.to_dict(), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
