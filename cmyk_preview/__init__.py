"""CMYK 四色叠印墨量预览工具。

模块划分:
- sample: 生成固定的四通道测试样例
- core:   混色规则、总量超额检测、两种降墨策略、保护区、导出(无 GUI 依赖)
- view:   把通道/报告渲染成预览图(纯函数)
- app:    tkinter 界面
"""

__all__ = ["sample", "core", "view", "app"]
