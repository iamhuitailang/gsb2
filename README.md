# receiptver · 教学量具凭条版本关系本机服务（Go）

一批教学量具只能按**整箱**借给课程；箱子里的量具会损坏、换件，箱子甚至可能停用，
但**老课程做完之后的归还仍然要认**。本项目是一个纯 Go 标准库实现的本机小服务，
专门用来验证「签发凭条 ↔ 箱内清单版本」之间的版本关系，覆盖：

- 凭条签发时**冻结**当时的箱内清单；之后换件产生新清单版，旧凭条的归还核对仍看原清单；
- **更正版凭条**带更正序号，归还记录只属于具体凭条、不跨单迁移；新旧单都要补交时，
  精确指明「哪一份凭条（序号几）中的哪一件」；
- 同一请求重发拿到**字节级相同的原回应**；两个核对员并发确认不同清单时**不可能都通过**
  （写锁串行化 + 凭条 Rev 乐观锁 CAS + 清单版号校验）；
- 追加式**哈希变更链**（可校验篡改/断链），并支持**按时刻查询当时看得见什么**；
- 内置需求 5 的固定样例：同箱换两件 → 新清单出现 → 旧凭条先归回一件 → 旧单继续归还 →
  重复确认不增加完成件数。

> 边界：箱子是**虚构测量单元**。服务只记录「格式版号、生效时间、清单版本、已签发凭条、
> 归还/确认记录、变更链」，**不做**库存数量、采购、账户、认证授权等功能。
> 数据为内存态（重启清空），适合本机测试与验收；`-seed` 可一键写入演示样例。

---

## 快速开始

要求 Go 1.22+（开发机使用 go1.27 验证；仅依赖标准库，无需联网下载依赖）。

```bash
# 1) 跑全部自动化测试（含真实 HTTP 并发用例，建议加 -race）
go test ./...
go test -race ./...

# 2) 运行需求 1-5 的固定验收样例（进程内 HTTP，打印 PASS/FAIL 走查，失败则退出码非 0）
go run ./cmd/demo
# 或 make demo

# 3) 启动本机 HTTP 服务
go run ./cmd/server                 # http://127.0.0.1:8080，空库
go run ./cmd/server -seed           # 启动并写入需求5样例 BOX-DEMO
# 或 make server / make seed-demo

# 4) 服务起来后，用 curl 脚本手工走查
bash scripts/demo.sh                # 可 BASE=http://127.0.0.1:9090 bash scripts/demo.sh
```

目录结构：

```
cmd/server/main.go        HTTP 服务入口（flag: -addr、-seed；优雅停机、访问日志）
cmd/demo/main.go          需求1-5 可执行验收样例（输出中文走查与断言）
internal/domain           领域模型：Box / Manifest / Receipt / Event
internal/store            并发安全内存状态 + 追加式哈希变更链（写事务、深拷贝读）
internal/service          业务规则：版本冻结、更正链、幂等去重、OCC 确认、歧义处置、时刻查询
internal/api              HTTP/JSON 路由、Idempotency-Key 响应缓存、错误模型、中间件
internal/scenario         黑盒固定验收场景（被 cmd/demo 与场景测试共用）
internal/seed             `server -seed` 的需求5固定时间线数据
internal/{store,api,scenario}/*_test.go  单元/并发/端到端测试
scripts/demo.sh           curl 手工走查脚本
```

---

## 核心概念与语义

| 概念 | 字段/标识 | 语义 |
|---|---|---|
| 测量箱 Box | `box_id`（如 `BOX-S5`） | 虚构测量单元，量具整箱借用的载体 |
| 清单版 Manifest | `revision`（箱内唯一，如 `LIST-V1`）+ `format_version`（格式版号，默认 `meas-manifest/1`）+ `effective_at`（生效时间） | 某一时刻箱内完整量具清单；换件即发布新版，**旧版永不覆盖** |
| 凭条 Receipt | `id`（`RCP-0001`）、`manifest_revision`、`items[]`（签发快照） | 一份使用凭条；签发瞬间把清单条目（key/name/spec）深拷贝冻结 |
| 更正链 | `root_id`（原单 ID）、`correction_seq`（原版 0，更正版 1,2…）、`correction_of` | 更正版凭条另带序号；同一 `root_id` 下序号唯一 |
| 归还记录 | `receipt.items[].returned*` + `return_records[]` | 状态属于**这一份凭条**；重复确认同一件不新增记录、不增加 `returned_count` |
| 核对确认 | `confirmation{checker_id, checked_manifest_revision, base_rev}` | 核对员按某清单版确认；凭条 `rev` 为乐观锁版本，并发 CAS 只有一个成功 |
| 变更链 Event | `seq`、`type`、`payload`、`prev_hash`、`hash` | 每次提交追加一条，`hash = SHA256(规范化字段+payload+prev_hash)`，可校验 |
| 业务时间 vs 链上时间 | 请求体可选 `effective_at`/`issued_at`/`at`；事件 `time` 为服务受理时刻 | 时刻查询基于业务时间；链完整性基于受理顺序 |

关键规则：

1. **版本冻结**：凭条只认自己 `manifest_revision` 对应的快照。对旧单归还新清单里的编号 →
   `404 ITEM_NOT_IN_RECEIPT`，错误详情回带该单的 `available_keys` 与箱内全部版号。
2. **记录不迁移**：签发更正版时不会复制/搬移原单的归还状态；R2 从自己的零状态开始。
3. **歧义坐标**：箱级归还（只给 `item_key`）时，若该编号在多份**待还**凭条中出现，
   返回 `409 AMBIGUOUS_RETURN_TARGET` 与 `candidates[]`，每个候选都是
   `receipt_id + correction_seq + manifest_revision + item` 的精确坐标；
   客户端改用 `POST /api/v1/receipts/{id}/returns` 指定单据即可。
4. **幂等**：写接口支持 `Idempotency-Key` 头或 body `idempotency_key`。
   同 key + 同请求指纹（method/path/原始 body 的 SHA-256）重放 → 缓存的首次状态码与响应体；
   同 key 不同体 → `409 IDEMPOTENCY_KEY_REUSED`。此外领域层对同一件的重复归还有自然去重。
5. **并发确认**：确认请求带 `expected_rev`（读取时的 `receipt.rev`）。服务在同一写锁内
   先做 CAS、再查 `ALREADY_CONFIRMED`、再校验 `checked_manifest_revision == receipt.manifest_revision`。
   两个核对员同时确认不同清单时，无论锁竞争顺序如何，都恰好一个成功（正确清单方最终通过），
   另一个得到 `409 STALE_REVISION` 或 `409 LIST_REVISION_MISMATCH`。

---

## HTTP API 一览

基础路径 `/api/v1`，请求/响应均为 JSON；时间字段为 RFC3339。错误响应统一为
`{"error":{"code":"...","message":"...","details":{...}}}`。

### 健康与变更链

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/healthz` | 健康检查 |
| GET | `/api/v1/chain?box_id=&receipt_id=&limit=` | 变更链事件（升序，可过滤/截取） |
| GET | `/api/v1/chain/verify` | 重算哈希链：`{valid, event_count, broken_seq, reason}` |

### 测量箱与清单版

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/v1/boxes` | 建箱：`{box_id?, name, note?}`（ID 可自动 `BOX-0001`）→ 201 |
| GET | `/api/v1/boxes` | 全部箱子 |
| GET | `/api/v1/boxes/{boxID}` | 箱详情 |
| POST | `/api/v1/boxes/{boxID}/manifests` | 发布清单版：`{revision?, format_version?, effective_at?, note?, actor?, items:[{key,name,spec?}]}` |
| GET | `/api/v1/boxes/{boxID}/manifests/{revision}` | 读取某版清单（旧版永久可查） |
| GET | `/api/v1/boxes/{boxID}/versions` | 箱内全部清单版（按发布序号） |
| GET | `/api/v1/boxes/{boxID}/visible?at=<RFC3339>` | **时刻查询**：该时刻生效的清单 + 此前已签发凭条 |
| GET | `/api/v1/boxes/{boxID}/outstanding` | 箱下全部凭条的待补交投影（坐标精确） |
| GET | `/api/v1/boxes/{boxID}/chain` | 该箱变更链 |
| POST | `/api/v1/boxes/{boxID}/returns` | 箱级按编号归还：`{item_key, checker_id, at?}`，歧义返回 409 候选 |

### 凭条

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/v1/receipts` | 签发：`{box_id, course_id?, manifest_revision?（缺省=签发时刻生效版）, correction_of?（更正的原单）, correction_seq?（缺省自动）, issued_at?, issued_by?}` |
| GET | `/api/v1/receipts?box_id=&course_id=&root_id=` | 列表 |
| GET | `/api/v1/receipts/{id}` | 凭条完整状态（快照、计数、归还记录、确认、rev） |
| POST | `/api/v1/receipts/{id}/returns` | 凭条级归还：`{checker_id, at?, items:[{key}]}` → `{receipt, accepted[], duplicated[], returned_count, total_count}` |
| POST | `/api/v1/receipts/{id}/confirm` | 核对确认：`{checker_id, checked_manifest_revision, expected_rev?}` |

### 典型流程（需求 5 时间线）

```text
t0 2026-03-01T09:00+08:00  LIST-V1 生效：[GL-RULER-01, GL-CALIPER-OLD, GL-MIC-OLD]
t1 2026-03-01T11:00+08:00  旧课程签发 R1(RCP-0001)，冻结 LIST-V1
t2 2026-03-02T09:00+08:00  换两件 → LIST-V2：[GL-RULER-01, GL-CALIPER-NEW, GL-MIC-NEW]
t3 2026-03-02T12:00+08:00  旧单 R1 先归回 GL-CALIPER-OLD（完成 1/3）
...                        重复确认同件不增数；新编号 GL-CALIPER-NEW 上旧单被拒
...                        R1 再归回 GL-MIC-OLD、GL-RULER-01 → 3/3 complete
```

```bash
# 发布旧清单
curl -sS -X POST localhost:8080/api/v1/boxes/BOX-1/manifests \
  -H 'Content-Type: application/json' -d '{
    "revision":"LIST-V1","effective_at":"2026-03-01T09:00:00+08:00",
    "items":[{"key":"R1","name":"直尺"},{"key":"C-OLD","name":"旧卡尺"},{"key":"M-OLD","name":"旧千分尺"}]}'

# 签发旧凭条（冻结 LIST-V1）
curl -sS -X POST localhost:8080/api/v1/receipts \
  -H 'Content-Type: application/json' \
  -d '{"box_id":"BOX-1","course_id":"COURSE-A","manifest_revision":"LIST-V1"}'

# 换两件，发布新清单
curl -sS -X POST localhost:8080/api/v1/boxes/BOX-1/manifests \
  -H 'Content-Type: application/json' -d '{
    "revision":"LIST-V2","effective_at":"2026-03-02T09:00:00+08:00",
    "items":[{"key":"R1","name":"直尺"},{"key":"C-NEW","name":"新卡尺"},{"key":"M-NEW","name":"新千分尺"}]}'

# 旧单归还（把 RCP-0001 换成实际凭条号）
curl -sS -X POST localhost:8080/api/v1/receipts/RCP-0001/returns \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: ret-1' \
  -d '{"checker_id":"林核对员","items":[{"key":"C-OLD"}]}'
```

更正版与歧义处置示例见 `scripts/demo.sh` 第 6 步（BOX-CURL / R1C / 候选坐标）。

---

## 需求 → 实现与验收对照

| # | 要求 | 实现位置 | 自动化验收 |
|---|---|---|---|
| 1 | 虚构测量箱；记录格式版号、生效时间、已签发凭条；无库存/采购/账户 | `domain.Manifest{FormatVersion,EffectiveAt,...}`、`service.CreateBox/PublishManifest/IssueReceipt`；无任何库存/账户表 | `scenario.Run` 第 0/1 段；`api_test.TestHealthz` |
| 2 | 凭条引用签发时刻清单；换件后旧单仍看原清单 | 签发时深拷贝 `Items` 快照 + `ManifestRevision`；`applyReturnLocked` 只查本单快照；新版互不覆盖 | 场景 A 第 9/11/12 步；`api_test.TestConfirmAgainstWrongListRejected` |
| 3 | 更正版带序号；已还记录不挪新单；新旧都需补交时指明哪份哪件 | `Receipt.RootID/CorrectionSeq`；更正单独立快照与记录；`BoxReturn` 的 `AMBIGUOUS_RETURN_TARGET` 候选坐标；`Outstanding` 投影 | 场景 B 全段（R2 序号 1、记录不迁移、T-B 双候选、路由坐标） |
| 4 | 重发得原回应；并发确认不同清单不都通过；变更链；按时刻可见 | api 层 `idemStore` 字节级缓存；`Store.Update` 写锁 + `ConfirmReceipt` CAS/版本校验；`Event` 哈希链 + `VerifyChain`；`VisibleAt` | 场景 A7/A8、C 段双并发栅栏、D 段；`api_test.TestIdempotentReturnReplayByteIdentical`、`TestConcurrentConfirmCASOnlyOneWins`；`store_test` 篡改/断链检测；`go test -race` |
| 5 | 换两件 + 旧单先归一件 + 新清单后旧单可还 + 重复不增件 | `internal/scenario` 的 `req5Sample` 固定时间线；`internal/seed` 同款数据 | `go run ./cmd/demo`（约 60+ 断言）；`internal/scenario/scenario_test.go`；`scripts/demo.sh` |

测试命令：

```bash
go test ./...                 # 单元 + HTTP 端到端 + 验收场景
go test -race ./...           # 竞态检测（并发确认路径）
go test ./internal/scenario -v   # 查看验收场景每条 PASS
```

---

## 设计说明（为什么这样能满足验收）

- **单写锁 + 乐观版本双保险**：所有状态变更在 `Store.Update` 同一把写锁内完成，HTTP 处理器并发进入时
  业务提交天然串行；`Receipt.Rev` CAS 让「两个核对员基于同一旧版本确认」中后提交者得到 409，
  而不是互相覆盖。测试用 channel 栅栏让两个请求真正同时发出，并在 `-race` 下验证。
- **幂等分两层**：HTTP 层缓存首次响应保证「重发拿到原回应」（含响应体字节）；领域层按快照条目
  去重保证「换个 key 重复确认也不增加完成件数」。
- **时间双轨**：`effective_at/issued_at/业务 at` 是领域时间，支撑时刻查询；事件 `time` 是受理时间，
  支撑变更链顺序。固定样例用显式时间戳，使「按时刻查当时看得见什么」确定性可重复。
- **哈希链只增不改**：事件带 `prev_hash` 与自身 SHA-256，`/chain/verify` 与白盒单测分别验证
  正常链、payload 篡改、断链三种情况。
- **无外部依赖**：仅用 Go 标准库，`go build`/`go test` 在干净环境即可运行；内存存储避免任何
  数据库/文件权限问题，适合作为「专测版本关系」的本机服务。
