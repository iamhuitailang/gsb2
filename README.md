# 校刊双审校：意见分发 → 第三人裁决 → 合并的本机 Python 接口

一个零第三方依赖（仅 Python 3.10+ 标准库 + SQLite）的本机演示系统，覆盖以下完整链路：

1. 同一版校刊文章有**两份互相独立的审校记录**；各自交回前是草稿，互不可见；
   编辑在此期间出了新版本，未交回的意见仍**锚定原版**，不会被悄悄搬到新版。
2. 比对时按**同一版段落标识（pid）归组**；“一方删整段、另一方只改一个词”
   判定为重叠冲突，片段里**两条原始意见都可见**。
3. 第三个人可以**领取**待裁决片段；裁决提交带**提交编号（submission_id）**，
   数据库唯一约束 + 条件更新保证两人并发处理同一片时**只接收一个结果**，
   另一个人看到“已经决定”并拿到同一条决定；同一编号重放幂等。
4. 合并前把每项决定对齐到正文**最新版本**：仍在原位置且锚点一致的可复用；
   **位置变了**（段落调序）或**文本冲突**（锚点对不上）的单列，不替编辑硬合。
5. 提供虚构样例与**跨进程并发 + 重启后可核对**的校验脚本，最终给出
   “哪几处可以一起应用”以及每项决定来自**两份意见**还是**第三次裁决**。

> 所有身份都是简单演示身份（`reviewer-a` / `reviewer-b` / `arbiter-chen` 或任意
> `--actor` / `X-Demo-User`），**不接外部登录、不发网络请求**。HTTP 服务只监听
> `127.0.0.1`，仅用于本机接口演示。

## 目录

```
journal_review/          包
  db.py                  SQLite schema、WAL 连接
  storage.py             Store：DAO + 原子 claim / decide + 合并落库
  domain.py              纯逻辑：归组、冲突检测、版本对齐、补丁、报告渲染
  seed.py                虚构样例（主样例 + 隐私锚定场景）
  api.py                 高层 Python 接口（CLI / HTTP / 脚本 / 测试共用）
  cli.py                 命令行接口
  server.py              标准库 HTTP JSON 接口
  __main__.py            python -m journal_review.cli 入口
scripts/
  verify_sample.py       并发 + 重启 + 全链路断言的可核对脚本
tests/
  test_workflow.py       unittest（含线程级并发竞态、重启持久化）
data/                    运行期生成（*.db 已被 .gitignore 忽略）
```

## 快速开始

```bash
# 1) 跑单元测试（10 个用例，含线程并发竞态）
python3 -m unittest discover -s tests -v

# 2) 一键重建样例并执行全部核对（隐私场景 / 4 进程领取竞态 /
#    4 进程裁决竞态 / 提交编号幂等 / 重启读计划 / 应用并核对合并正文）
python3 scripts/verify_sample.py

# 3) 或手动走一遍 CLI（默认库 data/journal_review.db）
python3 -m journal_review.cli seed-sample --db data/sample.db --force
python3 -m journal_review.cli distribute art-autumn --db data/sample.db
python3 -m journal_review.cli fragments --article art-autumn --db data/sample.db
python3 -m journal_review.cli plan art-autumn --db data/sample.db
```

`verify_sample.py` 每次重建 `data/sample.db`，结束后数据库保留最终状态
（3 个片段全部已裁决、已生成合并稿 `art-autumn-v3`、`applied_items` 留痕 8 条），
可随时用 CLI 或 `sqlite3` 复核。退出码非 0 表示有断言失败。

## 虚构样例故事线

文章：《青梧校刊》秋日运动会特辑（`art-autumn`），7 个稳定段落 `p1..p7`。

**v1（`art-autumn-v1`，初校原稿）** 是两份审校共同面对的同一版；
审校甲 `reviewer-a`（林岚）与审校乙 `reviewer-b`（周舟）各自独立交回。

| 段落 | 审校甲（A） | 审校乙（B） | 比对结果 |
|---|---|---|---|
| p1 | “掠过”→“吹过” | “掠过”→“吹过”（完全相同） | 两份一致，**直接可应用** |
| p2 | **删除整段** | 改一个词：“准时”→“如期” | 重叠冲突 → 片段 `frag-...-p2-...`，交陈主编裁决 |
| p3 | “像一阵风”→“如离弦之箭” | 同短语→“似一道闪电” | 矛盾修改 → 片段 `frag-...-p3-...`（并发领取竞态） |
| p4 | “递水”后插入“和毛巾” | “嗓子都喊哑了”→“嗓子都喊得沙哑” | 区间不重叠，两条**都直接可应用** |
| p5 | “夕阳”→“残阳” | “夕阳”→“落日” | 矛盾修改 → 片段 `frag-...-p5-...`（**4 进程裁决竞态**） |
| p6 | “秋风里”→“秋风中” | — | 单份意见 |
| p7 | — | 批注：补期号与责编 | 批注，不改正文 |

**v2（`art-autumn-v2`，编辑修订版）** 是合并前正文的新版本：

- p1 / p2 / p4 文字与位置不变；
- p3 被编辑改写（“像一阵风”变成“像风一样冲了出去”）→ 原锚点失效，**文本冲突**；
- p5 被编辑直接改成“落日……”（恰好接近乙的方案）→ 原锚点“夕阳”失效，**文本冲突**；
- 结尾 p6/p7 互换位置：p6 由第 6 段（ord=5）变第 7 段（ord=6）→ p6 的改词**位置变化**。

### 核对脚本里的裁决安排

- **p2**：陈主编（`arbiter-chen`）领取并提交 `dec-p2-chen-001`，选择 `b`
  （保留段落，采纳乙的“准时→如期”）→ 该决定在 v2 原位置仍可复用，进入合并稿；
- **p3**：4 个进程并发领取（恰好 1 个成功）后，陈主编提交
  `dec-p3-chen-001`，`custom` 文案“快得像离弦之箭”→ 裁决有效，但因 v2 文本已改，
  合并计划把它**单列**；
- **p5**：4 个进程用 4 个不同提交编号并发裁决（a / b / custom“余晖” / a），
  数据库只接收 1 个结果；脚本随后验证同编号重放幂等、新编号晚到被拒。
  无论哪个进程获胜，p5 的决定都因 v2 已改字而进入**单列**桶（竞态验证的是
  “只接收一个结果”的机制，不是替编辑合并）。

## 最终合并结论（以 `scripts/verify_sample.py` 实际运行输出为准）

`python3 scripts/verify_sample.py` 通过后，`plan` 与 `apply-plan` 的结论是：

**可以一起应用（4 处，已写入新生成的 `art-autumn-v3`）：**

1. 段落 p1 —— 来源类别 **两份意见一致**（甲、乙独立给出相同修改）：
   “九月的风**掠过**操场” → “九月的风**吹过**操场”。
2. 段落 p4 —— 来源类别 **单份审校（甲）**：“给运动员递水” → “递水**和毛巾**”。
3. 段落 p4 —— 来源类别 **单份审校（乙）**：“嗓子都喊哑了” → “嗓子都喊得沙哑”。
   （与第 2 条区间不重叠，按偏移倒序应用，可同批生效。）
4. 段落 p2 —— 来源类别 **第三次裁决（陈主编采纳乙）**：
   “周五下午**准时**开始” → “周五下午**如期**开始”；甲的“删整段”被裁决不采纳。

**单列给编辑人工处理（3 处，不进 v3）：**

- p3：第三次裁决（陈主编自定义“快得像离弦之箭”）——v2 已改写该句，锚点冲突；
- p5：第三次裁决（并发竞态的获胜者，可能是甲/乙/自定义之一）——v2 已把“夕阳”改成“落日”，
  锚点冲突，需编辑确认是否与自己的改写重复；
- p6：来自单份审校（甲）的“秋风里→秋风中”——该段在 v2 中被调序到文末，位置变了。

**批注 1 条**：p7 乙的落款建议（不产生正文改动）。

v3 以 v2 为底本应用上述 4 处，其余段落原样保留（包括 v2 的调序与改写），
`applied_items` 表对 8 个计划项逐条留痕（4 `applied` + 3 `skipped_*` + 1 `note_only`）。

## Python 接口

```python
from journal_review.storage import Store
from journal_review import api
from journal_review.seed import seed_canonical

seed_canonical("data/sample.db", force=True)
with Store("data/sample.db") as store:
    api.distribute(store, "art-autumn")                 # 比对分发（幂等）
    frags = store.list_fragments(article_id="art-autumn", status="pending")

    api.claim(store, frags[0]["fragment_id"], "arbiter-chen")
    api.submit_decision(
        store,
        fragment_id=frags[0]["fragment_id"],
        actor="arbiter-chen",
        submission_id="dec-20261205-0001",             # 提交编号：唯一、幂等
        choice="b",                                     # 或 "a" / "custom" + custom_text / "drop"
        rationale="保留段落，采纳一词之改",
    )

    plan = api.build_plan(store, "art-autumn")          # 对齐最新版本并分桶
    print(api.domain.render_plan_text(plan))
    result = api.apply_plan(store, "art-autumn")        # 生成 art-autumn-v3
```

`build_plan` 返回的每个条目都带：

- `decision_origin`：`"reviews"`（来自两份审校，另看 `provenance` 为
  `both` / `reviewer-a` / `reviewer-b`）或 `"arbiter"`（第三次裁决，
  `provenance` 为 `arbiter:<actor>`）；
- `placement.code`：`reusable` / `moved` / `text_conflict` / `missing` / `na`；
- `applicable`：仅 `reusable` 的正文修改项为 `True`。

## CLI 速查

```bash
DB=data/sample.db
python3 -m journal_review.cli seed-sample --db $DB --force
python3 -m journal_review.cli reviews --article art-autumn --db $DB
python3 -m journal_review.cli distribute art-autumn --db $DB --json
python3 -m journal_review.cli fragments --article art-autumn --db $DB
python3 -m journal_review.cli fragment <fragment_id> --db $DB
python3 -m journal_review.cli claim <fragment_id> --actor arbiter-chen --db $DB --json
python3 -m journal_review.cli decide <fragment_id> --actor arbiter-chen \
    --submission-id dec-001 --choice b --rationale "..." --db $DB --json
python3 -m journal_review.cli plan art-autumn --db $DB        # 人类可读报告
python3 -m journal_review.cli plan art-autumn --db $DB --json # 机器可读
python3 -m journal_review.cli apply-plan art-autumn --db $DB --json
python3 -m journal_review.cli version art-autumn-v3 --db $DB
python3 -m journal_review.cli applied --article art-autumn --db $DB
```

## 本机 HTTP 接口

```bash
python3 -m journal_review.server --db data/sample.db --port 8765
# 另开终端：
curl -s http://127.0.0.1:8765/api/articles | python3 -m json.tool
curl -s -H 'X-Demo-User: arbiter-chen' \
     http://127.0.0.1:8765/api/articles/art-autumn/plan | python3 -m json.tool
curl -s -X POST http://127.0.0.1:8765/api/fragments/<fid>/claim \
     -H 'Content-Type: application/json' -d '{"actor":"arbiter-chen"}'
curl -s -X POST http://127.0.0.1:8765/api/fragments/<fid>/decide \
     -H 'Content-Type: application/json' \
     -d '{"actor":"arbiter-chen","submission_id":"dec-http-1","choice":"b","rationale":"ok"}'
```

## 并发与重启是怎么保证可核对的

- **存储**：SQLite WAL 模式 + `busy_timeout`；每个进程/线程使用独立连接；
  写事务一律 `BEGIN IMMEDIATE`，把“读片段状态 → 判定 → 写决定/改状态”
  包在同一把写锁里。
- **领取**：`UPDATE ... WHERE status='pending'` 的条件更新语义在事务内复核，
  并发领取只有一个成功，其余得到 `already_claimed` / `already_decided`。
- **提交编号**：`decisions.submission_id` 有 UNIQUE 约束。同一编号重放走幂等返回；
  不同编号并发提交时，先提交者把片段置为 `decided`，后到者在事务内读到该状态，
  返回 `already_decided` 与已有决定，**不会插入第二条决定**。
- **重启**：所有状态在 SQLite 文件里。校验脚本的每个 CLI 调用都是全新解释器进程；
  Phase F 用新进程 `plan`、再用全新 `Store` 连接重建计划并比对计数；
  `applied_items` 与 `plan_runs` 留痕可查。
- **复跑**：`python3 scripts/verify_sample.py` 会删库重建，结论可重复；
  竞态获胜的具体裁决人可能不同（设计如此），但“恰好一个结果、计数与分桶不变”
  是被断言固定的。

## 测试

```bash
python3 -m unittest discover -s tests -v
```

覆盖：删整段 vs 改词归组、相同建议不算冲突、同区间不同改法冲突、偏移倒序补丁、
草稿不可见与版本锚定、线程级 4 方裁决竞态与幂等、3 方领取竞态、
计划分桶与来源标注、`apply-plan` 合并正文、重开数据库状态存活。

## 边界与取舍

- 段落以稳定 `pid` 标识跨版本同一逻辑段落；位置用版本内 `ord` 严格比较，
  调序即列入 `moved`，不做“智能跟随”，符合“别替编辑硬合”的要求。
- 锚点校验要求记录偏移处仍是原始片段；任何对不上都归 `text_conflict`，
  不做模糊匹配自动落位。
- 这是教学/演示用本机接口：没有鉴权、没有多用户服务化部署；
  HTTP 服务仅绑定回环地址。
