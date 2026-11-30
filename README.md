# 实验室共享算力时长接口

一个仅依赖 Python 标准库的本地 JSON API，用于验证「实验室共用计算时长」的记账逻辑：
按组记录余额、占用、实际消耗，支持占位、改期、结算、取消、组内移交，并且每一笔改动都可追溯、可对账。

## 快速开始

```bash
# 运行全部测试（单元 + 真实 HTTP 往返）
python3 -m unittest discover -s tests -v

# 跑一遍 120 分钟样例（起真实本地服务，走 HTTP，结束后自动清理临时库）
python3 scripts/demo.py

# 启动本地服务（默认 127.0.0.1:8000，SQLite 落盘 lab_minutes.db）
python3 -m app.server --port 8000 --seed-sample
```

`--seed-sample` 会创建演示组 `lab-shared-pool`（期初 120 分钟，已存在则跳过）。

## 记账模型

每个组的分钟满足恒等式（单位：整数分钟）：

```
期初 opening_minutes == 当前余额 balance_minutes
                       + 占用 reserved_minutes
                       + 实际消耗 consumed_minutes
```

各项操作对恒等式的维护：

| 操作 | 余额 | 占用 | 实际消耗 |
| --- | --- | --- | --- |
| 新建实验（占位） | −预计 | +预计 | — |
| 调整预计（增加） | −增量 | +增量 | — |
| 调整预计（减少） | +减量 | −减量 | — |
| 移交（源→目标） | — | 源 −n，目标 +n | — |
| 结算 | +（占用−实际） | −占用 | +实际 |
| 取消 | +占用 | −占用 | — |

所有写操作都在单个 SQLite `BEGIN IMMEDIATE` 事务里完成，因此并发写入会被串行化，
余额不会被超额占用；每次写操作同时追加一条审计事件，进程重启后仍可查。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| GET | `/api/groups` | 列出所有组（含余额/占用/消耗汇总） |
| POST | `/api/groups` | 建组 `{name, opening_minutes}` |
| GET | `/api/groups/{id}` | 组详情 + 全部实验 |
| POST | `/api/groups/{id}/experiments` | 新建实验并占位 `{name, estimated_minutes}` |
| GET | `/api/groups/{id}/reconcile` | 对账：期初 = 余额 + 占用 + 消耗 |
| GET | `/api/groups/{id}/events?limit=N` | 审计事件流 |
| GET | `/api/experiments/{id}` | 实验详情 + 所属组 |
| PATCH | `/api/experiments/{id}` | 改预计时长 `{estimated_minutes}`（仅未开始） |
| POST | `/api/experiments/{id}/start` | 置为进行中 |
| POST | `/api/experiments/{id}/settle` | 按实际结算 `{actual_minutes}`，未用部分归还一次 |
| POST | `/api/experiments/{id}/cancel` | 取消并整笔归还 |
| POST | `/api/experiments/{id}/transfer` | 组内移交 `{to_experiment_id, minutes}` |

### 状态机

```
scheduled ──start──▶ running ──settle──▶ completed
    │                   │
    ├──resize──(scheduled only)
    ├──transfer(源可为 scheduled/running；目标必须 scheduled)
    └──cancel──────────▶ cancelled ──(不可再结算)
```

`completed` / `cancelled` 是唯一终态，重复结算、结算撞取消都会被拒绝，且不会重复归还分钟。

### 错误响应

统一为 `{"error": {"code", "message", "details"}}`，常见 code：

- `insufficient_balance`（余额不足，占位/增加预计）
- `invalid_state` / `target_not_scheduled`（状态不允许）
- `already_settled` / `already_cancelled`（终态冲突）
- `actual_exceeds_reserved`（实际超过占用）
- `cross_group_transfer` / `insufficient_reservation`（移交非法）
- `invalid_argument` / `invalid_json` / `not_found` / `method_not_allowed`

## 需求对照

1. **余额与占用**：`GET /api/groups/{id}` 返回 `balance_minutes`、`reserved_minutes` 与每个实验的占用；新建实验先占位，余额不足直接拒绝。
2. **改预计时长**：`PATCH /api/experiments/{id}`，只允许未开始实验；增量按当前余额校验，失败整体回滚，原占用与余额不变。
3. **结算/取消**：`settle` 只归还 `占用−实际` 一次；`completed`/`cancelled` 为唯一终态，重复结算或结算撞取消均被拒绝。
4. **组内移交**：`transfer` 源占用减少、目标增加在同一事务内一起生效；两条审计事件共享 `correlation_id`，重启后可追查。
5. **样例对账**：`scripts/demo.py` 与 `tests/test_accounting.py::SampleScenarioTests` 用 120 分钟组验证两次占用、一次移交、一次部分结算，并断言 `期初 = 余额 + 占用 + 消耗`。

## 目录结构

```
app/store.py    记账核心：SQLite schema、事务、业务规则、对账
app/server.py   标准库 HTTP 路由与服务入口
scripts/demo.py 120 分钟端到端演示
tests/          单元测试 + HTTP 测试
```

> 数据文件 `lab_minutes.db` 已被 `.gitignore` 忽略，不会入库。
