#!/usr/bin/env bash
# 用 curl 走一遍完整接口流程（不依赖 jq；关键断言用 grep）。
# 会在 tmp/curl-demo.db 上启动服务，结束时自动关闭。
set -euo pipefail
cd "$(dirname "$0")/.."

DB=tmp/curl-demo.db
LOG=tmp/curl-server.log
PORT="${PORT:-8765}"
rm -f "$DB" "$DB"-wal "$DB"-shm "$LOG"
mkdir -p tmp

python3 -m film.cli --db "$DB" serve --host 127.0.0.1 --port "$PORT" >"$LOG" 2>&1 &
SRV=$!
trap 'kill "$SRV" 2>/dev/null || true' EXIT

# 等服务就绪
for i in $(seq 1 50); do
  if curl -sS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then break; fi
  sleep 0.2
done

B="http://127.0.0.1:$PORT"
say() { printf '\n===== %s =====\n' "$1"; }

say "1) 按卷+帧查旧批次 B1：R1 帧9 应=第3页"
curl -sS "$B/api/reels/R1/frames/9?batch=B1" | python3 -m json.tool | grep -E '"page"|"frame_label"|"legacy_code"|"frame_status"'

say "2) 按卷+帧查 R2 帧1：应=第3页（同一张纸的另一份）"
curl -sS "$B/api/reels/R2/frames/1?batch=B1" | python3 -m json.tool | grep -E '"page"|"frame_label"'

say "3) 按册+页查 B1 第3页：首选必须是 R1:F09"
curl -sS "$B/api/books/CE-46875/pages/3?batch=B1" | python3 -m json.tool | grep -E '"frame_label"|"is_preferred"|"copy_id"' | head -20

say "4) R1 帧5 是缺段保留帧位"
curl -sS "$B/api/reels/R1/frames/5?batch=B1" | python3 -m json.tool | grep -E '"frame_status"|"legacy_code"|"page"'

say "5) 预览更正 C1（不发布）"
PREVIEW=$(curl -sS -X POST "$B/api/corrections" -H 'Content-Type: application/json' \
  -d '{"submitter":"归档员·甲","title":"场景⑤：R1:F09判缺，首选R2:F01","base_batch_id":"B1","ops":[{"type":"mark_frame_missing","reel_id":"R1","frame":9,"reason":"复核判缺"},{"type":"set_preference","book_id":"CE-46875","page":3,"order":["CP-P3-R2F1","CP-P3-R1F9"]}]}')
echo "$PREVIEW" | python3 -m json.tool | grep -E 'correction_id|affected_page_keys|"lines"' | head -12
CID1=$(echo "$PREVIEW" | python3 -c 'import sys,json;print(json.load(sys.stdin)["correction"]["correction_id"])')

say "6) 确认 C1 → 发布 B2"
curl -sS -X POST "$B/api/corrections/$CID1/confirm" | python3 -m json.tool | grep -E '"batch_id"|"submitter"|"idempotent"'

say "7) 当前 head 第3页首选应为 R2:F01；B1 仍为 R1:F09"
curl -sS "$B/api/books/CE-46875/pages/3?batch=head" | python3 -m json.tool | grep -E '"frame_label"|"is_preferred"' | head -6
curl -sS "$B/api/books/CE-46875/pages/3?batch=B1" | python3 -m json.tool | grep -E '"frame_label"|"is_preferred"' | head -6

say "8) 乙提交基于 B1 的冲突更正 C2 并确认 → 期望 409 与已改页报告"
C2=$(curl -sS -X POST "$B/api/corrections" -H 'Content-Type: application/json' \
  -d '{"submitter":"归档员·乙","title":"冲突：维持R1首选、R2:F01存疑","base_batch_id":"B1","ops":[{"type":"mark_frame_missing","reel_id":"R2","frame":1,"reason":"乙认为卷首帧疑为串页重复"},{"type":"set_preference","book_id":"CE-46875","page":3,"order":["CP-P3-R1F9","CP-P3-R2F1"]}]}')
CID2=$(echo "$C2" | python3 -c 'import sys,json;print(json.load(sys.stdin)["correction"]["correction_id"])')
curl -sS -w '\nHTTP_STATUS=%{http_code}\n' -X POST "$B/api/corrections/$CID2/confirm" \
  | python3 -c 'import sys; s=sys.stdin.read(); print(s[:1600])'

say "9) 保留的冲突清单"
curl -sS "$B/api/conflicts" | python3 -m json.tool | grep -E '"conflict_id"|"status"|"submitter"'

say "全部 curl 走查完成。"
