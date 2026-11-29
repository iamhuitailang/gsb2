# gsb2 — 维修班值守交接确认窗口(本机演示接口)

只在本机运行(`127.0.0.1`)的接口服务,用于验证值守交接的**跨班次**与**补记**语义:
确认窗口、窗口内补记、迟到补记待确认、确认固定、更正链、幂等与重启一致性。

## 语义约定

- 每个班次有确认窗口:`开窗 = 班次结束 - open_before`,`关窗 = 班次结束 + close_after`
  (默认前后各 30 分钟,`POST /config` 可调)。
- 窗口状态由**演示时钟**在请求时实时判定(不依赖定时器),因此重启前后判定结果一致:
  - `before_window`:不可补记、不可确认(补记返回 409);
  - `in_window`:补记直接写入当班记录(`effective`),可确认;
  - `after_window`:补记保留来源班次、进入 `pending_confirmation`,**不混入当班有效记录**。
- **确认**(`POST /shifts/{id}/confirm`)固定当班全部记录与窗口内补记;确认后不能再录入,
  只能对已固定记录发起**更正**。
- **更正**形成链:原记录 → 更正 → 对更正的再更正;查询返回整条链,链尾标记
  `is_current_effective` 为当前有效版本。
- **幂等**:补记/更正按客户端 `key` 去重,确认按班次去重;重复请求返回首次结果
  (`idempotent_replay: true`),不产生新记录。
- 迟到补记可经 `POST /supplements/{id}/accept` 接受生效,来源班次始终保留。

## 运行

```bash
cd repo
python3 -m uvicorn server.api:app --host 127.0.0.1 --port 8471
```

- 存储:JSON 文件,默认 `./data/store.json`,可用环境变量 `HANDOVER_STORE` 指定;
  每次变更写盘,杀掉进程重启后状态原样恢复。
- 演示时钟:`GET /clock` 查看;`POST /clock {"set": "2026-11-30T15:45:00+00:00"}`
  或 `{"advance_minutes": 20}` 推进。时钟随存储持久化。

## 主要接口

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/shifts` | 批量录入班次 `{shifts: [{id, name, start_at, end_at}]}` |
| GET | `/shifts/{id}` | 查确认窗口与当前可操作状态(`can_supplement` / `can_confirm` 等) |
| POST | `/shifts/{id}/records` | 录入待交接记录(确认后禁止) |
| POST | `/shifts/{id}/supplements` | 提交补记 `{key, content}`,按窗口规则分流 |
| POST | `/shifts/{id}/confirm` | 确认并固定当班记录(幂等) |
| POST | `/supplements/{id}/accept` | 接受待确认的迟到补记 |
| POST | `/records/{id}/corrections` | 对已固定记录发起更正(也可对 supplement / correction) |
| GET | `/shifts/{id}/records` | 当班记录 + 补记(有效/待确认分列)+ 更正链 |
| GET | `/records/{id}` | 单条记录与完整更正链,标记当前有效版本 |
| GET/POST | `/clock` | 演示时钟查询 / 设置 / 推进 |

## 本地复跑

```bash
# 1. 语义测试(窗口规则、跨班补记、确认与更正链、幂等、重启一致性)
python3 -m pytest tests/ -q

# 2. 换班边界固定请求演示:窗口前 / 窗口后 / 重启再查询
#    脚本自动起停服务(含中途重启),使用独立临时存储,可反复执行,结果一致
python3 scripts/demo_boundary.py
```

演示场景:班次 A 08:00–16:00、班次 B 16:00–24:00,窗口 ±30 分钟。
15:00 窗口前补记被拒 → 15:45 窗口内补记+确认+更正链 → 16:40 跨班后迟到补记进待确认
→ 重启服务后逐项核对窗口状态、记录分布、幂等重放与更正链均与重启前一致。
