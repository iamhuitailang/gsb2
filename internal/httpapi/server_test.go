package httpapi_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"waterroll/internal/httpapi"
	"waterroll/internal/store"
)

func newTestServer(t *testing.T) http.Handler {
	t.Helper()
	st, err := store.New(filepath.Join(t.TempDir(), "data.json"))
	if err != nil {
		t.Fatalf("打开存储失败: %v", err)
	}
	return httpapi.New(st).Handler()
}

func do(t *testing.T, h http.Handler, method, path string, body any) (int, map[string]any) {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("编码失败: %v", err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var out map[string]any
	if rec.Body.Len() > 0 {
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("响应非 JSON: %v", err)
		}
	}
	return rec.Code, out
}

func TestHTTPEndToEnd(t *testing.T) {
	h := newTestServer(t)

	if code, _ := do(t, h, http.MethodGet, "/healthz", nil); code != http.StatusOK {
		t.Fatalf("健康检查应 200，得到 %d", code)
	}

	code, body := do(t, h, http.MethodPost, "/v1/meters", map[string]any{
		"meter_no": "M1", "start_value": 0, "max_daily_usage": 100, "at": "2026-01-01",
	})
	if code != http.StatusCreated {
		t.Fatalf("建表应 201，得到 %d: %v", code, body)
	}

	// 未知字段应被拒绝。
	code, _ = do(t, h, http.MethodPost, "/v1/readings", map[string]any{
		"meter_no": "M1", "reading_id": "r1", "dial": 990, "at": "2026-01-02", "bogus": 1,
	})
	if code != http.StatusBadRequest {
		t.Fatalf("未知字段应 400，得到 %d", code)
	}

	code, body = do(t, h, http.MethodPost, "/v1/readings", map[string]any{
		"meter_no": "M1", "reading_id": "r1", "dial": 990, "at": "2026-01-02",
	})
	if code != http.StatusOK || body["outcome"] != "inserted" {
		t.Fatalf("录入异常: %d %v", code, body)
	}
	code, body = do(t, h, http.MethodPost, "/v1/readings", map[string]any{
		"meter_no": "M1", "reading_id": "r2", "dial": 8, "at": "2026-01-03",
	})
	if code != http.StatusOK {
		t.Fatalf("第二条读数异常: %d %v", code, body)
	}

	// 990 -> 8 确定一圈 = 18。
	code, body = do(t, h, http.MethodGet,
		"/v1/meters/M1/consumption?from=2026-01-02&to=2026-01-03", nil)
	if code != http.StatusOK || body["total_min"].(float64) != 18 {
		t.Fatalf("消耗应确定为 18: %d %v", code, body)
	}

	// 越界刻度 -> 400。
	code, _ = do(t, h, http.MethodPost, "/v1/readings", map[string]any{
		"meter_no": "M1", "reading_id": "r3", "dial": 1000, "at": "2026-01-03",
	})
	if code != http.StatusBadRequest {
		t.Fatalf("越界刻度应 400，得到 %d", code)
	}

	// 不存在的表号 -> 404。
	code, _ = do(t, h, http.MethodGet, "/v1/meters/NOPE/timeline", nil)
	if code != http.StatusNotFound {
		t.Fatalf("未知表号应 404，得到 %d", code)
	}

	// 同编号不同内容：直接走更正，旧值留存，返回 corrected。
	code, body = do(t, h, http.MethodPost, "/v1/readings", map[string]any{
		"meter_no": "M1", "reading_id": "r1", "dial": 991, "at": "2026-01-02",
	})
	if code != http.StatusOK || body["outcome"] != "corrected" {
		t.Fatalf("同编号不同内容应直接更正: %d %v", code, body)
	}
	code, body = do(t, h, http.MethodGet, "/v1/meters/M1/corrections", nil)
	if code != http.StatusOK || len(body["corrections"].([]any)) != 1 {
		t.Fatalf("更正历史应留存一条: %d %v", code, body)
	}
}
