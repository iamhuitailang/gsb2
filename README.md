# waterroll — 滚圈水表本地接口

演示水表台面刻度是 `0..999`，走到 999 再往上从 0 重新开始。本服务用 Go 写成本地 HTTP 接口，
把"真走了一整圈"和"中间换了表"两种情况算清楚。**所有量都按整数计算，没有浮点参与业务结果。**

## 它解决什么

1. 收录日期、表号、台面刻度、读数编号，并支持明确的换表事件（旧表终值 + 新表起值）。
2. 给定时间范围查询消耗增量；两次读数间隔太长、预算内可能多跑整圈时，输出**不确定段和整数上下界**，绝不擅自只算一圈。
3. 漏传读数可补录；相同编号同内容判为重复，不同内容走**更正**并留存被替掉的旧值。
4. 换表与普通读数同一时刻发生时，读数必须声明属于旧表还是新表，时间线带归属标记；一笔更正失败不影响其他表。
5. 数据落 JSON 文件、原子写入，重启服务后结果原样复现。

## 目录结构

```
cmd/waterroll/            服务入口（HTTP server，优雅关闭）
internal/meter/           领域层：模型、时间线、滚圈与换表计算（纯整数）
internal/store/           用例与存储层：校验、重复/更正、换表、JSON 原子持久化
internal/httpapi/         HTTP 路由与错误码映射
examples/single_turn/     可运行样例一：990->8 确定过一圈，涨 18
examples/replacement/     可运行样例二：同样 990->8 但中间换表，涨 10
examples/internal/runner/ 样例辅助：编译并拉起服务子进程、HTTP 断言、重启
```

## 运行

需要 Go 1.27+（仅用标准库，无第三方依赖）。

```bash
go build ./...
go run ./cmd/waterroll -addr 127.0.0.1:8080 -data data.json
```

`-data` 默认就是 `data.json`（已在 .gitignore）。时间字段支持 RFC3339 或 `YYYY-MM-DD`（按 UTC 零点）。

跑全部测试与两份可运行样例（样例会真实编译并启动服务子进程、再重启验证复现）：

```bash
go test -v ./examples/single_turn/
go test -v ./examples/replacement/
go test ./...
```

## 核心模型

- **逻辑表号（meter_no）** 是台账身份；它的生命周期由一串**物理表具（serial 序列号）**拼接而成。
- 首次安装建表；每次换表登记一个事件，旧序列号在换表时刻失效、新序列号生效。
- 读数带 `reading_id`（调用方提供）与 `serial`。换表恰好发生在读数时刻时，新旧两个序列号同时有效，
  因此该时刻的读数**必须显式给 serial**，否则返回 400，强迫调用方说明归属。
- 换表事件在时间线上拆成两个锚点：旧表终值（`replacement_final`）与新表起值（`replacement_start`），
  消耗段因此在换表处自然断开，不会把换表误判成滚圈。纯安装事件只做台账，不参与消耗计算。

### 滚圈怎么算

同一只物理表相邻两个锚点 `a -> b` 的最小整数增量：

```
consumption = (b.dial - a.dial) mod 1000      // 990 -> 8 得 18
```

再用该表登记的**每日最大用量** `max_daily_usage` 按经过秒数折算整数预算：

```
budget = max_daily_usage * elapsed_seconds / 86400
```

- 若 `budget - consumption < 1000`：预算内容不下第二圈，圈数**确定**，消耗就是 `consumption`。
- 若 `budget - consumption >= 1000`：间隔内可能多跑整圈，段标记为**不确定**：
  - `min_consumption` = 至少走了这么多（即 `consumption`）
  - `max_extra_turns` = 预算内还可能多跑的整圈数
  - 段上界 = `min_consumption + max_extra_turns * 1000`
  - 查询汇总给出 `total_min` / `total_max`，并附中文说明，不替用户拍板圈数。

## HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/healthz` | 健康检查 |
| POST | `/v1/meters` | 登记逻辑表号与首具物理表 |
| GET | `/v1/meters` | 列出全部表号 |
| GET | `/v1/meters/{meterNo}` | 查看单表完整数据 |
| POST | `/v1/readings` | 录入/补录一条读数（自动处理重复与更正） |
| POST | `/v1/readings/batch` | 批量录入，逐项独立成败 |
| POST | `/v1/replacements` | 登记换表事件（旧终值 + 新起值） |
| GET | `/v1/meters/{meterNo}/consumption?from=&to=` | 区间消耗与不确定段 |
| GET | `/v1/meters/{meterNo}/timeline` | 拉平后的时间线（含同刻归属标记） |
| GET | `/v1/meters/{meterNo}/corrections` | 更正历史 |

### 录入读数的三种结局（`outcome`）

- `inserted`：新编号，正常入库；时间早于当前即标记 `backfilled=true`（补录）。
- `duplicate`：相同编号且内容（序列号、刻度、时刻）完全一致，幂等忽略。
- `corrected`：相同编号但内容不同，直接更正——原读数标记 `replaced_by` 并退出时间线，
  新读数入库，被替掉的旧值写进 `corrections` 永久留存。已被更正的编号不能再次复用。

错误码：校验失败 `400`、冲突 `409`、表号不存在 `404`、其它 `500`。批量接口始终返回 `200`，
单项失败放进 `errors[]`，不影响同批其他项或其他表。

## 两个样例的关键结论

**样例一（单表确定过一圈）** —— `examples/single_turn`

```
990 (01-02) -> 8 (01-03)，日最大用量 100，间隔 1 天预算 100，容不下第二圈
=> min = max = 18，all_certain = true
```
同一样例还演示：重复读数幂等、`r-8` 由 8 更正为 9 后结果变为 19、一条 60 天后的读数触发
不确定段（`total_min=0, total_max=6000`）、以及重启进程后全部结论复现。

**样例二（同样两个数，中间换表）** —— `examples/replacement`

```
旧表 990 (01-02) -> 旧表终值 995 (01-05 换表) = 5
新表起值 3 (01-05 换表) -> 新表 8 (01-08)     = 5
=> total = 10，两段都确定，而不是滚圈意义上的 18
```
同一样例还演示：换表同刻不指定 serial 被拒、显式指定后时间线带 `old_meter`/`new_meter` 标记、
批量里一笔越界更正失败而另一张表照常成功、以及重启后换表事件与归属标记原样复现。

## 持久化与并发

- 每次变更后整库序列化为 JSON，先写同目录临时文件再 `rename` 原子替换，重启不会读到半截数据。
- 存储层用读写锁保护；已通过 `go test -race`。
- 写盘失败会回滚当次内存变更（包括更正的切片级回滚），原读数保持可用。
