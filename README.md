# 展厅动态指示牌切换演示（虚拟屏 · 掉线处理）

展厅里有三台动态指示牌（虚拟屏幕 `S1/S2/S3`）和若干画面版本。营业期间**只允许切换到经校对确认的画面**；每次切换都有明确目标版本，必须等显示端回执、且回执中的屏幕与本次操作严格配对才算完成。本项目用纯 Python 标准库实现一套可在本机运行的演示系统，内置可控回执样例，可复现：

- 延迟回应（切换后先“等待回应”，回执到达才落账）
- 两批切换交错（同屏互斥、不相交屏幕并行、失败屏单独重试）
- 进程重启后状态保留与补回应
- 过期/错配回执被拒绝，屏幕版本绝不被带回旧版本
- 重复回执幂等，可查每块屏的上次确认时间

零第三方依赖，Python 3.10+ 即可。

## 快速开始

```bash
./run_demo.sh
# 或：python3 -m signage.demo
```

演示脚本会：

1. 清空并使用 `./.demo-data/` 作为状态/日志目录；
2. 启动第一个服务进程（随机端口），预置 **3 台虚拟屏 + 2 个已确认版本 v1/v2**；
3. 依次执行 4 个场景并逐条断言（约 8 秒）；
4. 中途 `kill -9` 服务进程并用同一状态文件重启，回放重启后补回执样例；
5. 核对三台屏幕最终实际版本，写入 `.demo-data/verification.json`。

剧本终态（也是测试断言）：

| 屏幕 | 名称 | 最终实际版本 | 经过 |
|---|---|---|---|
| `S1` | 入口主屏 | `v3` 周末活动版 | v1 →(延迟回执) v2 →(第一批慢回执) v3；旧 v2 迟到回执被 fencing 忽略 |
| `S2` | 中庭竖屏 | `v2` 楼层导览 | 第一批指令中途掉线无回执 → 看门狗超时失败 → 仅重试 S2 成功；旧操作迟到 ACK 被忽略 |
| `S3` | 出口指引屏 | `v1` 欢迎画面 | 第一批 v2（快）→ 第二批 v3 → 重启后补回执切回 v1 |

运行结束时退出码 `0` 表示全部断言通过；控制台会打印每条 `✅ PASS/❌ FAIL`。

也可以单独启动服务 + 打开仪表盘手动操作：

```bash
./run_server.sh                 # 默认 http://127.0.0.1:8080
# 浏览器打开 http://127.0.0.1:8080 ：可确认版本、发起切换、推各种回执、切虚拟屏模式
```

## 接口一览

服务默认监听 `127.0.0.1:8080`，状态文件默认 `data/signage-state.json`（可用 `--state/--host/--port/--op-timeout` 调整）。

### 1. 确认画面（校对）

```bash
# 登记一个待校对画面（confirmed=false，不能切换）
curl -s -X POST localhost:8080/api/versions \
  -H 'Content-Type: application/json' \
  -d '{"id":"v4","name":"春季活动版","artwork":"spring_v4.png"}'

# 校对通过、确认版本（幂等；对不存在的 id 也可直接确认建档）
curl -s -X POST localhost:8080/api/versions/v4/confirm \
  -H 'Content-Type: application/json' \
  -d '{"name":"春季活动版","checksum":"sha256:abc"}'

curl -s localhost:8080/api/versions          # 版本列表
```

### 2. 发起屏幕切换（明确目标版本）

```bash
curl -s -X POST localhost:8080/api/screens/S1/switch \
  -H 'Content-Type: application/json' \
  -d '{"target_version":"v2","op_id":"op-manual-001"}'
# 202 {"operation":{"id":"op-manual-001","screen_id":"S1",
#   "target_version":"v2","status":"pending", ...}}
```

- `op_id` 可由调用方提供（便于样例/回执静态对应），不传则服务生成；
- 失败屏幕重试时带 `"retry_of":"<失败操作id>"`，只能重试同一屏幕的 failed 操作；
- 未确认版本 → `409 VERSION_NOT_CONFIRMED`；未知版本 → `404`；
- 同屏已有 pending 操作 → `409 SCREEN_BUSY`（响应里带 `active_op_id`）；不同屏幕互不影响。

### 3. 显示端回执（配对的唯一成功落账路径）

```bash
curl -s -X POST localhost:8080/api/displays/receipts \
  -H 'Content-Type: application/json' \
  -d '{
    "receipt_id":"rcpt-manual-001",
    "screen_id":"S1",
    "op_id":"op-manual-001",
    "version":"v2",
    "status":"ack"
  }'
# {"applied":true,"verdict":"applied", ...}
```

回执判定规则（全部在 `signage/controller.py::Controller.apply_receipt` 强制）：

| 情况 | 判定 | 对屏幕版本的影响 |
|---|---|---|
| `receipt_id` 已处理过 | `duplicate:true` | 不新增任何记录，确认时间不变 |
| 回执 `op_id` 不存在 | `unknown_op` | 无 |
| 回执 `screen_id` ≠ 操作所属屏幕 | `screen_mismatch` | 无，操作继续等待 |
| 操作已是 `succeeded/failed`（旧操作迟到） | `stale_terminal` | **无，绝不回滚** |
| pending + `status=error/failed` | `error` | 操作失败、释放锁，版本不变，可重试 |
| pending + ACK 但 `version` ≠ 目标版本 | `version_mismatch` | 操作失败，版本不变 |
| pending + 屏幕/操作/版本全部匹配 | `applied` | 屏幕 `actual_version` 前进到目标版本，写 `last_confirmed_at` |

### 4. 查询状态

```bash
curl -s localhost:8080/api/state             # 全量快照
curl -s localhost:8080/api/screens           # 三台屏概览
curl -s localhost:8080/api/screens/S1         # 单屏 + 该屏全部操作
curl -s localhost:8080/api/operations/op-manual-001
```

`/api/state` 中关键字段：

- `screens.<id>.actual_version`：经配对回执确认的当前实际版本；
- `screens.<id>.active_op_id`：当前等待回执的操作（终态后为空）；
- `screens.<id>.last_confirmed_at`：最近一次成功确认时间；
- `operations`：每次切换一条，`status = pending | succeeded | failed`，含 `receipts`、`retry_of/retried_by`；
- `seen_receipts`：回执 id 去重表；`receipt_audit`：被拒/过期回执审计；`events`：追加式事件流水。

### 5. 掉线收尾与虚拟屏控制面

```bash
# 看门狗/人工把长时间无回执的 pending 操作判超时（也可启动时加 --op-timeout 10）
curl -s -X POST localhost:8080/api/operations/op-manual-001/timeout \
  -H 'Content-Type: application/json' -d '{"reason":"显示端离线"}'

# 虚拟屏控制面（演示/测试用）
curl -s localhost:8080/api/sim/fleet
curl -s -X POST localhost:8080/api/sim/screens/S2/mode \
  -H 'Content-Type: application/json' -d '{"mode":"offline"}'
curl -s -X POST localhost:8080/api/sim/screens/S1/receipt \
  -H 'Content-Type: application/json' -d '{"kind":"ack","delay_ms":1500}'
```

## 可控回执样例

回执样例在 `samples/receipts/`，每个文件是一个信封：`delay_ms` 控制回放时序，
`receipt` 是真正发给 `/api/displays/receipts` 的回执，`{{NOW_ISO}}` 等模板变量回放时渲染：

| 文件 | 复现内容 |
|---|---|
| `delay_s1_v2.json` | 延迟 1.4s 的成功回执（场景二） |
| `batch1_s3_v2.json` / `batch1_s1_v3.json` | 第一批交错：S3 快回执、S1 慢回执 |
| `batch2_s3_v3.json` | 第二批 S3 的切换回执 |
| `retry_s2_v2.json` | S2 掉线超时后单独重试的成功回执 |
| `mismatch_screen.json` | 回执屏幕与操作不匹配 |
| `stale_s2_old_failed.json` | 失败旧操作的迟到 ACK |
| `stale_s1_old_v2.json` | S1 已到 v3 后，旧 v2 操作的迟到回执（防回滚） |
| `post_restart_s3_v1.json` | 重启后补送的回执（可重复回放验证幂等） |
| `error_example.json` | 显示端错误回执（`{{OP_ID}}` 模板） |

手工回放任意样例：

```bash
python3 -m signage.replay samples/receipts/post_restart_s3_v1.json \
  --base-url http://127.0.0.1:8080
python3 -m signage.replay samples/receipts/error_example.json \
  --set OP_ID=op-xxx --set TARGET_VERSION=v2
```

`samples/README.md` 有逐条说明和手工复现步骤。

## 重启与持久化

- 状态在**每次变更后**原子写入 `--state` 指定的 JSON（临时文件 + `os.replace`）；
- 重启后：所有 `pending` 操作原样保留（仍在等回应），`succeeded/failed` 历史、
  屏幕实际版本、`last_confirmed_at`、回执去重表都恢复；
- 启动事件 `process_started` 带 `boot_id/boot_count`，可在 `/api/state` 看到重启次数；
- 重启后对旧 pending 操作补送回执即可继续完成；重复补送由 `receipt_id` 幂等拦截。

## 测试

```bash
python3 -m unittest discover -s tests -t . -v
```

覆盖：确认闸门、同屏锁/异屏并行、回执配对与屏幕匹配、版本不符、
过期回执防回滚、失败单独重试、重复回执幂等、重启状态恢复、看门狗超时、
模拟器四种模式、HTTP 全流程与仪表盘，以及**真实跑一遍 `signage.demo` 并校验
`verification.json`** 的端到端测试。

## 目录结构

```
signage/
  store.py        预置数据 + JSON 原子持久化
  controller.py  领域规则与状态机（所有防错规则的唯一落点）
  simulator.py   三台虚拟屏（manual/delay/error/offline）
  server.py       HTTP 接口 + 仪表盘托管
  replay.py       回执样例渲染/回放 CLI
  demo.py         一键端到端剧本（含真实进程重启与断言）
  web/index.html  演示仪表盘
samples/receipts/ 可控回执样例
tests/            unittest 测试（含 demo 端到端）
run_demo.sh       一键演示
run_server.sh     启动服务+仪表盘
```

## 设计说明

- 控制服务与虚拟屏在同一进程内通过内存总线派发指令，但**屏幕实际版本只以持久化状态中
  通过配对校验的回执为准**，避免模拟器和控制面出现两份真相；
- 演示剧本的回执一律走真实 HTTP 回执接口（与真实显示端回调路径一致），
  模拟器的定时器/控制口主要服务于仪表盘手动操作和单元测试；
- 时间戳均为本地 ISO 毫秒；演示数据目录 `.demo-data/`、`data/` 已在 `.gitignore`。
