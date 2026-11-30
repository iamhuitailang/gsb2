# 校样服务(本地可复现版)

一个零依赖、本机即可运行的校样任务后端, 用来稳定复现两类线上问题:

1. **重复生成请求** —— 同一发起方重试、两个相同请求同时到达;
2. **取消撞上生成结束** —— 取消与完成在同一时刻触发时的竞态。

只用 Python 3 标准库实现, 任务状态与结果全部落在本机文件上, 进程
随时可以杀掉重启, 重启后能从磁盘恢复未完成的任务。

## 目录结构

```
proofservice/
  store.py        基于文件的持久化(原子写 + 任务/幂等两级锁)
  service.py      任务状态机: 幂等提交、取消/完成互斥、重启恢复
  proofreader.py  模拟的校样生成(确定性纯函数 + 可配置耗时)
  http_app.py     HTTP 接口与进程入口
tests/            端到端测试(起真实子进程, 真实杀进程/重启)
run_tests.sh      一键测试
```

## 快速开始

要求 Python 3.10+(开发环境为 3.13), 无需安装任何依赖。

```bash
# 前台启动, 默认 127.0.0.1:8080, 数据目录 ./data, 模拟生成耗时 1 秒
# -P 让 cwd 不进 sys.path(防止同名模块注入), 因此显式给出 PYTHONPATH
PYTHONPATH=. python3 -P -m proofservice.http_app
```

可用环境变量:

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PROOF_HOST` | `127.0.0.1` | 监听地址 |
| `PROOF_PORT` | `8080` | 监听端口 |
| `PROOF_DATA_DIR` | `./data` | 任务/幂等记录/结果文件的存放目录 |
| `PROOF_GEN_SECONDS` | `1.0` | 模拟一次校样生成的耗时(秒) |
| `PROOF_LOG_LEVEL` | `INFO` | 日志级别 |

停止服务: `Ctrl+C` 或 `kill <pid>`(SIGTERM 优雅退出)。

## HTTP 接口

### 1. 提交校样任务

```bash
curl -s -X POST http://127.0.0.1:8080/tasks \
  -H 'Content-Type: application/json' \
  -d '{
    "client_id": "client-A",
    "request_id": "req-001",
    "text": "这是  一份需要校对的文本。。"
  }'
```

返回 `201` 表示新建了任务, `200` 表示幂等命中、复用已有任务号:

```json
{
  "created": true,
  "task": {
    "task_id": "9f3c...",
    "status": "PENDING",
    "text": "...",
    "result_file": null,
    ...
  }
}
```

**幂等规则**: `(client_id, request_id)` 相同即视为同一次请求。

- 重试(含并发同时到达)永远返回同一个 `task_id`, 只产生一个任务;
- 相同 `request_id` 但 `text` 不同, 返回 `409` 明确拒绝;
- 不同 `client_id` 使用相同 `request_id` 互不干扰。

加 `"hold": true` 可让任务生成到一半挂起(状态 `HOLD`), 专门用于
复现取消/完成撞车, 见下文。

### 2. 查询任务状态

```bash
curl -s http://127.0.0.1:8080/tasks/<task_id>
curl -s http://127.0.0.1:8080/tasks          # 列出全部任务
```

状态取值: `PENDING` / `RUNNING` / `HOLD` / `COMPLETED` / `CANCELLED`。

### 3. 下载最终校样

```bash
curl -s -OJ http://127.0.0.1:8080/tasks/<task_id>/result
# 响应头 X-Result-Path 给出服务器上的实际文件路径
```

只有 `COMPLETED` 任务能下载; `CANCELLED` 任务返回 `409`, 磁盘上也
不存在对应的结果文件。

### 4. 取消任务

```bash
curl -s -X POST http://127.0.0.1:8080/tasks/<task_id>/cancel
```

取消是幂等的; 已完成的任务不能再取消(返回 `409`)。

### 5. 复现"取消撞上生成结束"

```bash
# 第一步: 提交一个挂起任务, 生成线程停在落结果之前的临界点
curl -s -X POST http://127.0.0.1:8080/tasks \
  -H 'Content-Type: application/json' \
  -d '{"client_id":"c","request_id":"race-1","text":"撞车文本。。","hold":true}'

# 第二步: 让取消与完成在同一道屏障后同时触发, 抢同一把任务锁
curl -s -X POST http://127.0.0.1:8080/tasks/<task_id>/race
```

响应里给出两个线程各自的胜负, 以及任务的唯一终态。不论谁赢:

- 终态只有一个, 不可能既是取消又有结果;
- `COMPLETED` ⇔ 结果文件恰好存在一份;
- `CANCELLED` ⇔ 结果文件不存在, 下载返回 `409`。

`POST /tasks/<id>/release` 可以手动放行挂起任务(普通演示用)。

## 怎样在本机查看状态和最终文件

数据目录(默认 `./data`)的布局:

```
data/
  idem/<idem_key>.json     幂等记录: 请求编号 -> 任务号的绑定(提交点)
  tasks/<task_id>.json     每个任务的状态机快照
  results/<task_id>.txt    校样结果文件, 只有 COMPLETED 任务才会有
```

```bash
# 看所有任务的状态
curl -s http://127.0.0.1:8080/tasks | python3 -m json.tool

# 直接在磁盘上看状态与文件
ls -la data/tasks data/results
cat data/tasks/<task_id>.json
cat data/results/<task_id>.txt
```

## 运行测试

测试会在临时目录里起真实服务子进程, 通过真实 HTTP 调用验证, 并
真实地 `SIGKILL` 进程再重启, 不占用 8080 端口、不污染 `./data`:

```bash
./run_tests.sh
# 等价于: python3 -I -m unittest discover -s tests -v
```

覆盖的三类场景(共 10 个用例):

| 测试文件 | 覆盖内容 |
| --- | --- |
| `tests/test_idempotency.py` | 16 个相同请求并发只建一个任务; 串行重试返回同一任务号; 同编号不同输入返回 409 |
| `tests/test_race.py` | 10 轮取消/完成同时触发, 每轮都只有唯一终态且文件不变量成立; 先取消、先完成两个确定性方向 |
| `tests/test_restart.py` | 生成中 SIGKILL 后重启恢复并只成功一次; 终态任务不重新生成; 半成品结果清理重跑; 幂等记录补回丢失的任务文件 |

## 设计要点: 这些保证是怎么做到的

- **幂等提交点**: 幂等记录先于任务文件原子落盘, 记录里的 `task_id`
  一旦确定, 任何重试(含重启后)都只能拿到同一个任务号。按幂等键
  加锁, 并发请求在锁内串行化, 第二个请求只能读到已落盘的记录。
- **取消/完成互斥**: 每个任务一把锁, `cancel` 与 `finish` 在同一把
  锁内翻转状态并二次检查当前状态, 先抢到锁的一方获胜, 另一方看到
  终态后放弃。结果文件先写、状态后翻; 取消路径兜底删除结果文件,
  因此"有结果文件"与"任务已完成"在磁盘上始终一致。
- **崩溃一致性**: 所有 JSON 与结果文件都走"临时文件 + fsync +
  原子 rename", 进程在任意时刻被杀, 磁盘上只有旧版或新版, 没有
  半成品 JSON。启动时清理 `.tmp` 残留, 扫描幂等记录补全任务, 把
  未完成任务重新挂起生成; 终态任务原样保留, 成功结果不会产出第二次。
