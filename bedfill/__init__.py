"""bedfill —— 本地双声道 WAV 底声补缝试验工具包。

模块:
- wavio:   16-bit 双声道 WAV 读写 (内部 int16, 便于逐样本比对)
- synth:    确定性合成低风声 + 模拟说话样例
- spec:     补缝规格 JSON 模型与淡化收敛规则
- planner:  参考区间 -> 目标样本的精确映射 (重复/拼接/循环可查)
- filler:   区内交叉淡化补缝 + 填零基线 + 差异指标
- report:   usage/diff 报告、Markdown、试听片段、逐样本 CSV
- verify:   六条需求的端到端自动检查
- pipeline/cli: 一键演示与命令行
"""

__version__ = "0.1.0"
