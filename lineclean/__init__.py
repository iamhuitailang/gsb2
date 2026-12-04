"""lineclean —— 扫描线稿去灰边 / 软抠图本机工具。

模块划分：
- core       : 参考点、软 alpha 估计、选区规则与交叠策略、可疑像素检测
- synthetic  : 自带合成彩扫图与白衬 / 彩衬 / 半透明细线固定小样
- compose    : 透明底棋盘、纯色底板合成、可疑标记叠加、对照图
- export     : 实际带 alpha 的 PNG、元数据、像素读数 CSV
- pipeline   : 无头（CLI / 测试）与 GUI 共用的处理流程
- cli / app  : 命令行与 Tkinter 界面
"""

__version__ = "0.1.0"
