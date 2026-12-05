"""展厅动态指示牌切换演示系统（仅使用 Python 标准库）。

模块划分：
- store.py      状态文件的原子读写与初始预置数据
- controller.py 切换领域规则：校对闸门、同屏锁、回执配对/防过期、幂等、持久化
- simulator.py  三台虚拟显示端：可控回执模式（手动/延迟/错误/离线）
- server.py     HTTP 接口与演示仪表盘
- replay.py     samples/receipts 下回执样例的渲染与回放
- demo.py       一键端到端脚本：延迟回应 / 两批交错 / 重启补回应 / 核对版本
"""

__version__ = "1.0.0"
