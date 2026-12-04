# gsb2 — 区间观测汇总查询服务

实验记录里有些点位没测、有些只知道小于刻度下限。本服务把每条观测建模为**区间**（而不是 0 或点估计），按点位集合汇总出总量可能落在的范围。

## 运行

```sh
go run . -addr :8080
go test ./...   # 小样测试套件（含 -race 可跑的并发用例）
```

## 数据模型

- 观测 `kind`：`exact`（确值）、`upper`（上界，如小于刻度下限）、`lower`（下界）、`unknown`（未知/未测）。
- `open` 区分端点开闭：`<2` 是开上界（达不到 2），`≤2` 是闭上界。
- 每条观测带 `unit`，上传时换算到实验的规范单位；单位未知或量纲不同直接报错，不会混加。
- 实验可设 `default_lower`（如 0）：某点下侧无界时按约定补上，闭端点。
- 观测只增不改。撤回、挂起激活、另记序列都是带序号的事件，因此任何历史时点都可重算。

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/experiments` | 建实验 `{id, unit, default_lower?}` |
| POST | `/experiments/{id}/observations` | 批量上传 `{entries:[...]}`，`entry_id` 为幂等键，重复上传返回 `duplicate` 不重复计数 |
| GET | `/experiments/{id}/total?points=a,b&exclude_unknown=true&series=main&as_of=N&unit=ug/L` | 总量区间，含组成每个边界的原项 |
| POST | `/experiments/{id}/reports` | 签发报告，记录签发时点序号 |
| GET | `/reports/{id}` | 返回签发快照 + 按签发时记录重算的结果 + `matches` |
| GET | `/experiments/{id}/conflicts` | 冲突单列表（两条来源都在） |
| POST | `/conflicts/{id}/resolve` | `{"action":"retract","observation_id":...}` 或 `{"action":"separate","series":"retest"}` |

## 语义约定

- **汇总**：总量区间 = 各点位区间逐边相加。和的某侧边界可达成，当且仅当每一项该侧都可达成。信息不足的一侧返回 `"bounded": false`，**不给点估计**。
- **收窄**：新观测与既有可知范围求交，只收窄。互不相交时新观测挂起（`held`），生成冲突单列出双方来源，汇总仍按旧记录算并提示 `pending_conflicts`，只能人工撤掉一条或把新观测另记到独立序列。
- **未知点**：未测或显式 `unknown` 的点参与汇总时下侧按约定下限、上侧无界；`exclude_unknown=true` 时排除，`excluded_unknown_points` 里可见范围因谁而变。

## 示例（小于 2 与实测 3，约定下限 0）

```sh
curl -X POST localhost:8080/experiments -d '{"id":"EXP-1","unit":"mg/L","default_lower":0}'
curl -X POST localhost:8080/experiments/EXP-1/observations -d '{"entries":[
  {"entry_id":"e1","point":"Pb","kind":"upper","value":2,"open":true,"unit":"mg/L"},
  {"entry_id":"e2","point":"Cd","kind":"exact","value":3,"unit":"mg/L"},
  {"entry_id":"e3","point":"Hg","kind":"unknown"}]}'

# 含未知点：下界 3（闭），上侧无界
curl 'localhost:8080/experiments/EXP-1/total?points=Pb,Cd,Hg'

# 排除未知点：总量落在 [3, 5)，达不到 5
curl 'localhost:8080/experiments/EXP-1/total?points=Pb,Cd,Hg&exclude_unknown=true'
```

返回的 `lower`/`upper` 各有 `composed_of`，列出组成该边界的每个点位的原观测 ID、端点值与开闭。

## 布局

- `interval.go` — 区间类型与交/加运算（开闭、无界）
- `units.go` — 单位注册表与量纲校验
- `store.go` — 只增存储、冲突、报告、汇总
- `server.go` / `main.go` — HTTP 层
- `interval_test.go` / `store_test.go` / `api_test.go` — 小样：重复上传、并发补录、跨版本读取、冲突处理、单位换算
