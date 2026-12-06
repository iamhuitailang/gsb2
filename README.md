# 文档修订历史服务（本地接口）

纯 Python 标准库实现（`http.server` + `sqlite3`），不装任何第三方依赖。
模拟产品文档「修订历史」页的读写过程：编辑器断线重连时从上次看过的位置续取变动，
旧记录被保留期压缩后，能用一份完整快照替换过期位置继续读。

## 启动

```bash
python3 -m app.main                 # 默认 127.0.0.1:8080，数据库 data/revision.db
python3 -m app.main --port 9000 --db /tmp/rev.db
# 也可用环境变量 REVISION_HOST / REVISION_PORT / REVISION_DB / REVISION_SEED(=0 跳过内置数据)
```

首次启动会内置一组短文本修订（文档 `product-doc`，6 条顺序修订）；重启时沿用已有数据。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET  | `/health` | 健康检查 |
| GET  | `/documents` | 文档列表（含当前全文） |
| POST | `/documents` | 创建文档 `{doc_id, content?, retain?}` |
| GET  | `/documents/{id}` | 当前完整版本 |
| POST | `/documents/{id}/revisions` | 提交修订（见下） |
| GET  | `/documents/{id}/revisions?after=&limit=` | 按位置续读，按提交次序分页 |
| POST | `/documents/{id}/retention` | 调整历史保留条数 `{retain}` |

### 提交修订

```json
POST /documents/product-doc/revisions
{
  "base_seq": 6,
  "author": "alice",
  "edits": [{"position": 0, "delete": 1, "replace": "#"}]
}
```

- 修订有全局递增的顺序位置 `seq`，响应里同时记录它基于的 `base_seq` 和修订后全文 `content`。
- 编辑按基准文本坐标给出，`delete=0` 表示纯插入；同一次提交的多个编辑按位置从后往前应用。
- 基于旧版本提交时，服务端把基准版本之后已提交的修订做 rebase（坐标平移）：
  - 不重叠：自动平移后接受；
  - 区间重叠、或同一位置都是纯插入：返回 `409 edit_conflict`，带当前版全文和需要合并的那条修订；
  - 基准版本已被保留期压缩：返回 `409 base_version_missing`，带当前完整版本供合并。

### 续读分页

- `after` 是「已看到的最后一个 seq」，查询排他地返回 `seq > after` 的修订，按 `seq` 升序。
- 同一位置重试是幂等的：看到的变动完全相同，不漏边界记录。
- 响应里的 `next_after` 作为下一页的 `after`；`has_more` 表示是否还有下一页。
- 当 `after` 落在被压缩窗口之内（错过过修订），返回快照重置：

```json
{
  "reset": true,
  "reason": "read_position_expired",
  "new_after": 7,
  "snapshot": "……截至 seq=7 的完整全文……",
  "revisions": []
}
```

客户端用 `snapshot` 替换本地文档、把位置改成 `new_after` 再续读；之后只会收到
`seq > new_after` 的修订，快照里已包含的更新不会重复。若 `after` 恰好是最早保留
位置的前一个（一条都没漏），则正常续读、不触发重置。

### 保留期

`retain` 表示每个文档保留最新多少条真实修订（`seq=0` 建文档基线永久保留）。
缩短后超出窗口的旧修订被压缩删除，最早保留的修订自带完整全文，即过期位置的快照来源。

## 测试

```bash
python3 -m unittest discover -s tests -v
```

25 个用例覆盖：

1. 顺序提交、顺序位置与基准版本记录、内置短文本修订；
2. 续读分页、同位置重试幂等、边界记录不丢、分页途中有新写入、8 线程并发修订；
3. 同处冲突与引用版本缺失，错误体明确给出当前版和待合并内容；
4. 缩短保留期、过期位置返回快照与新位置、续读不重复、滚动压缩；
5. 服务重启持久化（文档、修订、保留期、续读位置），以及读完全量后与当前文档逐字一致。

测试以子进程启动真实 HTTP 服务、用临时 db 文件隔离，不依赖 8080 端口。
