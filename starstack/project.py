"""工程文件: 帧名单 + 每帧排除范围, 全部落盘为 JSON。

工程 JSON 结构::

    {
      "version": 1,
      "frames": ["frames/f000.png", ...],      // 相对工程文件或绝对路径, 顺序即叠帧顺序
      "exclusions": {"0": [[x0,y0,x1,y1], ...]},  // 键为帧索引, 半开矩形
      "fill_value": 0,
      "tie_rule": "..."                          // 记录公开的平局规则
    """

from __future__ import annotations

import glob
import json
import os

from .stack import TIE_RULE

PROJECT_VERSION = 1


def new_project(frame_paths, fill_value=0):
    """按给定帧路径(已有顺序)建一个空工程。"""
    if not frame_paths:
        raise ValueError("帧名单为空, 无法建工程")
    return {
        "version": PROJECT_VERSION,
        "frames": list(frame_paths),
        "exclusions": {},
        "fill_value": int(fill_value),
        "tie_rule": TIE_RULE,
    }


def frames_from_glob(pattern):
    """按 glob 展开并排序得到帧名单(文件名补零排序对 f000..f035 天然正确)。"""
    paths = sorted(glob.glob(pattern, recursive=True))
    if not paths:
        raise FileNotFoundError(f"glob 没有匹配到任何帧: {pattern}")
    return paths


def frames_from_list(list_path):
    """从一份顺序表读帧名单: 每行一个路径, # 开头为注释, 空行忽略。"""
    base = os.path.dirname(os.path.abspath(list_path))
    paths = []
    with open(list_path, "r", encoding="utf-8") as fh:
        for raw in fh:
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            paths.append(line if os.path.isabs(line) else os.path.join(base, line))
    if not paths:
        raise ValueError(f"顺序表 {list_path} 里没有有效帧路径")
    return paths


def save_project(project, path):
    """保存工程 JSON(缩进、保序, 保证重跑字节级稳定)。"""
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(project, fh, ensure_ascii=False, indent=2, sort_keys=False)
        fh.write("\n")


def load_project(path):
    """读工程 JSON 并做基本校验。"""
    with open(path, "r", encoding="utf-8") as fh:
        project = json.load(fh)
    if project.get("version") != PROJECT_VERSION:
        raise ValueError(f"工程版本 {project.get('version')} 不被支持(需要 {PROJECT_VERSION})")
    if not project.get("frames"):
        raise ValueError("工程里没有帧名单")
    project.setdefault("exclusions", {})
    project.setdefault("fill_value", 0)
    project.setdefault("tie_rule", TIE_RULE)
    # JSON 的键是字符串, 统一规范: 保留区域字典(rect/pixels), 裸列表按矩形留整型。
    normalized = {}
    for key, regions in project["exclusions"].items():
        kept = []
        for region in regions:
            if isinstance(region, dict):
                if region.get("type") == "pixels":
                    kept.append({"type": "pixels",
                                 "points": [[int(x), int(y)] for x, y in region["points"]]})
                else:
                    kept.append({"type": "rect", "xy": [int(v) for v in region["xy"]]})
            else:
                kept.append([int(v) for v in region])
        normalized[str(key)] = kept
    project["exclusions"] = normalized
    return project


def add_exclusion(project, frame_index, region):
    """给某一帧追加一个排除区; 只影响这一帧。

    region 可以是:
    * 半开矩形 ``[x0, y0, x1, y1]``;
    * 区域字典 ``{"type": "rect", "xy": [...]}`` 或
      ``{"type": "pixels", "points": [[x, y], ...]}``。
    """
    if not 0 <= frame_index < len(project["frames"]):
        raise IndexError(f"帧索引 {frame_index} 超出 0..{len(project['frames']) - 1}")
    if isinstance(region, dict):
        if region.get("type") == "rect":
            if len(region.get("xy", [])) != 4:
                raise ValueError(f"rect 区域需要 4 个坐标, 实际 {region}")
            stored = {"type": "rect", "xy": [int(v) for v in region["xy"]]}
        elif region.get("type") == "pixels":
            stored = {"type": "pixels",
                      "points": [[int(x), int(y)] for x, y in region["points"]]}
        else:
            raise ValueError(f"不支持的排除区类型: {region.get('type')}")
    else:
        if len(region) != 4:
            raise ValueError(f"矩形需要 4 个坐标 (x0,y0,x1,y1), 实际 {region}")
        stored = [int(v) for v in region]
    key = str(frame_index)
    project.setdefault("exclusions", {}).setdefault(key, []).append(stored)


def clear_exclusions(project, frame_index=None):
    """清除某帧(或全部帧)的排除区。"""
    if frame_index is None:
        project["exclusions"] = {}
    else:
        project.get("exclusions", {}).pop(str(frame_index), None)


def resolve_frame_path(project, index, project_path=None):
    """把工程里的相对路径解析成实际可读路径。"""
    p = project["frames"][index]
    if os.path.isabs(p) or project_path is None:
        return p
    return os.path.join(os.path.dirname(os.path.abspath(project_path)), p)
