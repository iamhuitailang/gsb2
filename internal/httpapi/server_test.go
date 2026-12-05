package httpapi_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"relics/internal/httpapi"
	"relics/internal/store"
)

type apiClient struct {
	t    *testing.T
	host string
}

func (c *apiClient) post(path string, body any) (map[string]any, int) {
	c.t.Helper()
	raw, _ := json.Marshal(body)
	resp, err := http.Post(c.host+path, "application/json", bytes.NewReader(raw))
	if err != nil {
		c.t.Fatalf("POST %s: %v", path, err)
	}
	defer resp.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return out, resp.StatusCode
}

func (c *apiClient) get(path string) (map[string]any, int) {
	c.t.Helper()
	resp, err := http.Get(c.host + path)
	if err != nil {
		c.t.Fatalf("GET %s: %v", path, err)
	}
	defer resp.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return out, resp.StatusCode
}

func mustEvent(t *testing.T, body map[string]any, code int) string {
	t.Helper()
	if code != http.StatusCreated {
		t.Fatalf("期望 201，得到 %d: %v", code, body)
	}
	id, _ := body["event_id"].(string)
	if id == "" {
		t.Fatalf("响应缺少固定事件编号: %v", body)
	}
	return id
}

type regSpec struct {
	id   string
	num  string
	name string
	kind string
}

func registerNodes(c *apiClient, t *testing.T, recordedAt time.Time, specs []regSpec) map[string]string {
	t.Helper()
	ids := map[string]string{}
	for _, sp := range specs {
		body, code := c.post("/api/v1/nodes", map[string]any{
			"num": sp.num, "name": sp.name, "kind": sp.kind,
			"recorded_at": recordedAt.Format(time.RFC3339),
		})
		evID := mustEvent(t, body, code)
		if evID == "" {
			t.Fatalf("登记 %s 失败", sp.name)
		}
		ids[sp.id] = body["payload"].(map[string]any)["node_id"].(string)
	}
	return ids
}

func newTestServer(t *testing.T) (*apiClient, string) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "data")
	st, err := store.Open(dir)
	if err != nil {
		t.Fatalf("打开存储: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	ts := httptest.NewServer(httpapi.NewServer(st).Handler())
	t.Cleanup(ts.Close)
	return &apiClient{t: t, host: ts.URL}, dir
}

func baseSpecs() []regSpec {
	return []regSpec{
		{"base1", "BASE-A", "基座甲", "base"},
		{"base2", "BASE-B", "基座乙", "base"},
		{"g1", "G-1", "左半组", "group"},
		{"g2", "G-2", "右半组", "group"},
		{"pa", "甲-3", "云纹片", "piece"},
		// 两片重号「乙-7」：靠节点 ID 区分，原编号都保留可查
		{"pb1", "乙-7", "兽面片（左出）", "piece"},
		{"pb2", "乙-7", "兽面片（右出）", "piece"},
		{"pc", "丙-2", "样品片", "piece"},
	}
}

func tsAt(h, m int) time.Time {
	return time.Date(2026, 12, 1, h, m, 0, 0, time.UTC)
}

// buildFixedSample 搭出三层固定样例：基座甲→左右半组→各片。
func buildFixedSample(t *testing.T, c *apiClient) map[string]string {
	t.Helper()
	t0 := tsAt(9, 0)
	ids := registerNodes(c, t, t0, baseSpecs())

	attach := func(child, parent, pos string, at time.Time) {
		body, code := c.post("/api/v1/attach", map[string]any{
			"child_id": ids[child], "parent_id": ids[parent], "pos": pos,
			"recorded_at": at.Format(time.RFC3339),
		})
		mustEvent(t, body, code)
	}
	attach("g1", "base1", "L", t0)
	attach("g2", "base1", "R", t0)
	attach("pa", "g1", "L-1", t0)
	attach("pb1", "g2", "R-1", t0)
	attach("pb2", "g2", "R-2", t0)
	attach("pc", "g1", "L-2", t0)
	return ids
}

func pathNodeIDs(v any) []string {
	rows := v.([]any)
	out := make([]string, 0, len(rows))
	for _, r := range rows {
		out = append(out, r.(map[string]any)["node_id"].(string))
	}
	return out
}

// 要求1+5：三层固定样例，查路径能一直回溯到原基座位置。
func TestPathQueryBackToOriginalBase(t *testing.T) {
	c, _ := newTestServer(t)
	ids := buildFixedSample(t, c)

	body, code := c.get("/api/v1/nodes/" + ids["pa"] + "/path?at=" + tsAt(10, 0).Format(time.RFC3339))
	if code != http.StatusOK {
		t.Fatalf("查路径失败: %d %v", code, body)
	}
	got := pathNodeIDs(body["path"])
	want := []string{ids["base1"], ids["g1"], ids["pa"]}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("路径回溯错误: got %v want %v", got, want)
	}
	// 路径上应保留编号位置信息（片中记录的是它相对父节点的位置 L-1）
	last := body["path"].([]any)[2].(map[string]any)
	if last["pos"] != "L-1" {
		t.Fatalf("位置信息丢失: %v", last)
	}
}

// 要求2：合并重号部件，双方原编号都还能查到，且不产生新唯一号。
func TestMergeKeepsBothOriginalNumbers(t *testing.T) {
	c, _ := newTestServer(t)
	ids := buildFixedSample(t, c)

	// 把两片重号「乙-7」从右半组拆下再合并到左半组
	for _, key := range []string{"pb1", "pb2"} {
		body, code := c.post("/api/v1/detach", map[string]any{
			"child_id": ids[key], "reason": "待合并",
			"recorded_at": tsAt(11, 0).Format(time.RFC3339),
		})
		mustEvent(t, body, code)
	}
	body, code := c.post("/api/v1/merge", map[string]any{
		"parent_id": ids["g1"],
		"items": []map[string]any{
			{"child_id": ids["pb1"], "pos": "L-3", "pair_with": ids["pb2"]},
			{"child_id": ids["pb2"], "pos": "L-4", "pair_with": ids["pb1"]},
		},
		"recorded_at": tsAt(11, 30).Format(time.RFC3339),
		"note":        "重号乙-7成对合并",
	})
	mustEvent(t, body, code)

	// 用原编号查，两个节点都应在
	body, code = c.get("/api/v1/nums/" + "乙-7")
	if code != http.StatusOK {
		t.Fatalf("按原编号查询失败: %d", code)
	}
	nodes := body["nodes"].([]any)
	if len(nodes) != 2 {
		t.Fatalf("重号双方原编号应都可查，得到 %d 条", len(nodes))
	}
	// 合并后路径都指向左半组→基座甲，且节点 num 未被改写
	for _, n := range nodes {
		m := n.(map[string]any)
		if m["num"] != "乙-7" {
			t.Fatalf("原编号被改写: %v", m)
		}
		pb, pc2 := c.get("/api/v1/nodes/" + m["id"].(string) + "/path?at=" + tsAt(12, 0).Format(time.RFC3339))
		if pc2 != http.StatusOK {
			t.Fatalf("查路径失败")
		}
		got := pathNodeIDs(pb["path"])
		if fmt.Sprint(got) != fmt.Sprint([]string{ids["base1"], ids["g1"], m["id"].(string)}) {
			t.Fatalf("合并后路径错误: %v", got)
		}
	}
}

// 要求3：补记「其实更早就拆了」——当时认知与补记后版本可分别回查且有差别。
func TestBackfillBitemporalQuery(t *testing.T) {
	c, _ := newTestServer(t)
	ids := buildFixedSample(t, c)

	// 13:00 补记：样品片其实在 10:30 就已拆下
	body, code := c.post("/api/v1/backfill-detach", map[string]any{
		"child_id":    ids["pc"],
		"actual_at":   tsAt(10, 30).Format(time.RFC3339),
		"recorded_at": tsAt(13, 0).Format(time.RFC3339),
		"note":        "修复日志补记：丙-2 当日上午已取下送检",
	})
	evID := mustEvent(t, body, code)

	at := tsAt(11, 0)
	// 用补记之前（12:00）的认知回查 11:00：当时以为还装在左半组上
	body, code = c.get("/api/v1/nodes/" + ids["pc"] + "/path?at=" + at.Format(time.RFC3339) +
		"&known_at=" + tsAt(12, 0).Format(time.RFC3339))
	if code != http.StatusOK {
		t.Fatalf("旧认知回查失败: %d %v", code, body)
	}
	oldPath := pathNodeIDs(body["path"])
	if fmt.Sprint(oldPath) != fmt.Sprint([]string{ids["base1"], ids["g1"], ids["pc"]}) {
		t.Fatalf("补记前认知应仍在原路径，got %v", oldPath)
	}

	// 用最新认知回查同一时刻 11:00：补记后认为已经拆下，路径只剩自己
	body, code = c.get("/api/v1/nodes/" + ids["pc"] + "/path?at=" + at.Format(time.RFC3339))
	if code != http.StatusOK {
		t.Fatalf("最新认知回查失败: %d %v", code, body)
	}
	newPath := pathNodeIDs(body["path"])
	if fmt.Sprint(newPath) != fmt.Sprint([]string{ids["pc"]}) {
		t.Fatalf("补记后认知应为游离状态，got %v", newPath)
	}

	// 双时间轴视图同时保留当前版本与被修正的旧版本
	body, code = c.get("/api/v1/nodes/" + ids["pc"] + "/bitemporal")
	if code != http.StatusOK {
		t.Fatalf("双时间轴查询失败: %d", code)
	}
	if len(body["current"].([]any)) != 1 || len(body["revisions"].([]any)) != 1 {
		t.Fatalf("应有 1 条当前版本和 1 条修正版本: %v", body)
	}
	cur := body["current"].([]any)[0].(map[string]any)
	if cur["event_id"] != evID {
		t.Fatalf("当前版本应来自补记事件 %s，got %v", evID, cur["event_id"])
	}
	if cur["valid_end"] == nil {
		t.Fatalf("当前版本的有效时间应在补记的 actual_at 结束")
	}
}

// 要求4：两个请求同时把同一片装到不同基座，只允许一边成功，失败方拿到冲突路径。
func TestConcurrentAttachOneWinnerWithConflictPath(t *testing.T) {
	c, _ := newTestServer(t)
	ids := buildFixedSample(t, c)

	// 先把云纹片拆下来成为游离节点
	body, code := c.post("/api/v1/detach", map[string]any{
		"child_id": ids["pa"], "reason": "重装配",
		"recorded_at": tsAt(14, 0).Format(time.RFC3339),
	})
	mustEvent(t, body, code)

	// 并发装到两个不同基座。不传 recorded_at，由服务端按提交顺序打单调时间戳，
	// 与生产行为一致：互斥约束决定谁赢，而不是谁的时间戳更小。
	type result struct {
		code int
		body map[string]any
	}
	resCh := make(chan result, 2)
	for idx, base := range []string{ids["base1"], ids["base2"]} {
		go func(i int, baseID string) {
			cl := &apiClient{t: t, host: c.host}
			b, sc := cl.post("/api/v1/attach", map[string]any{
				"child_id": ids["pa"], "parent_id": baseID, "pos": fmt.Sprintf("X-%d", i),
			})
			resCh <- result{sc, b}
		}(idx, base)
	}
	var wins, fails int
	var conflictBody map[string]any
	for i := 0; i < 2; i++ {
		r := <-resCh
		switch r.code {
		case http.StatusCreated:
			wins++
		case http.StatusConflict:
			fails++
			conflictBody = r.body
		default:
			t.Fatalf("出现非预期状态码 %d: %v", r.code, r.body)
		}
	}
	if wins != 1 || fails != 1 {
		t.Fatalf("应恰好一成一败，got 成功 %d 失败 %d", wins, fails)
	}

	// 失败方必须能看到冲突的现有路径
	cp, ok := conflictBody["conflict_path"].([]any)
	if !ok || len(cp) == 0 {
		t.Fatalf("冲突响应缺少现有路径: %v", conflictBody)
	}
	if cp[0].(map[string]any)["node_id"] != ids["base1"] &&
		cp[0].(map[string]any)["node_id"] != ids["base2"] {
		t.Fatalf("冲突路径起点应是获胜基座: %v", cp)
	}

	// 暂存失败不能把部件从树里弄丢：获胜边仍在，当前时刻能查到唯一有效路径
	body, code = c.get("/api/v1/nodes/" + ids["pa"] + "/path")
	if code != http.StatusOK || len(pathNodeIDs(body["path"])) != 2 {
		t.Fatalf("失败请求后部件应仍在唯一有效路径上: %d %v", code, body)
	}
	// 获胜方基座必须是两个基座之一
	winnerBase := body["path"].([]any)[0].(map[string]any)["node_id"].(string)
	if winnerBase != ids["base1"] && winnerBase != ids["base2"] {
		t.Fatalf("获胜路径起点不是任一基座: %v", winnerBase)
	}
}

// 要求1：临时分出一片做样品——标记为 sample 且成为游离节点，但历史路径可回溯。
func TestSampleSplitRemainsTraceable(t *testing.T) {
	c, _ := newTestServer(t)
	ids := buildFixedSample(t, c)

	body, code := c.post("/api/v1/detach", map[string]any{
		"child_id": ids["pc"], "reason": "分样送检", "as_sample": true,
		"recorded_at": tsAt(15, 0).Format(time.RFC3339),
	})
	mustEvent(t, body, code)

	// 最新时刻：游离
	body, code = c.get("/api/v1/nodes/" + ids["pc"] + "/path?at=" + tsAt(16, 0).Format(time.RFC3339))
	if code != http.StatusOK {
		t.Fatalf("查询失败: %d", code)
	}
	if got := pathNodeIDs(body["path"]); fmt.Sprint(got) != fmt.Sprint([]string{ids["pc"]}) {
		t.Fatalf("样品片当前应游离，got %v", got)
	}
	// 旧时刻：仍能回到原位置（拆下发生在 15:00，10:00 时尚未拆）
	body, code = c.get("/api/v1/nodes/" + ids["pc"] + "/path?at=" + tsAt(10, 0).Format(time.RFC3339))
	got := pathNodeIDs(body["path"])
	if fmt.Sprint(got) != fmt.Sprint([]string{ids["base1"], ids["g1"], ids["pc"]}) {
		t.Fatalf("样品片历史位置应可回溯，got %v", got)
	}
	// 树视图里游离样品片仍在（不会从树里消失），且带 sample 标记
	body, code = c.get("/api/v1/tree?at=" + tsAt(16, 0).Format(time.RFC3339))
	if code != http.StatusOK {
		t.Fatalf("树查询失败: %d", code)
	}
	found := false
	var walk func(any)
	walk = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			if x["node_id"] == ids["pc"] {
				found = true
				if x["sample"] != true {
					t.Fatalf("样品标记丢失: %v", x)
				}
			}
			for _, v := range x {
				walk(v)
			}
		case []any:
			for _, v := range x {
				walk(v)
			}
		}
	}
	walk(body["roots"])
	if !found {
		t.Fatalf("游离样品片未出现在树视图中，部件丢失")
	}
}

// 要求2：固定事件编号——同号事件不重复，时间线顺序稳定。
func TestEventIDsAreFixedAndSequential(t *testing.T) {
	c, _ := newTestServer(t)
	buildFixedSample(t, c)
	body, code := c.get("/api/v1/timeline")
	if code != http.StatusOK {
		t.Fatalf("时间线查询失败: %d", code)
	}
	events := body["events"].([]any)
	if len(events) != 14 { // 8 次登记 + 6 次装配
		t.Fatalf("事件数错误: got %d want 14", len(events))
	}
	seen := map[string]bool{}
	for i, ev := range events {
		id := ev.(map[string]any)["event_id"].(string)
		want := fmt.Sprintf("E%06d", i+1)
		if id != want {
			t.Fatalf("事件编号不连续: 第 %d 条 got %s want %s", i, id, want)
		}
		if seen[id] {
			t.Fatalf("事件编号重复: %s", id)
		}
		seen[id] = true
	}
}
