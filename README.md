# 缩微胶片卷间接头重拍 · 本机版本化查询接口（虚构演示）

一个纯 Python 3 标准库实现的本机查询服务，用来演示缩微胶片几卷接头重拍时的
**帧号段映射、同页双副本首选顺序、批次化版本兼容、更正预览/确认、冲突留存
与重启复核**。所有册号、卷号、帧号、抄找编号、人物均为虚构，不对应任何真实档案。

- 无第三方依赖、无需联网、无需安装；Python 3.10+ 即可（开发环境为 3.13）
- 同时提供：HTTP JSON 接口、单页中文控制台、命令行查询、一键端到端演示、单元/接口测试
- 数据落在本机 SQLite（`data/filmindex.db`；演示用 `tmp/demo-film.db`）

## 题面样例（第 5 条，已做成硬断言）

| 项 | 虚构标识 | 含义 |
| --- | --- | --- |
| 册号 | `CE-46875`（《接头重拍演示册（虚构）》） | 册内页码 1–14 |
| 第一卷 | `R1`，固定帧位 1–12 | 帧号段 `R1-S3`：帧 9–12 → 册页 3–6，**R1:F09 = 第 3 页** |
| 第二卷 | `R2`，固定帧位 1–12 | 帧号段 `R2-S1`：帧 1–4 → 册页 3–6，**R2:F01 = 第 3 页**（与 R1:F09 是同一张纸） |
| 旧抄找编号 | `CZ-46875/R1/F09`、`CZ-46875/R2/F01` 等 | 缺帧也保留编号，可沿旧批注索引检索 |

业务时间线：

1. **公布批次 B1（旧批注索引 · 1987 抄找本）**：第 3 页有两份副本，当时确认的首选是
   `R1:F09`，`R2:F01` 作为另一份可追踪。
2. 第一卷 `R1-S2`（帧 3–8 → 页 3–8）整段缺片：帧位 F03–F08 不重排，旧抄找号全部保留。
3. 更正单 CR-0001（归档员·甲）先**预览**受影响页（仅第 3 页），一次确认后发布 **B2**：
   标记 `R1:F09` 缺失，第 3 页首选改为 `R2:F01`；`R1:F09` 记录保留、降为第二候选。
4. 更正单 CR-0002（归档员·乙）仍基于 B1 提交**互相冲突**的更正（维持 R1 首选）。
   确认时服务返回 **409** 与冲突报告：后提交者能看到第 3 页已被甲在 B2 改过
   （首选 `R1:F09 → R2:F01`、R1:F09 可读→缺失）。该矛盾更正与报告作为冲突永久留存。
5. 无论重启多少次，用 `?batch=B1` 或 CLI `--batch B1` 都能取回 B1 当时的
   **R1:F09 原记录**；按 B2 则复核新首选与缺页记录。

## 五条要求分别怎么落实

| 要求 | 设计与入口 |
| --- | --- |
| 1. 固定帧号段对应连续册页；缺段保留帧位；按卷+帧、按册+页都能查 | 帧号段含 `frame_start/frame_end/page_start/status`，段内一帧一页连续映射 `页 = page_start + (帧 - frame_start)`；缺段状态不改帧号。接口 `GET /api/reels/{r}/frames/{f}`、`GET /api/books/{b}/pages/{p}`、`GET /api/missing`；CLI `frame` / `page` / `missing` / `reels` |
| 2. 同页两份副本；按当时确认的首选顺序返回；可追到另一份；矛盾保留不抹除 | 每个批次快照带 `preferences`（copy_id 有序），页查询返回 `preferred` + `copies`（含 rank/帧状态/旧抄找号）+ `other_copies`；冲突更正写入 `conflicts` 表并在 `GET /api/conflicts` 与页视图 `open_conflicts` 中可见 |
| 3. 补录卷首重拍先预览受影响页，一次确认才改首选；旧批次查回当时帧 | `POST /api/corrections` 创建即返回 `preview`（逐页 before/after 差异，不写公布状态）；`POST /api/corrections/{id}/confirm` 是唯一改首选的动作，成功即生成不可变新批次快照；所有查询支持 `?batch=B1` |
| 4. 两个冲突更正同时确认时后提交者看到哪页已改；重启后按已公布批次复核首选与缺页 | 确认在锁内做“头批次检查 + 改动页重叠判定”，基于旧批次且重叠即 409，载荷含 `already_changed`（批次/提交人/时间/逐页变更行）；批次为 SQLite 不可变快照，`scripts/demo.py` 场景 5 用全新进程 CLI 复核，测试含双线程并发确认 |
| 5. 固定样例验收 | `scripts/demo.py` 的硬断言、`tests/test_domain.py` 与 `tests/test_api.py` 全部锁定上述锚点与 B1/B2 对照 |

## 快速开始

```bash
# 一键端到端演示（重建 tmp/demo-film.db，跑全部断言 + 新进程重启复核 + HTTP 冒烟）
python3 scripts/demo.py
# 或 ./run_demo.sh

# 自动化测试（领域 + 真实 HTTP 路由 + 并发冲突）
python3 -m unittest discover -s tests -v

# 启动本机接口与中文控制台
python3 -m film.cli serve --port 8765
# 浏览器打开 http://127.0.0.1:8765/  （控制台可点按完成 查询→预览→确认→看 409 冲突）

# curl 全流程走查（自动起停服务，使用 tmp/curl-demo.db）
bash scripts/curl_walkthrough.sh
```

也可以直接用 CLI 查询默认库（首次运行自动建库并写入 B1）：

```bash
python3 -m film.cli frame --reel R1 --frame 9 --batch B1
python3 -m film.cli page  --book CE-46875 --page 3 --batch B1 --json
python3 -m film.cli batches
python3 -m film.cli missing --batch B2
```

## HTTP 接口一览

基础地址 `http://127.0.0.1:8765`，所有查询接口支持 `?batch=B1|B2|head`（默认 `head`）。
写接口使用 JSON；冲突返回 `409`，资源不存在 `404`，参数/规则错误 `400`。

### 查询

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | 服务健康、当前头批次、数据库路径 |
| `GET /api/books` / `GET /api/books/{book_id}` | 虚构册号 |
| `GET /api/reels` / `GET /api/reels/{reel_id}` | 卷与固定帧号段 |
| `GET /api/reels/{reel_id}/frames/{frame}?batch=` | **按卷+帧查**：帧位、所属段、映射册页、帧状态、旧抄找号 |
| `GET /api/frame?reel=R1&frame=9&batch=B1` | 上面的查询参数别名 |
| `GET /api/books/{book_id}/pages/{page}?batch=` | **按册+页查**：批次当时的首选顺序、全部副本、帧段对应、缺帧保留位、现行冲突 |
| `GET /api/missing?batch=` | 缺段/缺帧保留记录清单 |
| `GET /api/batches` / `GET /api/batches/head` / `GET /api/batches/{id}` | 已公布批次与快照摘要 |
| `GET /api/corrections` / `GET /api/corrections/{id}` | 更正单（含预览/冲突报告） |
| `GET /api/conflicts` | 被拒并保留的矛盾线索 |
| `GET /api/events?limit=` | 审计事件 |
| `GET /` | 单页演示控制台 |

### 更正流程（预览 → 一次确认）

```bash
# 1) 创建更正单：服务端在基准批次上推演并返回预览（不改变公布版）
curl -X POST http://127.0.0.1:8765/api/corrections \
  -H 'Content-Type: application/json' -d '{
    "submitter": "归档员·甲",
    "title": "R1:F09 复核判缺，第3页改首选 R2:F01",
    "base_batch_id": "B1",
    "ops": [
      {"type": "mark_frame_missing", "reel_id": "R1", "frame": 9,
       "reason": "卷尾重拍帧复核判缺"},
      {"type": "set_preference", "book_id": "CE-46875", "page": 3,
       "order": ["CP-P3-R2F1", "CP-P3-R1F9"]}
    ]
  }'
# → 201，响应 correction.preview.affected_pages 给出第3页 before/after 差异；
#   此时 GET .../pages/3?batch=head 仍是 B1 的 R1:F09。

# 2) 一次确认：成功则发布 B2；若基准过期且与头批次改动同页，返回 409
curl -X POST http://127.0.0.1:8765/api/corrections/CR-0001/confirm
# → 201 {"ok":true,"batch":{"batch_id":"B2",...}}
#   冲突时 → 409 {"error":"conflict","conflict":{"already_changed":[
#     {"batch_id":"B2","submitter":"归档员·甲","pages":[{"page":3,"lines":[...]}]}]}}
```

支持的更正操作（`ops` 顺序执行、逐条校验）：

- `{"type":"mark_frame_missing","reel_id":"R1","frame":9,"reason":"..."}`：把可读帧标记为缺失（覆盖段状态，帧位与记录保留）
- `{"type":"restore_frame",...}`：撤销单帧缺失标记
- `{"type":"set_preference","book_id":"CE-46875","page":3,"order":["copy_id",...]}`：确认该页**全部副本**的总顺序；漏任何一份都会被 400 拒绝（不允许借改首选抹掉副本）
- `{"type":"add_copy","copy":{...}}`：补录一份卷首/卷尾重拍副本，可带 `prefer:true`

更正单状态机：`previewed → confirmed`（产生新批次；重复确认幂等返回同一批次）；
或 `previewed → conflicted`（确认时与已公布批次重叠，报告落库、冲突留存）。

## 数据与一致性模型

- **批次即快照**：`batches` 表每行保存 `ops_json` 与应用后的完整 `snapshot_json`
  （外加 sha256）。B1 是 1987 旧批注索引基线；B2 由 B1 快照应用 CR-0001 的操作得到，
  之后任何查询都可精确回到任一批次。
- **预览是纯函数推演**：`film/state.py::build_preview` 在深拷贝上应用 ops 并生成
  页级/帧级差异，不写任何公布状态；预览结果随更正单持久化，便于复核。
- **冲突判定**：确认时比较更正基准批次与当前头批次之间的快照页差异，若与本更正
  影响的册页/帧相交，则拒绝覆盖并生成归因报告（哪个批次、谁、什么时间、改了哪些行）。
  进程内写锁 + SQLite 事务保证并发确认下只有一个批次成功（见并发测试）。
- **持久化与重启**：所有批次、更正单、冲突、审计事件在 SQLite；WAL 模式。
  演示脚本场景 5/6 分别用全新 CLI 进程和全新 HTTP 服务进程打开同一数据库验证。
- 默认数据库路径 `data/filmindex.db`，可用全局 `--db PATH` 或环境变量 `FILM_DB` 覆盖；
  `*.db` 已在 `.gitignore` 中，演示数据每次由 `scripts/demo.py` 重建，可随意删除。

## 目录结构

```
repo/
├── film/                    # 应用包（纯标准库）
│   ├── seed.py              # 虚构夹具与 B1 基线（题面锚点）
│   ├── state.py             # 帧段映射 / 快照状态 / ops / 预览差异 / 查询视图
│   ├── store.py             # SQLite 表结构与读写
│   ├── service.py           # 用例编排：查询、预览、确认、冲突报告
│   ├── api.py               # ThreadingHTTPServer 路由与 JSON 契约
│   ├── cli.py               # serve / page / frame / batches / missing / conflicts
│   ├── __main__.py
│   └── web/index.html       # 单页中文演示控制台（无外部资源）
├── scripts/
│   ├── demo.py              # 五条要求端到端演示 + 断言 + 重启/HTTP 验证
│   └── curl_walkthrough.sh  # curl 全流程走查
├── tests/
│   ├── test_domain.py       # 映射、批次、预览确认、冲突、重启、并发
│   └── test_api.py          # 真实 HTTP 路由 / 状态码 / 409 载荷 / 控制台页面
├── run_demo.sh
└── README.md
```

## 验收自查

```bash
python3 scripts/demo.py            # 期望末行：全部断言通过（30+ 项检查）
python3 -m unittest discover -s tests -v   # 期望全部 ok
```

演示脚本会实际启动一个临时 HTTP 服务进程并请求 B1/B2 接口，再用独立 CLI 进程
复核数据库；任一断言失败都会以非零码退出。
