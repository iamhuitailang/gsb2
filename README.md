# 样品袋本地编号服务 (Sample Number Service)

样品袋打印后编号即永久归属该袋，不能再分给别的袋子；打印机断线时常需要补打。
本服务是一个**本机运行、零第三方依赖**（Python 3.9+ 标准库 + SQLite）的编号服务，
核心目标是把 **废号** 与 **补打** 区分清楚，并在「发号已保存但回应丢失 / 进程中断」
后通过幂等标记恢复，不多消耗一个号码。

## 它解决什么

| 业务情形 | 服务行为 |
| --- | --- |
| 按批次申请单个或一组连续编号 | 事务内整组写入，批次内序号连续，打印编号形如 `ACC01-0001` |
| 两组请求并行申请 | SQLite 立即事务 + 进程内写锁串行发号，区间绝不交叉 |
| 带同一申请标记重试（断线重发） | 返回当初那一组（`replayed: true`），不新增编号 |
| 批量申请参数非法 / 批次不存在 | 整组回滚，一条编号、一条申请记录都不留 |
| 编号废弃（废号） | 状态置 `voided`，历史、用途、内容永久保留；序号永不复用 |
| 补打有效编号 | 不新增编号，返回**原始用途和打印内容**，`reprint_count` +1 |
| 同一补打标记重试 | 返回同一次补打结果，计数不重复增加 |
| 对废号补打 | 明确返回 `409 NUMBER_VOIDED`，并写 `reprint_rejected` 审计；不计补打次数 |
| 发号提交后回应丢失、进程崩溃 | 已提交数据在 SQLite 中持久；重启后同标记重试拿回原组 |

## 快速开始

```bash
# 1) 跑存储层单元测试（11 个用例：并行无交叉、幂等、废号、补打、崩溃重开）
make test
# 或: python3 -m unittest discover -s tests -v

# 2) 一键端到端验收（自动建临时库、起服务、两组并行、故障注入、两次重启、全量对账）
make accept
# 或: python3 acceptance.py

# 3) 启动日常服务（默认 127.0.0.1:18080，数据库 data/numbers.db）
make run
# 或: python3 run_server.py
```

`acceptance.py` 结束时打印每项 `[PASS]/[FAIL]` 检查和汇总，全部通过时退出码为 0；
现场目录（临时目录 `sns-accept-*`，内含 `numbers.db`、`server.log`、
`acceptance-report.json`）会保留，可人工复查。

## 命令行用法

```bash
export SNS_PORT=18080   # 客户端默认连 http://127.0.0.1:${SNS_PORT:-18080}

python3 -m numbersvc.client health
python3 -m numbersvc.client batch-create ACC01 --name "2026-12 验收批"

# 申请 5 个连续号；--key 是申请标记，断线后用同一个 key 重试即可拿回原组
python3 -m numbersvc.client alloc \
  --batch ACC01 --qty 5 \
  --purpose "土壤样品-重金属筛查" \
  --content "样品: 土壤 | 批次: ACC01 | 检测: Cd/Pb" \
  --key "20261202-ACC01-001"

python3 -m numbersvc.client batches
python3 -m numbersvc.client number ACC01-0001          # 用途/初次申请/补打次数/历史
python3 -m numbersvc.client alloc-get 20261202-ACC01-001

python3 -m numbersvc.client void ACC01-0002 --reason "标签模糊、袋体破损"
python3 -m numbersvc.client reprint ACC01-0001 --key "rp-20261202-0001"
python3 -m numbersvc.client numbers --batch ACC01
python3 -m numbersvc.client numbers --batch ACC01 --status voided
```

## HTTP API

所有请求/响应均为 JSON（`Content-Type: application/json; charset=utf-8`）。
错误体统一为 `{"ok": false, "error": "<CODE>", "message": "...", "details": {...}}`。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | 健康检查、版本、各批次总数与 `next_seq` |
| `GET /api/batches` | 批次列表：`total/active/voided/next_seq` |
| `POST /api/batches` | 新建批次 `{code, name?}`；`code` 为 1–32 位字母数字 `_-` |
| `POST /api/allocations` | 申请一组连续编号（见下） |
| `GET /api/allocations?batch_code=` | 申请记录列表 |
| `GET /api/allocations/{key}` | 按申请标记查首次返回的原组 |
| `GET /api/numbers?batch_code=&status=&limit=&offset=` | 编号列表 |
| `GET /api/numbers/{code}` | 编号详情 + `history` 事件流 |
| `POST /api/numbers/{code}/void` | 废弃（废号）`{reason?}`，幂等 |
| `POST /api/numbers/{code}/reprint` | 补打 `{idempotency_key?}` |

### 申请编号

```http
POST /api/allocations
{
  "idempotency_key": "20261202-ACC01-001",   // 申请标记；重试必须带同一个
  "batch_code": "ACC01",
  "qty": 5,                                   // 1~1000
  "purpose": "土壤样品-重金属筛查",            // 用途（必填）
  "content": "样品: 土壤 | ..."               // 打印内容，缺省等于 purpose
}
```

成功（首次）返回 `201`，重放返回 `200` 且 `"replayed": true`：

```json
{
  "ok": true,
  "allocation": {
    "key": "20261202-ACC01-001",
    "batch_code": "ACC01",
    "qty": 5,
    "start_seq": 1,
    "end_seq": 5,
    "purpose": "土壤样品-重金属筛查",
    "content": "样品: 土壤 | ...",
    "created_at": "2026-12-02T08:00:00Z",
    "replayed": false,
    "numbers": [
      {"code": "ACC01-0001", "seq": 1, "status": "active",
       "purpose": "土壤样品-重金属筛查", "content": "样品: 土壤 | ...",
       "first_allocated_at": "2026-12-02T08:00:00Z", "reprint_count": 0}
    ]
  }
}
```

同一标记但参数不同 → `409 IDEMPOTENCY_KEY_MISMATCH`。

### 补打与废号

```bash
# 正常补打：200，reprint.reprint_count 递增，purpose/content 与首次一致
curl -s -X POST http://127.0.0.1:18080/api/numbers/ACC01-0001/reprint \
  -H 'Content-Type: application/json' \
  -d '{"idempotency_key": "rp-0001-第一次补打"}'

# 废号补打：409
curl -i -X POST http://127.0.0.1:18080/api/numbers/ACC01-0002/reprint -d '{}'
# HTTP/1.0 409 ...
# {"ok": false, "error": "NUMBER_VOIDED",
#  "message": "编号 ACC01-0002 是已废弃的废号, 不能补打; 历史保留且该编号永不重新分配", ...}
```

## 可靠性与中断恢复

**一致性机制**

- 每个申请一个 SQLite 事务（`BEGIN IMMEDIATE` + `COMMIT`，`synchronous=FULL`，WAL），
  `allocations` 行与整组 `numbers` 同生共死；进程内 `RLock` 把写操作串行化。
- 序号取批次内 `MAX(seq)+1`（包含废号），配合 `UNIQUE(batch_code, seq)` 与
  编号主键，任何情况下编号不重复、废号不被复用。
- 申请标记、补打标记都是主键幂等记录：重试返回首次结果；补打计数只在成功路径 +1。

**故障注入钩子（仅验收/测试）**

服务启动时设置环境变量 `SNS_FAULT_HOOK=1` 后，对带请求头
`X-SNS-Fault: commit-then-exit` 的写请求，服务会在**事务提交成功之后、
HTTP 响应发出之前**调用 `os._exit(77)` 终止进程，精确复现
「发号已保存但回应未返回 + 服务中断」。`acceptance.py` 用它完成一次发号故障注入
和一次补打故障注入，随后重启服务并核对：

1. 故障请求客户端只看到连接中断；
2. 进程退出后直接打开 SQLite 能查到已提交的申请/补打；
3. 重启后同标记重试拿到原操作结果，序号与补打次数都不多消耗；
4. 重启后首个新编号恰好接续故障前的区间（验收中为 `ACC01-0016`，
   服务下一号 `ACC01-0017`，具体以运行输出为准）。

> 日常使用不要设置 `SNS_FAULT_HOOK`；该钩子只认显式请求头，普通客户端不会触发。

## 目录结构

```
repo/
├── run_server.py            # 服务启动入口 (python3 run_server.py)
├── acceptance.py            # 本机端到端验收 (两组并行 + 故障注入 + 重启对账)
├── Makefile                 # make run / test / accept / clean
├── numbersvc/
│   ├── __init__.py
│   ├── store.py             # SQLite  schema、事务、幂等、废号/补打领域逻辑
│   ├── server.py            # HTTP 路由、JSON 协议、故障注入钩子
│   └── client.py            # Python 客户端 + 命令行
└── tests/
    └── test_store.py        # 存储层单元测试
```

## 部署说明

- 仅需 Python 3.9+（开发与验收在 macOS 自带/框架 Python 3.13 上通过），无 pip 依赖。
- 数据就是一个 SQLite 文件（默认 `data/numbers.db`，可用 `--db` 或 `SNS_DB` 指定），
  备份直接拷贝该文件（建议先停服务或使用 SQLite 备份）即可。
- 服务默认只监听 `127.0.0.1`，供本机打印工作站调用；如需局域网访问，
  用 `--host 0.0.0.0` 并自行加上防火墙/鉴权。
- 打印机断线时的标准操作：**用原申请标记重试申请**（拿回原号），
  对已打印但损坏的袋子走**废号**，对需要重打的好袋子走**补打**——
  三者在查询接口的历史事件里区分明确。
