package api_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"receiptver/internal/api"
	"receiptver/internal/service"
)

func newTestServer(t *testing.T) string {
	t.Helper()
	srv := httptest.NewServer(api.NewHandler(service.New()))
	t.Cleanup(srv.Close)
	return srv.URL
}

func callJSON(t *testing.T, method, url string, body any, headers map[string]string) (int, []byte) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("do request: %v", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, raw
}

func callRaw(t *testing.T, method, url string, raw []byte, headers map[string]string) (int, []byte) {
	t.Helper()
	req, err := http.NewRequest(method, url, bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("new raw request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("do raw request: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, body
}

func decode(t *testing.T, raw []byte) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatalf("decode %s: %v", raw, err)
	}
	return m
}

func errorCode(t *testing.T, raw []byte) string {
	t.Helper()
	e, ok := decode(t, raw)["error"].(map[string]any)
	if !ok {
		t.Fatalf("响应缺少 error 对象: %s", raw)
	}
	code, _ := e["code"].(string)
	return code
}

// seedOneReceipt 建箱、发 V1（两件）、签发凭条并全部归还，返回 (base, receiptID, rev)。
func seedCompletedReceipt(t *testing.T, base, boxID string) (string, int) {
	t.Helper()
	if st, body := callJSON(t, "POST", base+"/api/v1/boxes", map[string]any{"box_id": boxID, "name": "测试箱"}, nil); st != 201 {
		t.Fatalf("create box: %d %s", st, body)
	}
	if st, body := callJSON(t, "POST", base+"/api/v1/boxes/"+boxID+"/manifests", map[string]any{
		"revision": "V1",
		"items":    []map[string]any{{"key": "A", "name": "甲"}, {"key": "B", "name": "乙"}},
	}, nil); st != 201 {
		t.Fatalf("publish manifest: %d %s", st, body)
	}
	st, body := callJSON(t, "POST", base+"/api/v1/receipts", map[string]any{
		"box_id": boxID, "manifest_revision": "V1",
	}, nil)
	if st != 201 {
		t.Fatalf("issue receipt: %d %s", st, body)
	}
	rid, _ := decode(t, body)["id"].(string)
	if st, body := callJSON(t, "POST", base+"/api/v1/receipts/"+rid+"/returns", map[string]any{
		"checker_id": "c0", "items": []map[string]any{{"key": "A"}, {"key": "B"}},
	}, nil); st != 200 {
		t.Fatalf("return items: %d %s", st, body)
	}
	st, body = callJSON(t, "GET", base+"/api/v1/receipts/"+rid, nil, nil)
	if st != 200 {
		t.Fatalf("get receipt: %d %s", st, body)
	}
	rev := int(decode(t, body)["rev"].(float64))
	return rid, rev
}

func TestHealthz(t *testing.T) {
	base := newTestServer(t)
	st, body := callJSON(t, "GET", base+"/healthz", nil, nil)
	if st != 200 {
		t.Fatalf("healthz status = %d", st)
	}
	if decode(t, body)["status"] != "ok" {
		t.Fatalf("healthz body = %s", body)
	}
}

func TestIdempotentReturnReplayByteIdentical(t *testing.T) {
	base := newTestServer(t)
	rid, _ := seedCompletedReceipt(t, base, "B-IDEM")

	// 该凭条已全部归还；用新的一件? 不，重复归还 A 来验证幂等缓存与去重。
	payload := map[string]any{"checker_id": "c1", "items": []map[string]any{{"key": "A"}}}
	rawPayload, _ := json.Marshal(payload)
	headers := map[string]string{"Idempotency-Key": "key-return-A-1"}

	st1, b1 := callRaw(t, "POST", base+"/api/v1/receipts/"+rid+"/returns", rawPayload, headers)
	if st1 != 200 {
		t.Fatalf("first duplicate return: %d %s", st1, b1)
	}
	// 重发：同样的原始字节 + 同样的 key => 字节级原回应。
	st2, b2 := callRaw(t, "POST", base+"/api/v1/receipts/"+rid+"/returns", rawPayload, headers)
	if st2 != 200 || !bytes.Equal(b1, b2) {
		t.Fatalf("重发应返回字节相同的原回应: status %d/%d\nfirst=%s\nsecond=%s", st1, st2, b1, b2)
	}
	// 完成件数始终为 2（A 早已归还，重复确认不增件）。
	_, gb := callJSON(t, "GET", base+"/api/v1/receipts/"+rid, nil, nil)
	r := decode(t, gb)
	if got := int(r["returned_count"].(float64)); got != 2 {
		t.Fatalf("returned_count = %d, want 2", got)
	}

	// 同 key 不同体 => 409。
	st3, b3 := callJSON(t, "POST", base+"/api/v1/receipts/"+rid+"/returns",
		map[string]any{"checker_id": "c1", "items": []map[string]any{{"key": "B"}}}, headers)
	if st3 != 409 || errorCode(t, b3) != "IDEMPOTENCY_KEY_REUSED" {
		t.Fatalf("同 key 异 body 应 409 IDEMPOTENCY_KEY_REUSED, got %d %s", st3, b3)
	}
}

func TestConcurrentConfirmCASOnlyOneWins(t *testing.T) {
	base := newTestServer(t)
	rid, rev := seedCompletedReceipt(t, base, "B-CAS")

	// 两个核对员都依据正确清单、基于同一 rev 并发确认 => CAS 只放行一个。
	const n = 2
	var wg sync.WaitGroup
	ready := make(chan struct{}, n)
	start := make(chan struct{})
	statuses := make(chan int, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			ready <- struct{}{}
			<-start
			st, _ := callJSON(t, "POST", base+"/api/v1/receipts/"+rid+"/confirm", map[string]any{
				"checker_id":                "checker-" + string(rune('甲'+i)),
				"checked_manifest_revision": "V1",
				"expected_rev":              rev,
			}, map[string]string{"Idempotency-Key": "cas-confirm-" + string(rune('a'+i))})
			statuses <- st
		}(i)
	}
	for i := 0; i < n; i++ {
		<-ready
	}
	close(start)
	wg.Wait()
	close(statuses)

	ok, conflict := 0, 0
	var loserBody []byte
	for s := range statuses {
		switch {
		case s == 200:
			ok++
		case s == 409:
			conflict++
		default:
			t.Fatalf("并发确认出现非预期状态码 %d", s)
		}
	}
	if ok != 1 || conflict != 1 {
		t.Fatalf("并发确认应恰好一个 200 一个 409, got ok=%d conflict=%d", ok, conflict)
	}

	_, gb := callJSON(t, "GET", base+"/api/v1/receipts/"+rid, nil, nil)
	r := decode(t, gb)
	if r["confirmation"] == nil {
		t.Fatal("应有且仅有一个确认落库")
	}
	if got := int(r["rev"].(float64)); got != rev+1 {
		t.Fatalf("rev = %d, want %d（只推进一次）", got, rev+1)
	}

	// 第三个确认（重读后的新 rev）会撞上 ALREADY_CONFIRMED。
	st, b := callJSON(t, "POST", base+"/api/v1/receipts/"+rid+"/confirm", map[string]any{
		"checker_id": "checker-丙", "checked_manifest_revision": "V1", "expected_rev": rev + 1,
	}, map[string]string{"Idempotency-Key": "cas-confirm-extra"})
	if st != 409 || errorCode(t, b) != "ALREADY_CONFIRMED" {
		t.Fatalf("已确认凭条再次确认应 409 ALREADY_CONFIRMED, got %d %s", st, b)
	}
	_ = loserBody
}

func TestConfirmAgainstWrongListRejected(t *testing.T) {
	base := newTestServer(t)
	rid, rev := seedCompletedReceipt(t, base, "B-WRONG-LIST")

	// 发布更新的 V2 清单（换件）。
	if st, body := callJSON(t, "POST", base+"/api/v1/boxes/B-WRONG-LIST/manifests", map[string]any{
		"revision": "V2",
		"items":    []map[string]any{{"key": "A", "name": "甲"}, {"key": "B2", "name": "乙换新"}},
	}, nil); st != 201 {
		t.Fatalf("publish V2: %d %s", st, body)
	}

	// 旧凭条按新清单 V2 确认 => 版本不匹配 409，且不推进 rev。
	st, b := callJSON(t, "POST", base+"/api/v1/receipts/"+rid+"/confirm", map[string]any{
		"checker_id": "checker-wrong", "checked_manifest_revision": "V2", "expected_rev": rev,
	}, map[string]string{"Idempotency-Key": "wrong-list-1"})
	if st != 409 || errorCode(t, b) != "LIST_REVISION_MISMATCH" {
		t.Fatalf("按错误清单确认应 409 LIST_REVISION_MISMATCH, got %d %s", st, b)
	}
	_, gb := callJSON(t, "GET", base+"/api/v1/receipts/"+rid, nil, nil)
	if got := int(decode(t, gb)["rev"].(float64)); got != rev {
		t.Fatalf("被拒确认不应推进 rev: got %d want %d", got, rev)
	}

	// 按冻结的 V1 确认 => 成功。
	st, b = callJSON(t, "POST", base+"/api/v1/receipts/"+rid+"/confirm", map[string]any{
		"checker_id": "checker-right", "checked_manifest_revision": "V1", "expected_rev": rev,
	}, map[string]string{"Idempotency-Key": "right-list-1"})
	if st != 200 {
		t.Fatalf("按正确清单确认应 200, got %d %s", st, b)
	}
	c := decode(t, b)["confirmation"].(map[string]any)
	if c["checker_id"] != "checker-right" {
		t.Fatalf("确认人应为 checker-right, got %v", c["checker_id"])
	}
}

func TestValidationAndNotFound(t *testing.T) {
	base := newTestServer(t)

	// 非法 JSON。
	st, b := callRaw(t, "POST", base+"/api/v1/boxes", []byte(`{not json`), nil)
	if st != 400 || errorCode(t, b) != "INVALID_JSON" {
		t.Fatalf("invalid json: %d %s", st, b)
	}

	// 清单空。
	callJSON(t, "POST", base+"/api/v1/boxes", map[string]any{"box_id": "B-V"}, nil)
	st, b = callJSON(t, "POST", base+"/api/v1/boxes/B-V/manifests", map[string]any{"revision": "V1", "items": []any{}}, nil)
	if st != 400 || errorCode(t, b) != "ITEMS_REQUIRED" {
		t.Fatalf("empty items: %d %s", st, b)
	}

	// 清单内编号重复。
	st, b = callJSON(t, "POST", base+"/api/v1/boxes/B-V/manifests", map[string]any{
		"revision": "V2",
		"items":    []map[string]any{{"key": "X", "name": "x"}, {"key": "X", "name": "x2"}},
	}, nil)
	if st != 400 || errorCode(t, b) != "DUPLICATE_ITEM_KEY" {
		t.Fatalf("dup keys: %d %s", st, b)
	}

	// 签发缺 box_id。
	st, b = callJSON(t, "POST", base+"/api/v1/receipts", map[string]any{}, nil)
	if st != 400 || errorCode(t, b) != "BOX_ID_REQUIRED" {
		t.Fatalf("issue without box: %d %s", st, b)
	}

	// 箱不存在。
	st, b = callJSON(t, "GET", base+"/api/v1/boxes/NOPE", nil, nil)
	if st != 404 || errorCode(t, b) != "BOX_NOT_FOUND" {
		t.Fatalf("missing box: %d %s", st, b)
	}

	// 坏时间参数。
	st, b = callJSON(t, "GET", base+"/api/v1/boxes/B-V/visible?at=not-a-time", nil, nil)
	if st != 400 || errorCode(t, b) != "INVALID_AT" {
		t.Fatalf("bad at: %d %s", st, b)
	}

	// 归还缺 checker。
	st, b = callJSON(t, "POST", base+"/api/v1/receipts/NOPE/returns", map[string]any{
		"items": []map[string]any{{"key": "A"}},
	}, nil)
	if st != 404 && errorCode(t, b) != "RECEIPT_NOT_FOUND" {
		// 先查凭条存在性：NOPE 不存在 => 404 正确；checker 校验在凭条加载之后。
		t.Fatalf("missing receipt should 404 RECEIPT_NOT_FOUND: %d %s", st, b)
	}
}

func TestChainVerifyEndpointReflectsWrites(t *testing.T) {
	base := newTestServer(t)
	st, b := callJSON(t, "GET", base+"/api/v1/chain/verify", nil, nil)
	if st != 200 || decode(t, b)["valid"] != true {
		t.Fatalf("empty chain should be valid: %d %s", st, b)
	}
	_, _ = callJSON(t, "POST", base+"/api/v1/boxes", map[string]any{"box_id": "B-C", "name": "c"}, nil)
	_, _ = callJSON(t, "POST", base+"/api/v1/boxes/B-C/manifests", map[string]any{
		"revision": "V1", "items": []map[string]any{{"key": "A", "name": "a"}},
	}, nil)
	st, b = callJSON(t, "GET", base+"/api/v1/chain/verify", nil, nil)
	v := decode(t, b)
	if st != 200 || v["valid"] != true || int(v["event_count"].(float64)) < 2 {
		t.Fatalf("chain after writes should be valid with >=2 events: %d %s", st, b)
	}
}
