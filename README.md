# 四队小赛程签表服务

本地可跑的签表/成绩接口, 只用 Python 标准库 + SQLite, 无第三方依赖。
场景: 两轮淘汰 (sf1, sf2 → final), 首轮败者进名次场 (placement)。

## 运行

```bash
python3 -m tournament.http_api --db /tmp/tournament.db --port 8765
python3 -m unittest discover -s tests -v     # 跑测试
```

数据落在 `--db` 指定的 SQLite 文件, 重启后签表、成绩、更正记录都在。

## 概念

- `sf1` / `sf2`: 首轮, `final`: 决胜场, `placement`: 名次场。
- 每场两侧是 `slot`, 带 `team` 和 `state` (`known` / `waiting` / `empty`)。
  `empty` 是预设空位, 规则只把它当作"无队"; 来源写在 `slot.origin`。
- 单队 + 预设空位时自动晋级 (记为 `kind=bye`), 规则对每个空位只生效一次,
  记录在 `GET /byes`, 来源可从对阵的 `slot.origin` (`type=bye`) 查出。
- 录入前 `GET .../matches/{key}` 会给出三种状态:
  `playable` (两队都确定)、`waiting` (等上一轮 / 空位)、`recorded` (已有结果)。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/tournaments` | `{name, teams:[4 个队名/null], preset?}` 建赛 |
| GET | `/api/tournaments/{tid}` | 当前签表、每场状态、版本号 |
| GET | `/api/tournaments/{tid}/matches/{key}` | 单场身份与状态 |
| POST | `/api/tournaments/{tid}/matches/{key}/result` | `{score_a, score_b, team_a?, team_b?}` 录比分 |
| POST | `/api/tournaments/{tid}/matches/{key}/result/retract` | `{result_id?}` 撤回结果 |
| POST | `/api/tournaments/{tid}/matches/{key}/correction/preview` | 预演更正, 列出会换队的后续场次 |
| POST | `/api/tournaments/{tid}/matches/{key}/correction` | 执行更正 |
| GET | `/api/tournaments/{tid}/results` | 所有成绩 (active/superseded/retracted) |
| GET | `/api/tournaments/{tid}/corrections` | 更正记录 |
| GET | `/api/tournaments/{tid}/byes` | 空位晋级记录 |

### 幂等

同一场重复提交完全相同的比分返回 `duplicate: true`, 只保留一份记录;
提交不同比分返回 `result_already_recorded`, 引导走更正接口。

### 更正与并发

先 `preview` (可只读) 查看 `downstream`:

- 后续尚未定结果: 可直接 `correction`, 签表一并更新。
- 后续已有结果: `preview.blocked = true`, `locked_results` 列出要先人工
  `retract` 的结果; 直接更正返回 `downstream_results_locked`。

`correction` 必须带 `bracket_version` (preview 返回值) 或 `old_result_id`,
用于识别"基于旧签表"的并发修改: 版本不符返回 `bracket_version_conflict`,
结果已被替换返回 `stale_result`。旧结果标为 `superseded` 并保留原队伍和比分,
因此每场成绩始终贴在它实际对应的队伍上。

## 示例 (题面第 5 条)

```
teams = ["甲","乙","丙","丁"]
sf1: 甲 21:10 乙   → final: 甲 vs 丙
sf2: 丙 21:10 丁
```

先给了 final 结果时更正 sf1 会被挡住, 撤回 final 后才可改成乙胜:
`sf1 10:21` → `final: 乙 vs 丙`。
