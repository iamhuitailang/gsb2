"""四队小赛程签表服务：两轮淘汰 + 名次场，本地 SQLite 持久化。"""

from .store import Store, TournamentError

__all__ = ["Store", "TournamentError"]
