# 店内柜台凭条交接服务

三处柜台之间移交实物凭条的本地服务。凭条在柜台之间移动时必须两边确认：
交出方发起交接，指定接收方确认后持有者才变更；对方接手之前，交出方可以撤回。

纯 Python 标准库实现，**不需要安装任何依赖**，Python 3.10+ 即可运行。

## 设计要点

### 状态机

凭条只有两种状态：

| 状态 | 含义 |
| --- | --- |
| `held` | 凭条在某个柜台手里，`holder` 即实际持有者 |
| `pending` | 一次交接进行中；**实际持有者仍是交出方**，直到接收方确认 |

交接生命周期：

```
send ──► pending ──► confirm   持有者 from_counter → to_counter
                    └─► withdraw  凭条回到 held，持有者不变
```

- 只有指定的 `to_counter` 能确认，只有交出方 `from_counter` 能撤回
- pending 期间同一张凭条不能发起第二次交接（409）
- 终态不可翻转：已确认的交接不能再撤回，反之亦然（409）

### 并发：撤回与确认同时到达

所有写操作在同一把 `RLock` 内完成「校验 → 状态变更 → 事件落盘」。
confirm 和 withdraw 并发时，先拿到锁的那个看到 `pending` 并成功，
另一个看到的已是终态，拿到 409。**任何情况下只有一个动作会改变持有者。**

### 幂等：重复请求返回一致结果

每个写请求必须带 `request_id`（由调用方生成，建议用 UUID）。

- 首次响应原样写进事件日志；同一个 `request_id` 再到达，直接返回首次的响应，
  HTTP 状态码、`handoff_id`、前后持有者全部一致，不产生第二次状态变更
- 同一 `request_id` 换了请求体（不同凭条/方向）返回 409，防止幂等键混用
- 幂等记录随事件日志持久化，**重启后重复请求仍然返回同一结果**
- 每次重复到达会留一条 `idempotent-replay` 事件，方便事后核对

### 持久化：只追加事件日志

当前状态不单独存盘，完全由 `data/eventlog.jsonl` 重放得到：

```
voucher-seeded      初始样例（5 张凭条）
handoff-sent        发起交接
handoff-confirmed   确认（含 old_holder / new_holder 前后状态）
handoff-withdrawn   撤回（含 holder_unchanged）
idempotent-replay   重复请求留痕，不改业务状态
```

每条事件带全局递增 `seq`，写入时 `flush + fsync`。重启即重放，
未完成的交接会原样恢复为 pending，可以接着确认或撤回。

## 本地启动

```bash
# 默认 127.0.0.1:8000，日志 data/eventlog.jsonl
python3 -m app

# 自定义端口和日志路径
python3 -m app --port 8000 --event-log data/eventlog.jsonl
```

首次启动若日志为空，会自动写入 5 张初始凭条：

| 凭条 | 初始持有者 |
| --- | --- |
| V-1001、V-1002 | counter-a |
| V-1003 | counter-b |
| V-1004、V-1005 | counter-c |

## HTTP 接口

错误统一为 `{"error": {"code": 409, "message": "..."}}`。

### 查询

| 方法与路径 | 说明 |
| --- | --- |
| `GET /counters` | 三处柜台清单 |
| `GET /vouchers` | 全部凭条的当前持有者、状态、在途方向 |
| `GET /vouchers/{id}` | 单张凭条 |
| `GET /pending` | 所有未完成交接（交出方 → 接收方） |
| `GET /handoffs` | 全部交接历史，含每次成功交接的前后持有者 |
| `GET /handoffs/{id}` | 单次交接详情 |
| `GET /events` | 原始事件日志 |
| `GET /audit` | 在线审计：重放日志并与实时状态比对 |

### 写操作（都要带 `request_id`）

```bash
# 1. 交出方发起交接
curl -s -X POST localhost:8000/handoffs/send -H 'Content-Type: application/json' -d '{
  "voucher_id": "V-1001",
  "from_counter": "counter-a",
  "to_counter": "counter-b",
  "request_id": "req-001"
}'

# 2a. 指定接收方确认（只有 counter-b 能确认）
curl -s -X POST localhost:8000/handoffs/confirm -H 'Content-Type: application/json' -d '{
  "handoff_id": "上一步返回的 handoff_id",
  "counter": "counter-b",
  "request_id": "req-002"
}'

# 2b. 或者交出方在对方接手前撤回
curl -s -X POST localhost:8000/handoffs/withdraw -H 'Content-Type: application/json' -d '{
  "handoff_id": "上一步返回的 handoff_id",
  "counter": "counter-a",
  "request_id": "req-003"
}'
```

## 一键演示

脚本会自动拉起和关闭服务（用独立日志，不影响手动启动的实例），
跑完初始查询、误点重复、confirm/withdraw 竞争、**带未完成交接重启**、
事件日志与审计全部场景：

```bash
python3 demo/run_demo.py
```

## 跑测试

14 个端到端用例，每个都真实起一个 HTTP 服务子进程，覆盖：
初始样例、完整交接、非持有者/非接收方被拒、send/confirm 误点重复、
同凭条重复发起被拒、撤回后重发、**12 轮 confirm/withdraw 真线程竞争**、
重复确认竞争、**未完成交接重启后确认/撤回**、request_id 混用、离线审计：

```bash
python3 -m unittest discover -s tests -v
```

## 核对凭条没有凭空丢失

三种方式，由浅入深：

1. **在线审计**（服务运行中，重放日志并和内存实时状态逐字段比对）：
   ```bash
   curl -s localhost:8000/audit
   ```
2. **离线审计**（服务停着也能跑，只读日志文件，退出码 0/1 可接脚本）：
   ```bash
   python3 -m app.audit_cli --event-log data/eventlog.jsonl
   ```
3. **直接看日志**：每行一条 JSON，凭条的每次移动都有
   `handoff-confirmed` 记录 `old_holder → new_holder`，
   配合连续的 `seq` 可以人工追完整轨迹。

审计会检查：事件 seq 连续无缺号；凭条总数始终等于初始 5 张；
每张凭条都在合法柜台手里或在途；每条交接恰好一个终态事件；
每次确认的前后持有者与凭条轨迹一致；重放状态与实时状态一致。

## 目录结构

```
app/
  eventstore.py   只追加 JSONL 事件日志（fsync 落盘）
  service.py      状态机、幂等、锁、事件重放
  audit.py        从日志重建状态并核对
  audit_cli.py    离线审计命令行
  server.py       HTTP 路由
tests/
  test_handoff.py 端到端测试（真实子进程 + 线程竞争 + 重启）
demo/
  run_demo.py     一键演示
data/             运行期事件日志（已 gitignore）
```
