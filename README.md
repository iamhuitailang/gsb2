# 本机赛程接口（两轮淘汰 + 签表更正）

一个只依赖 **Python 3 标准库**的本机 HTTP 接口，用虚构队名（麒麟、白泽、毕方、重明）
演示四队小赛程的比分录入与“补录更正后下游换队”。数据落在本机 SQLite，
无需任何第三方依赖、无需联网。

## 启动

```bash
# 默认 127.0.0.1:8765，数据库 data/bracket.db（*.db 已在 .gitignore）
python3 -m app

# 可选环境变量
PORT=9000 DB_PATH=/tmp/demo.db BRACKET_PRESET=bye python3 -m app
```

- `BRACKET_PRESET=four`（默认）：四队，首轮 sf1 麒麟 vs 白泽、sf2 毕方 vs 重明，
  胜者进 `final` 决胜场，败者进 `third` 名次场。
- `BRACKET_PRESET=bye`：三队 + 一个预设空位（sf2 毕方 vs 空位），演示空位规则。
- 数据库已存在时保留原数据；想重置：`POST /admin/reset {"preset":"four"}`。

> 安全说明：若以隔离模式运行，用 `python3 -P -m app` 并设 `PYTHONPATH` 指向本目录。
> `-P` 会把当前目录排除出 `sys.path`（防止同名文件劫持导入），同时保留 `PYTHONPATH`。

## 测试

```bash
python3 -I tests/test_api.py     # 自动拉起/重启服务，43 项断言
```

## 数据模型（核心约定）

- **槽位（slot）是身份，不是固定的队。** 直接槽记录 team_id；派生槽记录
  “某场的胜者/败者”，当前站着谁在读取时沿来源链实时解析。
- **成绩以实际参赛的 team_id 落库。** 一场有了有效成绩，身份即冻结；
  上游更正不会移动已发生的成绩，只影响尚未出结果的下游槽。
- **签表版本号 `bracket_version`。** 任何变动（录入、撤回、更正、空位生效）+1；
  更正必须带 `expected_version`，旧版本提交返回 409。

## 接口一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 健康检查 + 当前版本号 |
| GET | `/teams` | 虚构队列表 |
| GET | `/bracket` | 完整快照：队、每场身份/成绩、更正记录、空位、撤回记录 |
| GET | `/matches` | 全部比赛（含每槽当前身份与来源链） |
| GET | `/matches/{id}` | 单场详情 |
| GET | `/matches/{id}/entry-check` | 录入前核对：`ready` / `waiting` / `decided` |
| POST | `/matches/{id}/results` | 录入比分（支持 `Idempotency-Key`） |
| DELETE | `/matches/{id}/results` | 撤回成绩（下游已冻结时拒绝并指出先撤谁） |
| POST | `/matches/{id}/corrections/preview` | 更正预览：列出会换队的下游场与拦截项 |
| POST | `/matches/{id}/corrections` | 执行更正（必带 `expected_version`） |
| GET | `/matches/{id}/slots/{a\|b}/provenance` | 单槽来源链（空位来源可查） |
| GET | `/byes` | 可生效/已生效的空位 |
| POST | `/matches/{id}/bye` | 空位规则生效一次（重复调用幂等） |
| GET | `/corrections` | 更正审计记录 |
| POST | `/admin/reset` | 重置示例签表 `{"preset":"four"|"bye"}` |

## 五条要求如何落地

1. **两轮淘汰 + 空位**：`four` 预设首轮胜者进决胜场、败者进名次场；`bye` 预设的
   空位由 `POST /matches/sf2/bye` 生效，`bye_events (match_id, slot)` 唯一约束保证
   只生效一次；`/byes` 与 `/slots/.../provenance` 可查空位来源与轮空事件。
2. **录入前核对 + 幂等**：`entry-check` 返回 `ready`（能打）、`waiting`（等上一轮）、
   `decided`（已有结果/已轮空）。身份不符返回 409 `IDENTITY_MISMATCH`；
   相同结果重复提交（带不带幂等键）都只保留一份记录，返回 `replayed=true`。
3. **更正先预览**：预览列出每个受影响下游槽的当前队与拟换队；下游已出结果时
   `can_apply=false` 并在 `blocked_by` 指出要先人工撤回的结果，执行更正会被
   409 `CORRECTION_BLOCKED` 挡住，原签表原样保留；未出结果的下游在更正后按新签表
   实时换队，无需改写下游数据。
4. **并发与重启**：更正带版本号，两人同时基于旧签表提交时，先到的成功、
   后到的收 409 `VERSION_CONFLICT`（SQLite `BEGIN IMMEDIATE` 串行化写事务）。
   所有状态在 SQLite 持久化，重启后 `/bracket` 仍能查到当前签表、更正记录，
   且每场成绩贴在它实际对应的 team_id 上。
5. **甲胜乙、丙胜丁 → 更正乙胜甲**：更正后决赛自动变为 **白泽 vs 毕方**；
   若甲（麒麟）对丙（毕方）的决赛已上报结果，第一次更正被挡住，
   `DELETE /matches/final/results` 撤回后更正才能换队。

## 典型流程（curl）

```bash
# 首轮：麒麟胜白泽、毕方胜重明
curl -s -X POST localhost:8765/matches/sf1/results -H 'Content-Type: application/json' \
  -d '{"winner_team_id":"t_qilin","loser_team_id":"t_baize","winner_score":2,"loser_score":1}'
curl -s -X POST localhost:8765/matches/sf2/results -H 'Content-Type: application/json' \
  -d '{"winner_team_id":"t_bifang","loser_team_id":"t_chongming","winner_score":3,"loser_score":0}'

# 发现补录错了：先预览影响面
curl -s -X POST localhost:8765/matches/sf1/corrections/preview -H 'Content-Type: application/json' \
  -d '{"new_winner_team_id":"t_baize","new_loser_team_id":"t_qilin"}'

# 带读到的版本号执行更正（决赛随之变成 白泽 vs 毕方）
curl -s -X POST localhost:8765/matches/sf1/corrections -H 'Content-Type: application/json' \
  -d '{"new_winner_team_id":"t_baize","new_loser_team_id":"t_qilin","expected_version":3}'
```
