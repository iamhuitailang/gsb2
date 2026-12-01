# 门店电子价签模板发布服务

一个**零第三方依赖**（仅 Python 3.10+ 标准库：`http.server` + `sqlite3`）的本地模板发布服务，
用来复现「多个人同时编辑 / 发布 / 回退同一套门店价签模板」时的真实结果。

核心保证：

- **草稿乐观锁**：每次编辑必须携带打开时看到的草稿版本 `base_version`；从同一版本出发的两个修改
  只有一个成功，另一个收到 `409 draft_conflict`，响应里带当前草稿，可直接据此重试。
- **发布即快照**：发布按请求指定的草稿版本复制出一条**不可变**发布版本；之后草稿继续修改，
  已发布版本的内容逐字节保持不变。
- **门店回退 CAS + 审计**：门店指针切换（回退到旧版本）携带读取时的 `expected_version`，
  陈旧切换返回 `409 switch_conflict` 且**绝不覆盖**他人随后发布并上线的新版本；
  每次切换（成功与冲突）都写入审计，可查「原版本 → 去向」、操作人、时间与冲突时的实际当前指针。
- **失败无半套状态**：所有写操作都是单个 SQLite 事务（`BEGIN IMMEDIATE` + 校验 + 写入 + 提交），
  失败即回滚；核对脚本最后会直接打开数据库做完整性与指针链检查。
- **重启不丢指向**：数据落在 SQLite 文件，重启服务后草稿版本、发布快照、门店指针、审计轨迹全部保留。

## 快速开始

```bash
# 1) 启动服务（默认 127.0.0.1:8765，数据库 data/esl_template.db）
./scripts/run.sh
# 或：python3 -m esl_publish.server --port 8765 --db data/esl_template.db

# 2) 另开一个终端，跑可重复的全流程核对（自动拉起/重启服务，无需手动操作）
./scripts/verify.sh            # 等价于 python3 scripts/verify_flow.py
./scripts/verify.sh --rounds 12
```

启动后浏览器打开 <http://127.0.0.1:8765/> 可看到只读状态看板（草稿、发布版本、门店指针、切换轨迹）。

核对脚本每次重建 `.verify/last-run/`，里面有：

- `esl-template.db` —— 本次核对用的数据库（可自己用 `sqlite3` 打开查看）；
- `server.log` —— 服务访问与错误日志；
- `report.json` —— 每一项断言的通过/失败与详情。

全部通过时退出码为 `0`，否则为 `1`，可直接接 CI 或评分脚本。

## 内置演示数据

首次启动（空库）自动播种：

| 数据 | 内容 |
| --- | --- |
| 模板 | `esl-fresh-demo`「社区生鲜价签-短版」：296×128 画布，5 个元素（门店、商品名、价格、单位、促销）+ 示例数据 |
| 草稿 | 草稿版本 `v1`（即内置模板） |
| 发布版本 | `v1`（与草稿 v1 同内容的不可变快照） |
| 门店 | `store-001` 望京店、`store-002` 中关村店、`store-003` 亦庄店，当前均指向 `v1` |

## HTTP 接口

所有请求/响应均为 JSON（`Content-Type: application/json`）。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/` | 状态看板页面 |
| `GET` | `/api/health` | 健康检查 |
| `GET` | `/api/draft` | 读取当前草稿：`{version, content, updated_at}` |
| `PUT` | `/api/draft` | 编辑草稿，body `{base_version, content, actor?}`；成功 `200 {ok, draft}`，版本冲突 `409` |
| `GET` | `/api/versions` | 发布版本列表（摘要 + `content_sha256`，不含正文） |
| `GET` | `/api/versions/latest` | 全局最新发布版本全文（「读取当前版本」的全局入口） |
| `GET` | `/api/versions/{id}` | 读取某个不可变发布版本全文，如 `/api/versions/v1` |
| `POST` | `/api/publish` | 按确认的草稿版本发布，body `{draft_version, actor?, note?}` → `201 {ok, version}` |
| `GET` | `/api/stores` | 门店列表（含每家当前版本全文） |
| `POST` | `/api/stores` | 注册门店，body `{store_id, name, initial_version?}`（缺省指向最新发布版） |
| `GET` | `/api/stores/{id}` | 读取门店当前指向 |
| `POST` | `/api/stores/{id}/switch` | 切换/回退门店指针，body `{to_version, expected_version?, actor?, reason?}` |
| `GET` | `/api/stores/{id}/switches?limit=200` | 该门店切换审计（最新在前，含 `committed`/`conflict`） |

### 并发与冲突语义

- `PUT /api/draft` 的 `base_version` 必填且必须等于服务端当前草稿版本，否则 `409 draft_conflict`，
  响应体 `current` 就是最新草稿——客户端应丢弃本地内容、以 `current` 为基版本合并后重试。
- `POST /api/stores/{id}/switch` 携带 `expected_version` 时是 CAS：
  只有门店当前指针仍等于 `expected_version` 才推进到 `to_version`；
  否则返回 `409 switch_conflict`，响应 `current.current_version_id` 是真实当前版本，
  `event` 是落库的冲突审计（`from_version_id` = 你携带的原版本，`to_version_id` = 你的去向，
  `detail.actual_current_version` = 冲突时的实际指针）。
- 不带 `expected_version` 的切换是「显式强制切换」，仅建议管理操作使用；
  复现多人协作时所有回退都应携带读到的版本。
- 发布是追加式操作：两个请求同时确认同一草稿版本会各自生成一个新的不可变版本（id 不同、内容相同），
  不会互相覆盖；门店指针由后续的 switch CAS 决定。

## 手动复现一条完整故事线（curl）

```bash
# 终端 A：启动服务
./scripts/run.sh

# 终端 B：
B=http://127.0.0.1:8765
curl -s $B/api/draft | python3 -m json.tool          # 看到草稿 v1

# 1) 甲基于 v1 改草稿（把模板名改成带标记的内容）
curl -s -X PUT $B/api/draft -H 'Content-Type: application/json' -d '{
  "base_version": 1, "actor": "jia",
  "content": {"template_id":"esl-fresh-demo","name":"甲的定稿","elements":[
    {"id":"price","field":"price","font_size":46}]}
}' | python3 -m json.tool                              # → 草稿 v2

# 2) 乙也基于 v1 提交 → 409，并在 current 里看到 v2
curl -s -X PUT $B/api/draft -H 'Content-Type: application/json' -d '{
  "base_version": 1, "actor": "yi",
  "content": {"template_id":"esl-fresh-demo","name":"乙的修改","elements":[
    {"id":"price","field":"price","font_size":40}]}
}' | python3 -m json.tool

# 3) 甲确认草稿 v2 并发布 → v2；之后甲又改草稿到 v3，v2 内容不变
curl -s -X POST $B/api/publish -H 'Content-Type: application/json' \
  -d '{"draft_version":2,"actor":"jia","note":"甲确认"}' | python3 -m json.tool
curl -s $B/api/versions/v2 | python3 -m json.tool

# 4) 门店 store-001 先上线 v2（CAS：当前是 v1）
curl -s -X POST $B/api/stores/store-001/switch -H 'Content-Type: application/json' \
  -d '{"to_version":"v2","expected_version":"v1","actor":"bob"}' | python3 -m json.tool

# 5) Carol 发布 v3 并把 store-001 从 v2 切到 v3
curl -s -X POST $B/api/publish -H 'Content-Type: application/json' \
  -d '{"draft_version":3,"actor":"carol"}' | python3 -m json.tool
curl -s -X POST $B/api/stores/store-001/switch -H 'Content-Type: application/json' \
  -d '{"to_version":"v3","expected_version":"v2","actor":"carol"}' | python3 -m json.tool

# 6) Alice 拿着打开时看到的 v2 发起回退到 v1 → 409，当前已是 v3
curl -s -X POST $B/api/stores/store-001/switch -H 'Content-Type: application/json' \
  -d '{"to_version":"v1","expected_version":"v2","actor":"alice"}' | python3 -m json.tool

# 7) 查轨迹：Bob / Carol / Alice 的记录都在，原版本与去向清晰
curl -s $B/api/stores/store-001/switches | python3 -m json.tool

# 8) Alice 读到 v3 后重试回退 → 成功
curl -s -X POST $B/api/stores/store-001/switch -H 'Content-Type: application/json' \
  -d '{"to_version":"v1","expected_version":"v3","actor":"alice"}' | python3 -m json.tool
```

> 注意：上面的手工示例假设使用全新的 `data/esl_template.db`；若库中已有历史数据，
> 版本号以 `GET /api/versions` 实际返回为准。想从头演示可删除 `data/esl_template.db`
> （该文件已被 `.gitignore` 忽略），或直接运行 `./scripts/verify.sh`（它每次用独立临时库）。

## 核对脚本覆盖了什么

`scripts/verify_flow.py` 是黑盒端到端核对（只通过 HTTP 打真实子进程，最后只读打开 SQLite 做取证）：

1. **初始播种**：内置模板、`v1` 发布版、三家门店指向；
2. **并发保存**：3 轮双人同基竞争（每轮 1 成功 1 冲突 + 败者重试成功）、6 路同版本爆发
   （恰好 1 成功）、过期基版本/残缺内容/缺字段三类非法请求不改状态；
3. **并发发布与快照**：确认稿发布后草稿继续改，已发版本内容冻结；4 路并发发布同一草稿
   全部成功、id 唯一、内容一致；版本 id 连续；
4. **回退防覆盖（确定性叙事）**：严格按 Bob 上线 v2 → Carol 发布并上线新版 → Alice 陈旧回退
   被拒 → 指针仍是 Carol 新版 → 审计三要素齐全 → Alice 重读重试成功 的顺序复现需求 4；
5. **竞态压力**：`--rounds N`（默认 6）轮独立门店的「并发发布+切换 vs 并发回退」CAS 竞争，
   每轮断言恰好一个切换生效、审计 1 committed + 1 conflict、冲突记录的实际当前等于最终指针；
   另有 8 路同店不同目标爆发（1 成功 7 冲突）；
6. **重启持久化**：SIGTERM 停服 → 同一 DB 重启 → 比对草稿/全部版本正文与指纹/全部门店指针/
   全部审计事件的完整快照一致；重启后编辑、发布、切换均可继续；
7. **落盘完整性**：`integrity_check`、`foreign_key_check`、草稿版本链连续、门店指针外键有效、
   发布 seq 连续、每店最终指针与最后一条 committed 审计一致、发布快照与所确认草稿逐字节一致、
   无孤立审计事件。

## 目录结构

```
repo/
├── esl_publish/
│   ├── __init__.py
│   ├── template.py        # 内置简短模板 + 三家演示门店
│   ├── store.py           # SQLite schema、事务、CAS、审计与全部领域逻辑
│   ├── server.py          # HTTP 路由、JSON 协议、CLI（python -m esl_publish.server）
│   └── static/index.html  # 只读状态看板
├── scripts/
│   ├── run.sh             # 本地启动服务
│   ├── verify.sh          # 运行流程核对（透传参数）
│   └── verify_flow.py     # 可重复端到端核对脚本（核心验收）
├── data/                  # 默认数据库目录（*.db 不入库）
└── README.md
```

## 设计说明（为什么这样能复现多人操作）

- 每个 HTTP 请求使用独立 SQLite 连接，写事务一律 `BEGIN IMMEDIATE`：同一时刻只有一个写事务，
  CAS 的「读当前值 → 比较 → 写」在数据库层串行化，因此并发请求不会出现丢失更新或交错写。
- 冲突不是错误处理的副作用，而是**一等审计事件**：被拒绝的陈旧请求也会留下 `conflict` 记录，
  里面有调用方认定的原版本、想去的版本和服务端看到的真实当前版本，便于复盘「谁覆盖了谁」。
- 发布版本是内容快照而非对草稿的引用，所以「确认时的内容」在任何后续编辑/并发下都稳定。
- 核对脚本用 `threading.Barrier` 让并发请求在同一时刻发出，并用多轮独立门店隔离轮次，
  避免上一轮结果影响下一轮断言；同时保留确定性顺序场景（阶段 4）精确复现题目描述的覆盖故事。
