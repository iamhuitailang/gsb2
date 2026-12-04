#!/usr/bin/env bash
# 手工 curl 走查脚本：对一个已运行的 receiptver 服务执行需求 1-5 的关键流程。
#
# 用法：
#   终端 A: go run ./cmd/server -seed        # 或 make seed-demo
#   终端 B: bash scripts/demo.sh             # 默认 BASE=http://127.0.0.1:8080
#   也可:   BASE=http://127.0.0.1:9090 bash scripts/demo.sh
#
# 本脚本只打印请求/响应供人工核对；带断言的自动化验收见 `go run ./cmd/demo`
# 与 `go test ./...`（internal/scenario 与 internal/api 覆盖同样流程）。
set -euo pipefail

BASE="${BASE:-http://127.0.0.1:8080}"
CURL=(curl -sS --max-time 10)
CT=(-H 'Content-Type: application/json')

step() { printf '\n========== %s ==========\n' "$1"; }

# 从 JSON 响应中提取第一个 RCP-xxxx 凭条号（不依赖 jq）。
first_receipt() {
  grep -oE '"id": *"RCP-[0-9]+"' | head -1 | grep -oE 'RCP-[0-9]+'
}

step "0. 健康检查"
"${CURL[@]}" "$BASE/healthz"; echo

step "1. 种子样例：BOX-DEMO（-seed 已写入 V1/R1/一件归还/V2）"
"${CURL[@]}" "$BASE/api/v1/boxes/BOX-DEMO"; echo
"${CURL[@]}" "$BASE/api/v1/boxes/BOX-DEMO/versions"; echo
"${CURL[@]}" "$BASE/api/v1/receipts?box_id=BOX-DEMO"; echo

step "2. 按时刻回看：V2 生效前看得见 LIST-V1 + R1；生效后看得见 LIST-V2"
"${CURL[@]}" "$BASE/api/v1/boxes/BOX-DEMO/visible?at=2026-03-01T11:00:00%2B08:00"; echo
"${CURL[@]}" "$BASE/api/v1/boxes/BOX-DEMO/visible?at=2026-03-02T10:00:00%2B08:00"; echo

step "3. 旧单 R1 重复确认已归还的 GL-CALIPER-OLD（同 key 重放 => 原回应，件数不增）"
R1=$("${CURL[@]}" "$BASE/api/v1/receipts?box_id=BOX-DEMO" | first_receipt)
echo "R1 = $R1"
PAYLOAD='{"checker_id":"核对员-林","items":[{"key":"GL-CALIPER-OLD"}]}'
echo "-- 首次（key=manual-repeat-1）"
"${CURL[@]}" "${CT[@]}" -H 'Idempotency-Key: manual-repeat-1' \
  "$BASE/api/v1/receipts/$R1/returns" -d "$PAYLOAD"; echo
echo "-- 重发同一请求（同 key 同体）"
"${CURL[@]}" "${CT[@]}" -H 'Idempotency-Key: manual-repeat-1' \
  "$BASE/api/v1/receipts/$R1/returns" -d "$PAYLOAD"; echo
echo "-- 换新 key 重复确认（duplicated，completed 不增加）"
"${CURL[@]}" "${CT[@]}" -H 'Idempotency-Key: manual-repeat-2' \
  "$BASE/api/v1/receipts/$R1/returns" -d "$PAYLOAD"; echo

step "4. 用新清单编号 GL-CALIPER-NEW 在旧单归还 => 404 ITEM_NOT_IN_RECEIPT"
"${CURL[@]}" "${CT[@]}" "$BASE/api/v1/receipts/$R1/returns" \
  -d '{"checker_id":"核对员-林","items":[{"key":"GL-CALIPER-NEW"}]}'; echo

step "5. 旧单剩余两件归还 => R1 完成"
"${CURL[@]}" "${CT[@]}" "$BASE/api/v1/receipts/$R1/returns" \
  -d '{"checker_id":"核对员-林","items":[{"key":"GL-MIC-OLD"},{"key":"GL-RULER-01"}]}'; echo
"${CURL[@]}" "$BASE/api/v1/receipts/$R1"; echo

step "6. 更正版凭条 + 歧义处置（新建 BOX-CURL 演示需求3）"
"${CURL[@]}" "${CT[@]}" "$BASE/api/v1/boxes" -d '{"box_id":"BOX-CURL","name":"curl 更正演示箱"}'; echo
"${CURL[@]}" "${CT[@]}" "$BASE/api/v1/boxes/BOX-CURL/manifests" \
  -d '{"revision":"C1","effective_at":"2026-02-10T09:00:00+08:00","items":[{"key":"T-A","name":"砝码A"},{"key":"T-B","name":"砝码B"},{"key":"T-C","name":"砝码C"}]}'; echo
R1C=$("${CURL[@]}" "${CT[@]}" "$BASE/api/v1/receipts" \
  -d '{"box_id":"BOX-CURL","manifest_revision":"C1","course_id":"COURSE-C"}' | first_receipt)
echo "R1C = $R1C"
"${CURL[@]}" "${CT[@]}" "$BASE/api/v1/receipts/$R1C/returns" \
  -d '{"checker_id":"赵","items":[{"key":"T-A"}]}'; echo
"${CURL[@]}" "${CT[@]}" "$BASE/api/v1/boxes/BOX-CURL/manifests" \
  -d '{"revision":"C2","effective_at":"2026-02-11T09:00:00+08:00","items":[{"key":"T-A","name":"砝码A"},{"key":"T-B","name":"砝码B"},{"key":"T-D","name":"砝码D"}]}'; echo
"${CURL[@]}" "${CT[@]}" "$BASE/api/v1/receipts" \
  -d "{\"box_id\":\"BOX-CURL\",\"correction_of\":\"$R1C\",\"manifest_revision\":\"C2\"}"; echo
echo "-- 箱级归还 T-B（新旧两单都待还）=> 409 候选坐标"
"${CURL[@]}" "${CT[@]}" "$BASE/api/v1/boxes/BOX-CURL/returns" \
  -d '{"item_key":"T-B","checker_id":"赵"}'; echo
echo "-- 待处置投影（每一份凭条的每一件）"
"${CURL[@]}" "$BASE/api/v1/boxes/BOX-CURL/outstanding"; echo

step "7. 变更链校验"
"${CURL[@]}" "$BASE/api/v1/chain/verify"; echo
"${CURL[@]}" "$BASE/api/v1/boxes/BOX-DEMO/chain?limit=3"; echo

echo
echo "走查完成。自动化断言请运行: go run ./cmd/demo  或  go test -race ./..."
