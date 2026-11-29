# 小样复称补录记录服务

实验室小样复称后的补录登记服务。补录**不覆盖**原称重, 而是新增一条候选记录;
只有经确认的记录才成为"当前有效值", 下游查询据此判断哪条才是当前有效记录。

纯 Python 标准库实现(SQLite + `http.server`), 无第三方依赖。

## 快速开始

```bash
python3 -m app.server --port 8765 --db app/data.sqlite3
# 打开 http://127.0.0.1:8765
```

首次启动会自动写入固定样例三个小样(`SAMPLE-A/B/C`), 各自一条原始称重。
页面右上角"重置为固定样例"可随时恢复。

跑测试:

```bash
python3 -m unittest discover -s tests -v
```

跑固定样例演示(两份补录竞争、撤回旧候选、重复确认、重启恢复, 末尾打印核对清单):

```bash
python3 scripts/demo.py
```

## 需求如何落地

### 1. 原称重 / 补录 / 确认分别留档, 查询给出有效值、测量时间、更改原因

- `records` 表一类记录一行: `kind=original` 为原称重, `kind=supplement` 为补录候选。
- 补录候选的 `reason`(更改原因)必填, `measured_at` 是补录自带的测量时间。
- 公开查询 `GET /api/samples/{code}/public` 返回:
  - `effective`: 当前有效记录(值、测量时间、原因、确认时间、相对原始称重的差值);
  - `history`: 已确认过的记录链, 每条标明 `current` 与 `superseded_by`。
- 状态机: `pending → confirmed → superseded`, 另有 `withdrawn/rejected/sealed` 终态。

### 2. 补录必须引用被修订记录; 同源竞争可同时留档, 但同一刻只有一条确认链有效

- 提交补录必须带 `revises_record_id`; 服务端校验该记录属于同一小样且当前有效。
- 两条补录都指向同一记录时可以都登记为 `pending`(并行待确认)。
- 确认时在写事务内比较"当前有效记录是否仍是我引用的那条":
  - 是 → 我成为有效记录, 旧记录转 `superseded`;
  - 否 → 我被驳回(`rejected`)并写明原因, 另一条保持有效。
- 因为比较与写入在同一个 `BEGIN IMMEDIATE` 事务内, 两个人同时确认也只会有一个成功。

### 3. 撤回只影响自身; 公开查询看不到未确认/已撤回的值, 但可查已确认历史

- 撤回只对 `pending` 记录生效, 条件更新 `WHERE status='pending'`, 不触及任何其它记录。
- 公开查询只纳入 `confirmed` / `superseded`; 待确认、已撤回、被驳回、已封存的记录
  只在内部视图 `GET /api/samples/{code}/full` 出现(用于复核, 不对外)。
- 已确认但后来被取代的记录仍在公开 `history` 中, 可追溯来源。

### 4. 同一请求编号重复确认不增加记录; 重启恢复

- 确认接口接受 `request_id`。首次成功会记入 `requests` 表并返回结果;
  相同 `request_id` 再次调用直接回放首次结果(`duplicate=true`), 不产生任何新记录。
- 对已经处于 `confirmed` 的记录再次确认也是幂等的。
- 所有状态都在 SQLite 里(默认 WAL 模式), 进程重启后并行待确认项、已生效历史、
  请求编号回放均原样恢复。

### 5. 本地固定样例

`scripts/demo.py` 用真实 HTTP 服务在临时数据库上顺序复现:

1. 两个补录从同一原始记录发起, 都留档为待确认;
2. 公开查询看不到待确认值;
3. 撤回其中一条候选, 另一条不受影响;
4. 两个人同时确认两条同源候选, 一胜一败;
5. 同请求编号重复确认, 记录数不变;
6. 最终公开查询核对有效值/测量时间/原因/历史;
7. 关闭并重启服务, 状态恢复。

末尾"核对清单"逐项打印通过/失败, 退出码非 0 即表示有不符。

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/samples` | 小样列表(含有效值与各类计数) |
| GET | `/api/samples/{code}/public` | 公开视图: 有效值 + 已确认历史 |
| GET | `/api/samples/{code}/full` | 内部视图: 全部记录及状态 |
| GET | `/api/records/{id}` | 单条记录及其确认链 |
| POST | `/api/samples/{code}/originals` | 录入原始称重(每小样一次) |
| POST | `/api/samples/{code}/supplements` | 登记补录候选, 必填 `revises_record_id`、`reason` |
| POST | `/api/records/{id}/confirm` | 确认候选, 可带 `request_id` 做幂等 |
| POST | `/api/records/{id}/withdraw` | 撤回一条 `pending` 记录 |
| POST | `/api/samples/{code}/seal` | 封存小样, 待确认项一并冻结 |
| POST | `/api/admin/reset` | 恢复固定样例 |

示例(补录 + 确认):

```bash
curl -s -X POST localhost:8765/api/samples/SAMPLE-A/supplements \
  -H 'Content-Type: application/json' \
  -d '{"revises_record_id":1,"value_g":49.97,
       "measured_at":"2026-11-30T09:10:00Z",
       "reason":"天平复位后复称","operator":"李雷"}'

curl -s -X POST localhost:8765/api/records/2/confirm \
  -H 'Content-Type: application/json' \
  -d '{"operator":"班长","request_id":"REQ-1"}'
```

## 目录

```
app/
  store.py        领域模型、状态机、SQLite 持久化
  server.py       HTTP 路由与静态文件
  static/         本地台账页面(原生 JS)
scripts/demo.py   固定样例演示与核对清单
tests/            并发、公开查询、重启恢复等测试
```
