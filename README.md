# ruler-api · 虚拟标尺刻度核对本地接口

实验课的虚拟标尺每把尺有若干段「生效刻度」（测量日区间 + 系数）。刻度可能上周录错、
今天才补一条**追溯**更正。本接口用来回答同一个问题：

> 同一笔原读数，在当时（按当时已知的刻度）应该怎样解释？现在（按全部已录入更正）又认可什么？

零第三方依赖，Python 3.10+ 标准库实现（`http.server` + `sqlite3`），数据落盘，重启不丢。

## 核心模型：两条时间轴

每段刻度同时携带两个日期：

| 字段 | 含义 | 例子 |
|---|---|---|
| `valid_from` / `valid_to` | 刻度适用的**实际测量日**闭区间 | `2026-01-04` ~ `2026-01-06`（第 4–6 日） |
| `coefficient` | 校准系数 | `3` |
| `known_on` | 该刻度被**录入/知悉**的日期（更正何时进入系统） | `2026-01-08`（第 8 日录入） |

- 刻度**只追加、不改不删**。新刻度可以只覆盖旧区间的一小段；重叠处由追加顺序靠后的
  刻度胜出，**被盖到的两边仍沿原系数**（扫描线折叠成互不重叠的有效时间线）。
- 「按知悉日期 `known_on=K` 看」= 只纳入 `known_on <= K` 的刻度再做叠加。
  因此第 8 日才录入的更正，在第 7 日视图里不存在。
- 已签发单据（document）在签发时**快照当时采用的刻度**，之后刻度再怎么更正都不影响旧单。

## 需求 5 的示例（内置在演示脚本里）

把「第 N 日」映射为 `2026-01-0N`：

- 基础刻度：第 1–10 日系数 **2**（第 1 日录入）；
- 更正刻度：第 8 日录入，追溯适用于第 4–6 日系数 **3**；
- 第 5 日原读数 `10`：
  - 第 7 日的知悉视图：`10 × 2 =` **20**；
  - 第 8 日 / 目前认可：`10 × 3 =` **30**；
  - 第 7 日签发的旧单 `DOC-20260107-0001` 冻结为 **20**（快照系数 2）；
  - 更正后重新签发 `DOC-20260108-0002` = **30**，并标注旧值 20 → 新值 30；
  - 杀掉服务、用同一个数据库重启后，两个单号和内容都能查到。

一键跑完整剧本（自动起真实子进程、含重启校验与并发冲突）：

```bash
python3 scripts/demo.py
```

跑测试：

```bash
python3 -m unittest discover -s tests -v
# 或
python3 -m pytest -q
```

## 启动服务

```bash
python3 -m ruler_api            # 默认 127.0.0.1:8765, 数据库 data/rulers.db
python3 -m ruler_api --port 9000 --db /path/to/rulers.db
# 也可用环境变量 RULER_PORT / RULER_DB
```

健康检查：`curl http://127.0.0.1:8765/api/health`

## API 一览

所有请求/响应均为 JSON。创建类接口返回 `201`；冲突返回 `409`，错误体统一为
`{"error": {"code": "...", "message": "...", "details": ...}}`。

### 1. 尺子与刻度

```bash
# 建尺（id 可自带，便于脚本固定；不传则自动生成）
curl -s localhost:8765/api/rulers -H 'Content-Type: application/json' \
  -d '{"id":"demo-ruler","name":"实验课虚拟标尺A"}'

# 追加一条刻度（立即生效，内部记为一个已应用批次）
curl -s localhost:8765/api/rulers/demo-ruler/segments -H 'Content-Type: application/json' \
  -d '{"valid_from":"2026-01-01","valid_to":"2026-01-10","coefficient":2,"known_on":"2026-01-01"}'

# 查尺子（含 version 乐观版本号与全部刻度）
curl -s localhost:8765/api/rulers/demo-ruler

# 某知悉日的有效系数时间线（折叠后的分段）
curl -s 'localhost:8765/api/rulers/demo-ruler/timeline?known_on=2026-01-07'

# 单个测量日在指定知悉日能看到的系数；可顺带传原读数直接算值
curl -s 'localhost:8765/api/rulers/demo-ruler/resolve?measured_on=2026-01-05&known_on=2026-01-07&raw_value=10'
# -> coefficient 2, value 20
curl -s 'localhost:8765/api/rulers/demo-ruler/resolve?measured_on=2026-01-05&known_on=2026-01-08&raw_value=10'
# -> coefficient 3, value 30
```

### 2. 原读数（无刻度时存原值 + uncalibrated，补刻度后自动重算）

```bash
curl -s localhost:8765/api/readings -H 'Content-Type: application/json' \
  -d '{"ruler_id":"demo-ruler","raw_value":10,"measured_on":"2026-01-05","recorded_on":"2026-01-05"}'
# 返回 reading.id；响应里的 interpretation 即当前认可解释

# 查读数详情（当前解释 + 全部单据）；?known_on= 可做历史回看
curl -s localhost:8765/api/readings/rd_xxxxxxxx
curl -s 'localhost:8765/api/readings/rd_xxxxxxxx/interpretation?known_on=2026-01-07'

# 列表可按尺过滤
curl -s 'localhost:8765/api/readings?ruler_id=demo-ruler'
```

测量日当时没有任何刻度覆盖时，读数保存为 `status: "uncalibrated"`、`value` 等于原值；
之后追加覆盖该日的刻度，再查同一读数即得到校准值——原读数始终不变。

### 3. 更正批次：预览 → 确认（同批生效）→ 冲突可见

```bash
# 预览：不落库。返回生效前后时间线、新中间边界、被影响读数(前后值)、
# 旧区间被盖两边的残留段；若 base_version 已过期还会给出 drift_conflicts
curl -s localhost:8765/api/rulers/demo-ruler/corrections/preview \
  -H 'Content-Type: application/json' \
  -d '{"base_version":1,"items":[
        {"valid_from":"2026-01-04","valid_to":"2026-01-06","coefficient":3,"known_on":"2026-01-08"}]}'

# 正式建批次（pending，保存预览快照；base_version 取 GET /rulers 的 version）
curl -s localhost:8765/api/rulers/demo-ruler/correction-batches \
  -H 'Content-Type: application/json' \
  -d '{"base_version":1,"items":[
        {"valid_from":"2026-01-04","valid_to":"2026-01-06","coefficient":3,"known_on":"2026-01-08"}]}'
# -> {"batch":{"id":"cb_...","status":"pending", ...}}

# 确认：一个事务内插入全部刻度并把 ruler.version +1
curl -s -X POST localhost:8765/api/correction-batches/cb_xxxxxxxx/confirm

# 批次查询/列表/取消
curl -s localhost:8765/api/correction-batches/cb_xxxxxxxx
curl -s 'localhost:8765/api/correction-batches?ruler_id=demo-ruler'
curl -s -X POST localhost:8765/api/correction-batches/cb_xxxxxxxx/cancel
```

**并发重叠语义**：两人都基于版本 1 提交区间重叠的批次 A、B。先确认的 A 生效
（版本 → 2）；B 确认时在 `BEGIN IMMEDIATE` 事务内检测到自己的区间与
`version_at_apply > base_version` 的已生效刻度（即 A 的刻度）相交，于是：

- B 落库为 `status: "conflicted"`，`conflict` 中保存合并后的冲突范围
  （如 `2026-01-05 ~ 2026-01-06`）及双方系数/批次；
- 确认接口返回 `409 batch_conflict`，响应 `error.details.batch` 即冲突批次；
- 之后随时 `GET /api/correction-batches/{B}` 查看冲突范围；B 的刻度不会进入解析。

区间不重叠的并发更正不会被拒绝，会按追加顺序合并生效。

### 4. 签发单据与重新签发（快照 + 新旧对照 + 重启可查）

```bash
# 按指定签发日(= 当时知悉截止日)签发；不传 issued_on 则用今天
curl -s -X POST localhost:8765/api/readings/rd_xxxxxxxx/documents \
  -H 'Content-Type: application/json' -d '{"issued_on":"2026-01-07"}'
# -> doc_no "DOC-20260107-0001"，document.snapshot.used_segment 冻结当时采用的刻度

# 更正后重新签发：自动（或用 reissue_of 指定）关联上一张单，
# change 里给出 previous_doc_no / previous_value / new_value / delta
curl -s -X POST localhost:8765/api/readings/rd_xxxxxxxx/documents \
  -H 'Content-Type: application/json' -d '{"issued_on":"2026-01-08"}'

# 按单号查内容；按读数查全部单据
curl -s localhost:8765/api/documents/DOC-20260107-0001
curl -s 'localhost:8765/api/documents?reading_id=rd_xxxxxxxx'
```

单据编号格式 `DOC-YYYYMMDD-<全局序号4位>`，只增不改；SQLite 文件持久化，
重启服务后单号与完整快照（所用刻度的区间/系数/知悉日/批次）均可查。

## 接口清单

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查 |
| POST/GET | `/api/rulers` | 建尺 / 列尺 |
| GET | `/api/rulers/{id}` | 尺详情（含 `version` 与全部刻度） |
| POST | `/api/rulers/{id}/segments` | 直接追加单条刻度（立即生效） |
| GET | `/api/rulers/{id}/timeline?known_on=` | 指定知悉日的有效分段时间线 |
| GET | `/api/rulers/{id}/resolve?measured_on=&known_on=&raw_value=` | 单日系数/解释 |
| POST | `/api/rulers/{id}/corrections/preview` | 批次预览（受影响读数、边界、残留段、漂移） |
| POST | `/api/rulers/{id}/correction-batches` | 创建待确认批次 |
| GET | `/api/correction-batches?ruler_id=` | 批次列表 |
| GET | `/api/correction-batches/{id}` | 批次详情（含预览/冲突） |
| POST | `/api/correction-batches/{id}/confirm` | 确认生效或返回 409 冲突 |
| POST | `/api/correction-batches/{id}/cancel` | 取消 pending 批次 |
| POST/GET | `/api/readings` | 录入原读数 / 列表（可按尺过滤） |
| GET | `/api/readings/{id}?known_on=` | 读数详情 + 当前/历史解释 + 单据 |
| GET | `/api/readings/{id}/interpretation?known_on=` | 仅取解释结果 |
| POST | `/api/readings/{id}/documents` | 签发/重新签发单据 |
| GET | `/api/documents?reading_id=` | 单据列表 |
| GET | `/api/documents/{doc_no}` | 按单号查单据内容 |

## 代码结构

```
ruler_api/
  engine.py    # 纯领域逻辑: 日期/Decimal、双时间轴解析、扫描线折叠、预览、冲突求交
  store.py     # SQLite schema 与编排: 尺/刻度/读数/批次/单据, 事务与乐观冲突
  server.py    # stdlib HTTP JSON 路由与 CLI 入口
  jsonutil.py  # date/Decimal -> JSON 的统一转换
  errors.py    # ApiError
  __main__.py  # python -m ruler_api
scripts/
  demo.py      # 需求5 端到端剧本(真实子进程 + 重启 + 并发冲突断言)
tests/
  test_engine.py   # 引擎单元测试
  test_api.py      # HTTP 集成测试(含线程并发、重启持久化)
data/          # 运行期 SQLite(已 gitignore)
```

## 设计要点对照需求

1. **每尺独立、无刻度先存原值**：所有刻度/读数/批次按 `ruler_id` 隔离；读数只存不可变
   原读数与测量日，解释实时计算；无覆盖即 `uncalibrated`，补刻度后同一读数自动重算。
2. **局部更正 + 知悉日视图 + 目前认可值**：追加式刻度 + `(known_on 过滤, seq 取最新)`
   解析；`timeline/resolve` 支持任意 `known_on`；读数详情默认给当前认可值；预览返回
   三段折叠时间线、新边界与两边残留段。
3. **预览 → 同批确认 → 并发冲突可见**：预览不落库且给出受影响读数与中间边界；批次条目
   单事务插入并推进版本；`BEGIN IMMEDIATE` + 版本/区间双重判定，败者 `conflicted`
   持久化冲突范围并可随时查询。
4. **签发快照 + 重新签发对照 + 重启可查**：单据保存所用刻度完整快照与 `change` 新旧值；
   新单新号、旧单不动；SQLite 持久化，demo 与测试均覆盖杀进程/重开库后的查询。
5. **示例数字**：`scripts/demo.py` 与 `tests/test_api.py` 分别从 HTTP 子进程和进程内
   服务两条路径断言 20 / 30 / 旧单 20 / 新单 30 / 重启可查。
