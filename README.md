# gsb2 — 本地通知调度服务

站点通知模板会改文字, 但已经排队的通知必须按**排队当时预览的内容**发送。
本项目是一个纯本地、纯 Python 标准库实现的调度服务: 用文件记录模板、队列
和实际发出的送达内容, 不依赖任何外部消息服务或第三方包。

## 它保证了什么

1. **排队即快照**: 排通知时把当时的模板标题/正文拷贝进通知文件。到点执行、
   失败重试都只渲染这份快照; 之后模板怎么改, 已排队通知的内容都不变。
2. **必填占位值在排队时校验**: 缺 `{{占位符}}` 直接拒绝入队, 不会等到发送才失败。
3. **延后与执行撞车不重复生效**: 所有状态翻转在 `flock` 排他锁内做 CAS。
   到点 tick 和延后恰好并发时, 要么按原时间发、要么延后成功, 同一条通知
   绝不会在两个时间点各发一次。延后只允许改到更晚, 且仅限 `pending` 状态。
4. **崩溃恢复不重复生成送达记录**:
   - 通知状态机 `pending → sending → sent`;
   - 送达记录以**通知 ID 为文件名**, 临时文件 + `os.replace` 原子落盘;
   - 写记录**之前**崩溃: 重启时 `sending` 且无记录 → 退回 `pending` 补投(同一份快照);
   - 写记录**之后**崩溃: 重启时 `sending` 但记录已在 → 补标 `sent`, 不再投递。
5. **本地可控时钟**: `FakeClock` 手动推进时间, 测试直接驱动 `tick()`,
   核对实际渲染文本与投递次数, 无需 sleep、无需外部服务。

## 目录结构

```
notifier/
  clock.py    # Clock(系统时间) / FakeClock(测试可控时钟)
  store.py    # 文件存储: 原子写、flock、崩溃恢复、故障注入点
  service.py  # 业务服务: 模板、排队、延后、tick、查询
  server.py   # 标准库 http.server 包装的本地 HTTP 接口
tests/        # pytest 用例, FakeClock 驱动, 含跨进程锁验证
```

数据目录布局:

```
data_dir/
  lock                       # 全局 flock
  templates/<id>.json        # 模板当前版本(带 version)
  notifications/<id>.json    # 通知 + 排队时的模板快照 + 状态/历史
  deliveries/<notif_id>.json # 送达记录(实际发出的标题/正文), 一通知一文件
```

## 运行

需要 Python 3.10+(开发环境为 3.13), 无第三方运行依赖。

```bash
# 启动本地 HTTP 服务
python3 -m notifier.server --data-dir ./data --port 8080

# 跑测试
python3 -m pytest tests/ -v
```

## HTTP 接口

时间字段一律为 epoch 秒(浮点)。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/templates` | 保存模板(新建/更新, 版本自增) |
| GET  | `/templates/<id>` | 查询模板 |
| POST | `/notifications` | 按模板排一条通知, 校验必填占位值 |
| GET  | `/notifications` | 查询队列(含已发送) |
| GET  | `/notifications/<id>` | 查询单条通知 |
| POST | `/notifications/<id>/reschedule` | 延后(`body: {"scheduled_at": ...}`) |
| POST | `/tick` | 触发一轮到点执行, 返回本次送达记录 |
| GET  | `/deliveries` | 查询全部送达记录 |
| GET  | `/deliveries/<notif_id>` | 查询单条送达记录 |
| GET  | `/health` | 健康检查, 含本次启动恢复的通知 ID |

示例:

```bash
curl -X POST localhost:8080/templates -H 'Content-Type: application/json' -d '{
  "id": "welcome", "title": "你好 {{name}}",
  "body": "{{name}} 欢迎使用 {{site}}"
}'

curl -X POST localhost:8080/notifications -H 'Content-Type: application/json' -d '{
  "template_id": "welcome", "scheduled_at": 1764900000,
  "recipient": "user-1",
  "values": {"name": "张三", "site": "北机房"}
}'

curl -X POST localhost:8080/tick
curl localhost:8080/deliveries
```

也可以直接在代码里用(测试就是这么做的):

```python
from notifier.clock import FakeClock
from notifier.store import FileStore
from notifier.service import NotificationService

clock = FakeClock(1000.0)
service = NotificationService(FileStore("./data"), clock)
service.save_template("welcome", "你好 {{name}}", "{{name}} 你好")
service.enqueue("welcome", scheduled_at=2000.0, recipient="u1",
                values={"name": "张三"})
clock.set(2000.0)
service.tick()  # -> [{"title": "你好 张三", ...}]
```

## 测试如何模拟中断

`FileStore` 上有四个故障注入点(仅测试使用), 触发后通知停在 `sending`:

- `crash_before_delivery_write = True`: 下一次写送达记录**之前**抛 `SimulatedCrash`;
- `crash_after_delivery_write = True`: 记录**落盘之后**、状态翻回 `sent` 之前抛;
- `crash_before_for_notification` / `crash_after_for_notification`:
  按通知 ID 指定的固定故障点, 用于一批通知里让特定某条崩。

`tick()` 隔离单条故障: 失败的通知记入 `service.last_failed_ids`, 同批其他
通知继续。重建 `FileStore + NotificationService` 即模拟进程重启, 构造函数
自动执行 `recover()`。
