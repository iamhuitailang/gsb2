# 可控回执样例

这些 JSON 是虚拟显示端的“回执剧本”。`signage.demo` 会按固定操作 id 把它们
通过 `POST /api/displays/receipts` 送入控制服务；也可以用
`python -m signage.replay <文件>` 手动回放，或在仪表盘上用模拟按钮生成同类回执。

信封格式：

```json
{
  "sample_id": "唯一编号",
  "title": "中文标题",
  "description": "复现什么",
  "delay_ms": 1400,
  "receipt": { "receipt_id": "...", "screen_id": "S1", "op_id": "...",
               "version": "v2", "status": "ack", "reported_at": "{{NOW_ISO}}" }
}
```

- `delay_ms`：样例自带的建议延迟；demo 调度器按它起定时器。手动 `replay`
  命令默认立即发送（可用 shell `sleep` 或自行加延迟）。
- `{{NOW_ISO}}`：回放时替换为当前本地时间；`{{OP_ID}}`、`{{TARGET_VERSION}}`
  等可用 `--set KEY=VALUE` 替换。
- 裸回执（没有 `receipt` 外层）也能被 `replay` 识别。

## 与演示剧本的对应关系

| 顺序 | 样例 | 时序/作用 |
|---|---|---|
| 场景 2 | `delay_s1_v2.json` | S1 `op-demo-delay-s1` → v2，延迟 1.4s；随后同一文件重放一次验证 `duplicate` |
| 场景 3 | `mismatch_screen.json` | 回执屏幕 S1 与 `op-b1-s2`（属 S2）不匹配 → `screen_mismatch` |
| 场景 3 | `batch1_s3_v2.json` | 第一批 S3 `op-b1-s3` → v2，0.5s 快回执，释放 S3 锁 |
| 场景 3 | `batch1_s1_v3.json` | 第一批 S1 `op-b1-s1` → v3，2.2s 慢回执，期间同屏切换被拒 |
| 场景 3 | `batch2_s3_v3.json` | 第二批 S3 `op-b2-s3` → v3，0.7s |
| 场景 3 | （无回执） | S2 `op-b1-s2` 模拟掉线，由 `POST /api/operations/op-b1-s2/timeout` 收尾 |
| 场景 3 | `retry_s2_v2.json` | S2 重试 `op-b2-s2`（`retry_of=op-b1-s2`）→ v2，0.6s |
| 场景 3 | `stale_s2_old_failed.json` | 旧失败操作 `op-b1-s2` 的迟到 ACK → `stale_terminal` |
| 场景 3 | `stale_s1_old_v2.json` | 旧成功操作 `op-demo-delay-s1`（v2）在 S1=v3 后才到 → `stale_terminal`，证明不回滚 |
| 场景 4 | （发起 `op-restart-s3` 后 kill 服务并重启） | 状态恢复：该 op 仍 `pending`，历史结论保留 |
| 场景 4 | `post_restart_s3_v1.json` | 重启后补送 `op-restart-s3` → v1；重放验证幂等 |
| 附加 | `error_example.json` | 错误回执模板，配合任意 pending 操作与 `--set` 使用 |

## 手动复现一条延迟回执

```bash
# 终端 A：启动服务
./run_server.sh
# 终端 B：发起切换
curl -s -X POST localhost:8080/api/screens/S1/switch \
  -H 'Content-Type: application/json' \
  -d '{"target_version":"v2","op_id":"op-manual-001"}'
# 1.4 秒后回放样例（样例里的 op_id 与上面一致）
sleep 1.4
python3 -m signage.replay samples/receipts/delay_s1_v2.json
# 查询
curl -s localhost:8080/api/screens/S1 | python3 -m json.tool
```

## 手动复现重启补回应

```bash
./run_server.sh                       # 状态文件 data/signage-state.json
curl -s -X POST localhost:8080/api/screens/S3/switch \
  -H 'Content-Type: application/json' \
  -d '{"target_version":"v1","op_id":"op-restart-s3"}'
# Ctrl-C 停止服务（状态已在每次变更时落盘）
./run_server.sh                       # 重新启动；GET /api/state 可见 op 仍 pending
python3 -m signage.replay samples/receipts/post_restart_s3_v1.json
curl -s localhost:8080/api/screens/S3
```

注意：`post_restart_s3_v1.json` 中的固定 op id 与 `signage/demo.py` 的剧本一致；
在 `data/` 默认状态上手动使用时，请先确保该 op 存在（或用 `--set`/自行改文件）。
