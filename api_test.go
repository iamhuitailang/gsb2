package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

func newTestServer(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(NewServer(NewStore()))
	t.Cleanup(srv.Close)
	resp, err := http.Post(srv.URL+"/experiments", "application/json",
		bytes.NewBufferString(`{"id":"EXP-1","unit":"mg/L","default_lower":0}`))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create experiment: %s", resp.Status)
	}
	return srv
}

func post(t *testing.T, url string, body string) map[string]any {
	t.Helper()
	resp, err := http.Post(url, "application/json", bytes.NewBufferString(body))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	return out
}

func get(t *testing.T, url string) map[string]any {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	return out
}

// 需求 5 的完整 HTTP 流程：上传 -> 总量区间 -> 排除未知点范围变化。
func TestHTTPExampleFlow(t *testing.T) {
	srv := newTestServer(t)
	out := post(t, srv.URL+"/experiments/EXP-1/observations", `{"entries":[
		{"entry_id":"e1","point":"Pb","kind":"upper","value":2,"open":true,"unit":"mg/L"},
		{"entry_id":"e2","point":"Cd","kind":"exact","value":3,"unit":"mg/L"},
		{"entry_id":"e3","point":"Hg","kind":"unknown"}
	]}`)
	results := out["results"].([]any)
	for i, r := range results {
		if r.(map[string]any)["status"] != "created" {
			t.Fatalf("entry %d: %v", i, r)
		}
	}

	total := get(t, srv.URL+"/experiments/EXP-1/total?points=Pb,Cd,Hg")
	if total["upper"].(map[string]any)["bounded"] != false {
		t.Fatalf("upper should be unbounded: %v", total["upper"])
	}
	lower := total["lower"].(map[string]any)
	if lower["value"] != 3.0 || lower["open"] != false {
		t.Fatalf("lower should be 3 closed: %v", lower)
	}

	total = get(t, srv.URL+"/experiments/EXP-1/total?points=Pb,Cd,Hg&exclude_unknown=true")
	upper := total["upper"].(map[string]any)
	if upper["value"] != 5.0 || upper["open"] != true {
		t.Fatalf("upper should be 5 open: %v", upper)
	}
	if total["excluded_unknown_points"].([]any)[0] != "Hg" {
		t.Fatalf("excluded: %v", total)
	}
}

// 需求 4 的 HTTP 层小样：重复上传 + 并发补录 + 跨版本读取。
func TestHTTPDuplicatesConcurrencyAndVersions(t *testing.T) {
	srv := newTestServer(t)

	// 重复上传幂等
	body := `{"entries":[{"entry_id":"dup","point":"Cd","kind":"exact","value":3,"unit":"mg/L"}]}`
	first := post(t, srv.URL+"/experiments/EXP-1/observations", body)
	second := post(t, srv.URL+"/experiments/EXP-1/observations", body)
	r1 := first["results"].([]any)[0].(map[string]any)
	r2 := second["results"].([]any)[0].(map[string]any)
	if r1["status"] != "created" || r2["status"] != "duplicate" {
		t.Fatalf("duplicate handling: %v / %v", r1, r2)
	}

	// 并发补录
	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			post(t, srv.URL+"/experiments/EXP-1/observations", fmt.Sprintf(
				`{"entries":[{"entry_id":"c-%d","point":"P%d","kind":"exact","value":%d,"unit":"mg/L"}]}`, i, i, i+1))
		}(i)
	}
	wg.Wait()

	// 签发报告后再补录，旧报告仍按签发时记录重算
	rep := post(t, srv.URL+"/experiments/EXP-1/reports", `{"points":["Cd"]}`)
	repID := rep["id"].(string)
	if rep["result"].(map[string]any)["upper"].(map[string]any)["value"] != 3.0 {
		t.Fatalf("report at issuance: %v", rep)
	}
	post(t, srv.URL+"/experiments/EXP-1/observations",
		`{"entries":[{"entry_id":"late","point":"Cd","kind":"exact","value":9,"unit":"mg/L"}]}`)
	conflicts := get(t, srv.URL+"/experiments/EXP-1/conflicts")["conflicts"].([]any)
	if len(conflicts) != 1 {
		t.Fatalf("expected a conflict from disjoint late entry: %v", conflicts)
	}
	c := conflicts[0].(map[string]any)
	post(t, srv.URL+"/conflicts/"+c["id"].(string)+"/resolve",
		fmt.Sprintf(`{"action":"retract","observation_id":%q}`, c["source_observation_ids"].([]any)[0]))

	now := get(t, srv.URL+"/experiments/EXP-1/total?points=Cd")
	if now["upper"].(map[string]any)["value"] != 9.0 {
		t.Fatalf("current total should be 9: %v", now)
	}
	old := get(t, srv.URL+"/reports/"+repID)
	if old["matches"] != true {
		t.Fatalf("old report should recompute identically: %v", old)
	}
	recomputed := old["recomputed"].(map[string]any)
	if recomputed["upper"].(map[string]any)["value"] != 3.0 {
		t.Fatalf("recomputed old report should still be 3: %v", recomputed)
	}
}
