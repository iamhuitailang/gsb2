# 纸片本地分配接口

把一批纸片按各组份额比例分给若干课堂/小组，只发整张，余下的几张按小数余量从大到小
补发，并支持**部分确认后只重算未确认部分**（同一批纸后来只撤回一部分的场景）。

零外部依赖：仅用 Python 3 标准库（`http.server` + `sqlite3`），无需安装任何包。

## 快速开始

```bash
# 启动服务(默认 127.0.0.1:8000, 数据库 data/allocation.db)
python3 -m app.server

# 虚拟场次演示: 同一批纸只撤回一部分时如何处理(含第 5 条验收场景)
python3 demo/virtual_sessions.py

# 跑测试
python3 -m unittest discover -s tests -v
```

可选参数：`--host`、`--port`、`--db`（或环境变量 `ALLOC_DB`）。

## 分配规则（最大余数法 / Hamilton）

对总张数 `total` 和份额 `share_i`：

1. 配额 `quota_i = total * share_i / S`，先取整得**整份** `floor(quota_i)`；
2. 剩余张数按小数余量从大到小，每组补 1 张（**补份**，取值 0 或 1）；
3. 余量相同按**批次约定顺序**（入参 `groups` 数组顺序，靠前优先）；零份额组不参与补份。

全程整数运算：余量只比较分子 `(total*share_i) mod S`（分母 S 相同），不引入浮点误差。
每个节点都返回 `base`（整份）、`supplement`（补份）、`remainder_num`（余量分子）、
`amount`（实得），结果可追溯。

### 二级（多级）再分配

某个小组分到整数份后，可用其 `children` 按内部份额再分一次。子层以父节点**实际分到的
张数**为总量，递归套用同一算法，因此任何一级子级合计恒等于父级，绝不可能超发。

- 父节点分到 0 张时，其所有子级明确为 0（空组/零份额有明确结果）；
- 父节点分到正数张、但子级份额全为 0，无法再分，返回 `400 invalid_request`。

## 部分确认与重算（撤回一部分）

- `confirmations` 确认某节点：锁定该节点数量，其整棵子树冻结。
- `recompute` 改总数时，已确认节点保留原数量，只在**未确认节点之间**用最大余数法重分
  剩余量；锁定节点的旧子树原样接回（老分法留得住）。
- 若保留量超过新总量（任一层出现 `保留 > 可用`），返回 `422 shortfall`，**拒绝变更并
  保留原方案**，同时写一条 `recompute_rejected` 审计留痕。
- 祖先节点与后代节点的确认互斥，避免锁定范围交叉。

## 并发与可靠性

- 所有变更在单进程内用一把互斥锁把「读版本 → 计算 → 写库」串行化，配合
  `expected_version` 做乐观并发核对：基于过期版本的操作返回 `409 version_conflict`。
- 变更类请求带 `Idempotency-Key` 头即可安全重试：同一键回放首次响应，不会重复确认或
  重复扣减。
- 状态、确认记录、逐轮留痕全部落 SQLite（WAL 模式）。**重启后**可按批次查询当前方案、
  每次确认采用的数字，以及每一轮（含被拒轮次）的完整计划。

## HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/batches` | 创建批次并首轮分配 |
| GET  | `/batches/{id}` | 查询当前方案 |
| POST | `/batches/{id}/confirmations` | 确认节点（锁定） |
| POST | `/batches/{id}/recompute` | 改总数，仅重算未确认部分 |
| GET  | `/batches/{id}/rounds` | 逐轮留痕（每次确认/重算采用的数字） |
| GET  | `/batches/{id}/confirmations` | 确认记录 |
| GET  | `/healthz` | 健康检查 |

变更类请求体可带 `expected_version`；请求头可带 `Idempotency-Key`。

### curl 示例（验收第 5 条）

```bash
# 1) 10 张, 甲乙丙 1:1:1, 甲优先 -> 4,3,3
curl -s localhost:8000/batches -H 'Content-Type: application/json' -d '{
  "total": 10,
  "groups": [
    {"id":"jia","name":"甲","share":1},
    {"id":"yi","name":"乙","share":1},
    {"id":"bing","name":"丙","share":1}
  ]}'
# 记下返回的 batch_id 与 version=1

# 2) 甲确认 4 张
curl -s -X POST localhost:8000/batches/$BID/confirmations \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: confirm-jia' \
  -d '{"node_path":"jia","expected_version":1}'

# 3) 总数改到 8 -> 甲保留 4, 乙丙各 2
curl -s -X POST localhost:8000/batches/$BID/recompute \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: total-8' \
  -d '{"total":8,"expected_version":2}'

# 4) 总数再改到 3 -> 422 缺口, 原方案 4,2,2 保留
curl -s -X POST localhost:8000/batches/$BID/recompute \
  -H 'Content-Type: application/json' -d '{"total":3,"expected_version":3}'

# 5) 重启后查询每一轮采用的数字
curl -s localhost:8000/batches/$BID/rounds
```

### 二级再分配入参示例

```json
{
  "total": 9,
  "groups": [
    {"id": "jia", "name": "甲", "share": 1, "children": [
      {"id": "jia-1", "name": "甲一组", "share": 2},
      {"id": "jia-2", "name": "甲二组", "share": 1}
    ]},
    {"id": "yi", "name": "乙", "share": 1},
    {"id": "bing", "name": "丙", "share": 1}
  ]
}
```

## 错误码

| HTTP | `error.type` | 含义 |
| --- | --- | --- |
| 400 | `invalid_request` | 入参/份额非法（全零份额、空组却有正数总量等） |
| 404 | `batch_not_found` / `not_found` | 批次或路由不存在 |
| 409 | `version_conflict` | 版本不符的过期操作 |
| 409 | `already_confirmed` / `ancestor_confirmed` / `descendant_confirmed` | 重复或交叉确认 |
| 422 | `shortfall` | 保留量超过新总量，变更被挡、原方案保留 |

## 目录结构

```
app/
  apportion.py   # 纯函数分配算法(最大余数法 + 递归 + 锁定重算)
  store.py       # SQLite 持久化、版本号、幂等、审计留痕
  server.py      # HTTP 路由与错误码映射
demo/
  virtual_sessions.py   # 虚拟场次演示(部分撤回)
tests/
  test_apportion.py     # 算法与边界
  test_store.py         # 确认/重算/幂等/重启/留痕
  test_api.py           # HTTP、并发、422、重启查询
```
