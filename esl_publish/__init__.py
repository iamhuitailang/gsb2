"""门店电子价签模板发布服务。

仅依赖 Python 标准库：
- ``esl_publish.template`` 内置演示模板与演示门店；
- ``esl_publish.store`` 基于 SQLite 的持久化与并发控制；
- ``esl_publish.server`` 基于 ``http.server`` 的 HTTP 接口与命令行入口。
"""

__version__ = "1.0.0"
