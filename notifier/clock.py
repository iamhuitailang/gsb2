"""时钟抽象。生产用 Clock 读系统时间, 测试用 FakeClock 手动推进。"""

import time


class Clock:
    def now(self) -> float:
        return time.time()


class FakeClock:
    """测试专用时钟, 时间只能由测试显式设置/推进。"""

    def __init__(self, start: float = 1000.0):
        self._now = float(start)

    def now(self) -> float:
        return self._now

    def set(self, value: float) -> None:
        self._now = float(value)

    def advance(self, seconds: float) -> None:
        self._now += float(seconds)
