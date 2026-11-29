# gsb2 — 校对样稿分配边界测试服务

本地服务, 专测样稿「分配 / 完成 / 交回」的边界: 并发领取、处理期限、过期重分、
迟到确认、幂等退回、重启恢复。纯 Python 标准库, 无第三方依赖。

## 运行

```bash
python3 server.py [db_path] [port]   # 默认 proofread.db :8377, 处理期限 300s(虚拟秒)
python3 demo.py                      # 演示并断言全部边界场景
```

内置 5 份不同长度/优先级的样稿和两名校对员 `alice` / `bob`。

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/claim` | `{"proofreader": "alice"}` 领取下一份(优先级降序、入队升序); 空队列返回 409 |
| POST | `/api/samples/{id}/complete` | `{"proofreader", "assignment_id"}` 标记完成 |
| POST | `/api/samples/{id}/return` | 同上, 交回; 同一 assignment 重试幂等 |
| GET | `/api/samples?status=waiting\|assigned\|confirmed` | 按状态查询 |
| GET | `/api/samples/{id}` | 单份样稿当前状态 + 全部分配历史 |
| GET/POST | `/api/clock` `/api/clock/advance` | 虚拟时钟查询 / 拨快 `{"seconds": N}` |

## 边界语义

- **并发领取**: 扫描过期 + 选取 + 分配在单个 `BEGIN IMMEDIATE` 事务内完成,
  同一份只会被一人领走, 失败方收到 409 可继续取下一份。
- **处理期限**: 每次分配带 `deadline`; 到期由 sweep 标记 `expired` 并自动回队,
  可被他人重新领取。
- **迟到确认**: 完成/交回必须携带 `assignment_id`; 重分后旧 assignment 已非
  active, 旧校对员的操作一律 409, 不影响现任持有者。
- **幂等退回**: 同一 assignment 重复交回返回 `idempotent: true`, 不重复入队;
  一旦重分他人, 旧的交回请求视为过期请求被拒绝。
- **重启恢复**: 状态与虚拟时钟持久化在 SQLite, 重启后有效分配仍可确认,
  已到期分配照常识别并回队。
