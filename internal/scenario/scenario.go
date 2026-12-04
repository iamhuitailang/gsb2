// Package scenario 是需求 1-5 的固定验收样例（黑盒 HTTP 走查 + 断言）。
//
// 它既被 cmd/demo 用来打印一份带 PASS/FAIL 的中文验收记录，
// 也被 internal/scenario 的测试以 httptest 服务器执行，作为自动化验收。
// 场景数据使用固定时间线，保证“按时刻查当时看得见什么”可重复验证。
package scenario

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Report 汇总检查结果。
type Report struct {
	Checks int
	Failed int
}

type confirmSpec struct {
	checker string
	rev     string
	key     string
}

type runner struct {
	base string
	hc   *http.Client
	w    io.Writer
	rep  Report
}

// Run 对 baseURL 上的 receiptver 服务执行完整验收场景，把过程写入 w，返回汇总。
func Run(baseURL string, w io.Writer) *Report {
	r := &runner{
		base: strings.TrimRight(baseURL, "/"),
		hc:   &http.Client{Timeout: 20 * time.Second},
		w:    w,
	}
	r.line("receiptver 凭条版本关系 · 固定验收样例")
	r.line("目标服务: %s", r.base)

	r.health()
	r.req5Sample()
	r.correctionDisposition()
	r.concurrentConfirm()
	r.idempotencyAndChain()

	r.line("")
	r.line("============================================================")
	r.line("需求对照:")
	r.line("  1 虚构测量箱；记录格式版号/生效时间/已签发凭条；无库存采购账户 ... 已检查")
	r.line("  2 凭条冻结签发时清单；换件后旧单归还核对仍看原清单 ............ 已检查")
	r.line("  3 更正版带序号；归还记录不挪新单；歧义时指明哪份哪件 .......... 已检查")
	r.line("  4 重发得原回应；并发确认不同清单不都通过；变更链+时刻可见 ..... 已检查")
	r.line("  5 同箱换两件、旧单先归一件、新清单后旧单可还、重复不增件 ..... 已检查")
	r.line("============================================================")
	r.line("样例检查合计: %d 项, 失败: %d 项", r.rep.Checks, r.rep.Failed)
	if r.rep.Failed == 0 {
		r.line("结论: 全部通过 ✅")
	} else {
		r.line("结论: 存在失败 ❌")
	}
	return &r.rep
}

func (r *runner) line(format string, args ...any) {
	fmt.Fprintf(r.w, format+"\n", args...)
}

func (r *runner) section(title string) {
	r.line("")
	r.line("── %s", title)
}

func (r *runner) check(cond bool, name string, detail ...any) {
	r.rep.Checks++
	if cond {
		r.line("  PASS  %s", name)
	} else {
		r.rep.Failed++
		r.line("  FAIL  %s  | %v", name, detail)
	}
}

// ---------- HTTP 小客户端 ----------

type callResult struct {
	status  int
	body    []byte
	reqBody []byte
}

func (r *runner) call(method, path string, payload any, idemKey string) callResult {
	var reqBody []byte
	if payload != nil {
		b, err := json.Marshal(payload)
		if err != nil {
			panic(err)
		}
		reqBody = b
	}
	return r.callRaw(method, path, reqBody, "application/json", idemKey)
}

func (r *runner) callRaw(method, path string, raw []byte, contentType, idemKey string) callResult {
	var reader io.Reader
	if raw != nil {
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, r.base+path, reader)
	if err != nil {
		panic(err)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if idemKey != "" {
		req.Header.Set("Idempotency-Key", idemKey)
	}
	resp, err := r.hc.Do(req)
	if err != nil {
		return callResult{status: 0, body: []byte(err.Error()), reqBody: raw}
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return callResult{status: resp.StatusCode, body: body, reqBody: raw}
}

func decodeMap(b []byte) map[string]any {
	var m map[string]any
	_ = json.Unmarshal(b, &m)
	if m == nil {
		return map[string]any{}
	}
	return m
}

func asMap(v any) map[string]any {
	m, _ := v.(map[string]any)
	if m == nil {
		return map[string]any{}
	}
	return m
}

func asSlice(v any) []any {
	s, _ := v.([]any)
	return s
}

func asString(v any) string {
	s, _ := v.(string)
	return s
}

func asInt(v any) int {
	switch n := v.(type) {
	case float64:
		return int(n)
	case int:
		return n
	case int64:
		return int(n)
	}
	return 0
}

func errorCode(body []byte) string {
	e := asMap(decodeMap(body)["error"])
	return asString(e["code"])
}

func receiptKeys(rcp map[string]any) []string {
	items := asSlice(rcp["items"])
	keys := make([]string, 0, len(items))
	for _, it := range items {
		keys = append(keys, asString(asMap(it)["key"]))
	}
	return keys
}

func itemReturned(rcp map[string]any, key string) bool {
	for _, it := range asSlice(rcp["items"]) {
		im := asMap(it)
		if asString(im["key"]) == key {
			b, _ := im["returned"].(bool)
			return b
		}
	}
	return false
}

func containsString(list []string, want string) bool {
	for _, s := range list {
		if s == want {
			return true
		}
	}
	return false
}

// concurrentConfirms 在栅栏处同时发起两个确认请求，返回各自 HTTP 状态码。
func (r *runner) concurrentConfirms(receiptPath string, expectedRev int, specs []confirmSpec) []int {
	var wg sync.WaitGroup
	ready := make(chan struct{}, len(specs))
	start := make(chan struct{})
	statuses := make([]int, len(specs))
	for i, sp := range specs {
		wg.Add(1)
		go func(i int, sp confirmSpec) {
			defer wg.Done()
			ready <- struct{}{}
			<-start
			res := r.call("POST", receiptPath, map[string]any{
				"checker_id":                sp.checker,
				"checked_manifest_revision": sp.rev,
				"expected_rev":              expectedRev,
			}, sp.key)
			statuses[i] = res.status
		}(i, sp)
	}
	for i := 0; i < len(specs); i++ {
		<-ready
	}
	close(start)
	wg.Wait()
	return statuses
}

func countStatus2xx(statuses []int) (ok, conflict int) {
	for _, s := range statuses {
		if s >= 200 && s < 300 {
			ok++
		}
		if s == http.StatusConflict {
			conflict++
		}
	}
	return
}

// ---------- 0. 健康检查 ----------

func (r *runner) health() {
	res := r.call("GET", "/healthz", nil, "")
	r.check(res.status == 200, "GET /healthz 返回 200", res.status, string(res.body))
}

// ---------- 需求 1/2/5：换两件 + 旧单先归一件 ----------

func (r *runner) req5Sample() {
	r.section("需求1/2/5｜同箱换两件后，旧凭条仍按原清单归还；重复确认不增件")

	tz := time.FixedZone("CST", 8*60*60)
	t0 := time.Date(2026, 3, 1, 9, 0, 0, 0, tz)
	t1 := t0.Add(2 * time.Hour)
	t2 := t0.Add(24 * time.Hour)
	t3 := t2.Add(3 * time.Hour)

	// 1) 建档（虚构测量箱）。
	box := r.call("POST", "/api/v1/boxes", map[string]any{
		"box_id": "BOX-S5",
		"name":   "力学测量箱·验收样例",
		"note":   "同箱换两件，旧凭条先归回一件",
	}, "S5-BOX")
	r.check(box.status == 201, "创建测量箱 BOX-S5（只记录版本与凭条）", box.status, string(box.body))

	// 2) 旧清单 V1：三件，其中两件随后损坏换新。
	v1 := r.call("POST", "/api/v1/boxes/BOX-S5/manifests", map[string]any{
		"revision":       "LIST-V1",
		"format_version": "meas-manifest/1",
		"effective_at":   t0.Format(time.RFC3339),
		"actor":          "设备管理员",
		"note":           "课程首轮清单",
		"items": []map[string]any{
			{"key": "GL-RULER-01", "name": "钢直尺", "spec": "300mm"},
			{"key": "GL-CALIPER-OLD", "name": "游标卡尺（损坏旧件）", "spec": "0-150mm"},
			{"key": "GL-MIC-OLD", "name": "外径千分尺（损坏旧件）", "spec": "0-25mm"},
		},
	}, "S5-MAN-V1")
	r.check(v1.status == 201, "发布清单版 LIST-V1，记录格式版号 meas-manifest/1 与生效时间", v1.status, string(v1.body))

	// 3) 旧课程签发凭条 R1，冻结 LIST-V1。
	iss := r.call("POST", "/api/v1/receipts", map[string]any{
		"box_id":            "BOX-S5",
		"course_id":         "COURSE-2026-SPRING-A",
		"manifest_revision": "LIST-V1",
		"issued_at":         t1.Format(time.RFC3339),
		"issued_by":         "课程办",
	}, "S5-ISSUE-R1")
	r.check(iss.status == 201, "旧课程签发凭条 R1", iss.status, string(iss.body))
	r1 := decodeMap(iss.body)
	r1ID := asString(r1["id"])
	r.check(r1ID != "", "凭条获得编号", string(iss.body))
	r.check(asInt(r1["correction_seq"]) == 0 && asString(r1["root_id"]) == r1ID,
		"原版凭条 correction_seq=0，root_id 指向自身", r1["correction_seq"], r1["root_id"])
	r.check(asString(r1["manifest_revision"]) == "LIST-V1", "R1 引用签发时刻清单 LIST-V1")
	keys := receiptKeys(r1)
	r.check(len(keys) == 3 && containsString(keys, "GL-CALIPER-OLD") && containsString(keys, "GL-MIC-OLD"),
		"R1 快照包含换件前的三件旧量具", keys)

	// 4) 时刻查询：V1 生效前什么都看不见；签发后、V2 生效前看得见 V1+R1。
	visBefore := r.call("GET", "/api/v1/boxes/BOX-S5/visible?at="+url.QueryEscape(t0.Add(-time.Hour).Format(time.RFC3339)), nil, "")
	vb := decodeMap(visBefore.body)
	r.check(vb["manifest"] == nil && len(asSlice(asMap(vb)["receipts"])) == 0,
		"按 t0 前一小时查询：尚无生效清单与凭条", string(visBefore.body))

	visMid := r.call("GET", "/api/v1/boxes/BOX-S5/visible?at="+url.QueryEscape(t1.Add(30*time.Minute).Format(time.RFC3339)), nil, "")
	vm := decodeMap(visMid.body)
	r.check(asString(asMap(vm["manifest"])["revision"]) == "LIST-V1" && len(asSlice(vm["receipts"])) == 1,
		"按 V1 生效后/V2 生效前查询：看得见 LIST-V1 与 R1")

	// 5) 同箱更换两件 => 发布 V2（新清单出现）。
	v2 := r.call("POST", "/api/v1/boxes/BOX-S5/manifests", map[string]any{
		"revision":       "LIST-V2",
		"format_version": "meas-manifest/1",
		"effective_at":   t2.Format(time.RFC3339),
		"actor":          "设备管理员",
		"note":           "两件损坏件换新",
		"items": []map[string]any{
			{"key": "GL-RULER-01", "name": "钢直尺", "spec": "300mm"},
			{"key": "GL-CALIPER-NEW", "name": "游标卡尺（换新）", "spec": "0-150mm"},
			{"key": "GL-MIC-NEW", "name": "外径千分尺（换新）", "spec": "0-25mm"},
		},
	}, "S5-MAN-V2")
	r.check(v2.status == 201, "更换两件后发布新清单版 LIST-V2", v2.status, string(v2.body))

	visAfter := r.call("GET", "/api/v1/boxes/BOX-S5/visible?at="+url.QueryEscape(t2.Add(time.Hour).Format(time.RFC3339)), nil, "")
	va := decodeMap(visAfter.body)
	r.check(asString(asMap(va["manifest"])["revision"]) == "LIST-V2" && len(asSlice(va["receipts"])) == 1,
		"按 V2 生效后查询：当前清单为 LIST-V2，但已签发凭条仍是 R1（不补造新单）")

	// 6) 新清单出现后，旧凭条先归回一件（被换掉的旧卡尺）。
	ret1Payload := map[string]any{
		"checker_id": "核对员-林",
		"at":         t3.Format(time.RFC3339),
		"items":      []map[string]any{{"key": "GL-CALIPER-OLD"}},
	}
	ret1 := r.call("POST", fmt.Sprintf("/api/v1/receipts/%s/returns", r1ID), ret1Payload, "S5-RET-1")
	r.check(ret1.status == 200, "新清单 LIST-V2 存在后，旧单 R1 仍可登记归还 GL-CALIPER-OLD", ret1.status, string(ret1.body))
	rr1 := decodeMap(ret1.body)
	r.check(asInt(rr1["returned_count"]) == 1 && asInt(rr1["total_count"]) == 3,
		"R1 完成件数 = 1/3（先归回一件）", rr1["returned_count"], rr1["total_count"])
	r.check(containsString(toStringSlice(asSlice(rr1["accepted"])), "GL-CALIPER-OLD"), "本次 accepted 仅含 GL-CALIPER-OLD")

	// 7) 同一请求重发（同 key、同原始请求体）=> 字节级相同的原回应，件数不增。
	replay := r.callRaw("POST", fmt.Sprintf("/api/v1/receipts/%s/returns", r1ID), ret1.reqBody, "application/json", "S5-RET-1")
	r.check(replay.status == ret1.status && bytes.Equal(replay.body, ret1.body),
		"同一归还请求重发拿到与首次完全一致的原回应（幂等缓存）", replay.status)
	got1 := r.call("GET", "/api/v1/receipts/"+r1ID, nil, "")
	r1AfterReplay := decodeMap(got1.body)
	r.check(asInt(r1AfterReplay["returned_count"]) == 1, "重发后 R1 完成件数仍为 1（不重复计数）", r1AfterReplay["returned_count"])

	// 8) 换一个新幂等键重复确认同一件 => 自然去重，完成件数仍为 1。
	dup := r.call("POST", fmt.Sprintf("/api/v1/receipts/%s/returns", r1ID), ret1Payload, "S5-RET-1-DUP")
	r.check(dup.status == 200, "不同幂等键重复确认同一件仍返回 200", dup.status, string(dup.body))
	dr := decodeMap(dup.body)
	r.check(len(asSlice(dr["accepted"])) == 0 &&
		containsString(toStringSlice(asSlice(dr["duplicated"])), "GL-CALIPER-OLD") &&
		asInt(dr["returned_count"]) == 1,
		"重复确认进入 duplicated、accepted 为空、完成件数不增加", dr["accepted"], dr["duplicated"], dr["returned_count"])
	gotDup := r.call("GET", "/api/v1/receipts/"+r1ID, nil, "")
	r.check(asInt(decodeMap(gotDup.body)["returned_count"]) == 1, "再次重复确认后 R1 完成件数仍为 1")

	// 9) 版本冻结反例：拿新清单里的新编号去旧单归还 => 404，并给出旧单可用编号。
	badNew := r.call("POST", fmt.Sprintf("/api/v1/receipts/%s/returns", r1ID), map[string]any{
		"checker_id": "核对员-林",
		"items":      []map[string]any{{"key": "GL-CALIPER-NEW"}},
	}, "S5-RET-BAD-NEW")
	r.check(badNew.status == 404 && errorCode(badNew.body) == "ITEM_NOT_IN_RECEIPT",
		"新件 GL-CALIPER-NEW 不能在旧单 R1（LIST-V1 快照）上归还", badNew.status, errorCode(badNew.body))
	badDetails := asMap(asMap(decodeMap(badNew.body)["error"])["details"])
	avail := toStringSlice(asSlice(badDetails["available_keys"]))
	r.check(containsString(avail, "GL-CALIPER-OLD") && !containsString(avail, "GL-CALIPER-NEW"),
		"错误详情列出的是旧单原清单编号", avail)

	// 10) 旧单继续归还剩余两件 => 全部完成。
	ret2 := r.call("POST", fmt.Sprintf("/api/v1/receipts/%s/returns", r1ID), map[string]any{
		"checker_id": "核对员-林",
		"at":         t3.Add(time.Hour).Format(time.RFC3339),
		"items": []map[string]any{
			{"key": "GL-MIC-OLD"},
			{"key": "GL-RULER-01"},
		},
	}, "S5-RET-2")
	r.check(ret2.status == 200 && len(asSlice(decodeMap(ret2.body)["accepted"])) == 2,
		"旧单剩余两件（含另一件被换掉的旧千分尺）可继续归还")
	gotFinal := r.call("GET", "/api/v1/receipts/"+r1ID, nil, "")
	r1Final := decodeMap(gotFinal.body)
	r.check(asInt(r1Final["returned_count"]) == 3 && asString(r1Final["status"]) == "complete",
		"R1 按原清单 3/3 全部归还，状态 complete", r1Final["returned_count"], r1Final["status"])
	r.check(itemReturned(r1Final, "GL-CALIPER-OLD") && itemReturned(r1Final, "GL-MIC-OLD") && itemReturned(r1Final, "GL-RULER-01"),
		"R1 快照中三件均标记已归还")

	// 11) 旧清单版内容原样保留，新清单版是另一套编号。
	v1Got := r.call("GET", "/api/v1/boxes/BOX-S5/manifests/LIST-V1", nil, "")
	v1Keys := receiptKeys(decodeMap(v1Got.body))
	v2Got := r.call("GET", "/api/v1/boxes/BOX-S5/manifests/LIST-V2", nil, "")
	v2Keys := receiptKeys(decodeMap(v2Got.body))
	r.check(containsString(v1Keys, "GL-CALIPER-OLD") && !containsString(v1Keys, "GL-CALIPER-NEW"),
		"LIST-V1 原清单永久保留，仍指向旧件编号")
	r.check(containsString(v2Keys, "GL-CALIPER-NEW") && !containsString(v2Keys, "GL-CALIPER-OLD"),
		"LIST-V2 是换件后的新清单，新旧版本互不覆盖")

	// 12) 变更链记录了全过程，且哈希链校验通过。
	chain := r.call("GET", "/api/v1/boxes/BOX-S5/chain", nil, "")
	events := asSlice(decodeMap(chain.body)["events"])
	typeCount := map[string]int{}
	for _, e := range events {
		typeCount[asString(asMap(e)["type"])]++
	}
	r.check(typeCount["manifest_published"] == 2 && typeCount["receipt_issued"] == 1 &&
		typeCount["items_returned"] == 2,
		fmt.Sprintf("变更链含 2 次清单发布/1 次签发/2 次归还登记（重复确认不产生事件）: %v", typeCount))
	verify := r.call("GET", "/api/v1/chain/verify", nil, "")
	vf := decodeMap(verify.body)
	r.check(verify.status == 200 && vf["valid"] == true, "哈希变更链校验通过", string(verify.body))
}

func toStringSlice(v []any) []string {
	out := make([]string, 0, len(v))
	for _, x := range v {
		out = append(out, asString(x))
	}
	return out
}

// itemKeyList 从 [{key:"...",name:"..."}, ...] 形式的 JSON 数组中提取 key。
func itemKeyList(v any) []string {
	out := make([]string, 0)
	for _, x := range asSlice(v) {
		out = append(out, asString(asMap(x)["key"]))
	}
	return out
}

// ---------- 需求 3：更正版序号 + 不挪单 + 歧义坐标 ----------

func (r *runner) correctionDisposition() {
	r.section("需求3｜更正版凭条另带序号；已交回记录不挪新单；新旧都需补交时指明哪份哪件")

	u0 := time.Date(2026, 2, 10, 9, 0, 0, 0, time.FixedZone("CST", 8*60*60))
	u1 := u0.Add(26 * time.Hour)

	r.call("POST", "/api/v1/boxes", map[string]any{"box_id": "BOX-S3", "name": "砝码箱·更正样例"}, "S3-BOX")
	r.call("POST", "/api/v1/boxes/BOX-S3/manifests", map[string]any{
		"revision":     "LIST-1",
		"effective_at": u0.Format(time.RFC3339),
		"items": []map[string]any{
			{"key": "T-A", "name": "标准砝码 A"},
			{"key": "T-B", "name": "标准砝码 B"},
			{"key": "T-C", "name": "标准砝码 C"},
		},
	}, "S3-M1")
	r1res := r.call("POST", "/api/v1/receipts", map[string]any{
		"box_id": "BOX-S3", "course_id": "COURSE-C", "manifest_revision": "LIST-1",
	}, "S3-R1")
	r1 := decodeMap(r1res.body)
	r1ID := asString(r1["id"])
	r.check(r1res.status == 201 && r1ID != "", "签发原版凭条 R1（序号 0）", r1res.status)

	// R1 先交回 T-A。
	retA := r.call("POST", fmt.Sprintf("/api/v1/receipts/%s/returns", r1ID), map[string]any{
		"checker_id": "核对员-赵", "items": []map[string]any{{"key": "T-A"}},
	}, "S3-RET-A")
	r.check(retA.status == 200 && asInt(decodeMap(retA.body)["returned_count"]) == 1, "R1 先交回 T-A（记录留在 R1）")

	// 新清单 + 更正版凭条 R2（序号 1）。
	r.call("POST", "/api/v1/boxes/BOX-S3/manifests", map[string]any{
		"revision":     "LIST-2",
		"effective_at": u1.Format(time.RFC3339),
		"note":         "更正版凭条对应的更正清单",
		"items": []map[string]any{
			{"key": "T-A", "name": "标准砝码 A"},
			{"key": "T-B", "name": "标准砝码 B"},
			{"key": "T-D", "name": "标准砝码 D（替换 C）"},
		},
	}, "S3-M2")
	r2res := r.call("POST", "/api/v1/receipts", map[string]any{
		"box_id": "BOX-S3", "course_id": "COURSE-C",
		"correction_of":     r1ID,
		"manifest_revision": "LIST-2",
	}, "S3-R2")
	r.check(r2res.status == 201, "签发更正版凭条 R2", r2res.status, string(r2res.body))
	r2 := decodeMap(r2res.body)
	r2ID := asString(r2["id"])
	r.check(asInt(r2["correction_seq"]) == 1 && asString(r2["root_id"]) == r1ID &&
		asString(r2["correction_of"]) == r1ID, "R2 带更正序号 1，挂在 R1 的更正链 Root 下",
		r2["correction_seq"], r2["root_id"], r2["correction_of"])
	r.check(asString(r2["manifest_revision"]) == "LIST-2" &&
		fmt.Sprint(receiptKeys(r2)) == "[T-A T-B T-D]", "R2 独立冻结 LIST-2 快照 [T-A,T-B,T-D]", receiptKeys(r2))

	// 关键：R1 已交回的 T-A 记录不得挪到 R2。
	r2Got := r.call("GET", "/api/v1/receipts/"+r2ID, nil, "")
	r2State := decodeMap(r2Got.body)
	r.check(asInt(r2State["returned_count"]) == 0 && len(asSlice(r2State["return_records"])) == 0,
		"R2 不继承 R1 的归还记录：T-A 在新单上仍待交回", r2State["returned_count"], r2State["return_records"])
	r1Got := r.call("GET", "/api/v1/receipts/"+r1ID, nil, "")
	r1State := decodeMap(r1Got.body)
	r.check(itemReturned(r1State, "T-A") && asInt(r1State["returned_count"]) == 1,
		"R1 上 T-A 的交回记录原样保留")

	// 新旧都需要补交 T-B：箱级按编号归还必须给出精确坐标而不是二选一静默处理。
	amb := r.call("POST", "/api/v1/boxes/BOX-S3/returns", map[string]any{
		"item_key": "T-B", "checker_id": "核对员-赵",
	}, "S3-BOX-TB")
	r.check(amb.status == 409 && errorCode(amb.body) == "AMBIGUOUS_RETURN_TARGET",
		"对同时存在于新旧两单的 T-B 发起箱级归还 => 409 歧义", amb.status, errorCode(amb.body))
	cands := asSlice(asMap(asMap(decodeMap(amb.body)["error"])["details"])["candidates"])
	r.check(len(cands) == 2, "歧义响应给出 2 个候选坐标", len(cands))
	hasR1TB, hasR2TB := false, false
	for _, c := range cands {
		cm := asMap(c)
		if asString(cm["receipt_id"]) == r1ID && asInt(cm["correction_seq"]) == 0 && asString(cm["item_key"]) == "T-B" {
			hasR1TB = true
		}
		if asString(cm["receipt_id"]) == r2ID && asInt(cm["correction_seq"]) == 1 && asString(cm["item_key"]) == "T-B" {
			hasR2TB = true
		}
	}
	r.check(hasR1TB && hasR2TB, "候选精确指明：R1(序号0) 的 T-B 与 R2(序号1) 的 T-B")

	// 待处置投影：每份凭条的待补交件坐标。
	outRes := r.call("GET", "/api/v1/boxes/BOX-S3/outstanding", nil, "")
	ors := asSlice(decodeMap(outRes.body)["receipts"])
	var o1, o2 map[string]any
	for _, o := range ors {
		om := asMap(o)
		if asString(om["receipt_id"]) == r1ID {
			o1 = om
		}
		if asString(om["receipt_id"]) == r2ID {
			o2 = om
		}
	}
	r.check(o1 != nil && fmt.Sprint(itemKeyList(o1["outstanding"])) == "[T-B T-C]",
		"Outstanding 投影：R1 待补交 [T-B,T-C]", itemKeyList(o1["outstanding"]))
	r.check(o2 != nil && fmt.Sprint(itemKeyList(o2["outstanding"])) == "[T-A T-B T-D]",
		"Outstanding 投影：R2 待补交 [T-A,T-B,T-D]", itemKeyList(o2["outstanding"]))

	// 显式指定处置 R1 的 T-B。
	toR1 := r.call("POST", fmt.Sprintf("/api/v1/receipts/%s/returns", r1ID), map[string]any{
		"checker_id": "核对员-赵", "items": []map[string]any{{"key": "T-B"}},
	}, "S3-R1-TB")
	r.check(toR1.status == 200 && asInt(decodeMap(toR1.body)["returned_count"]) == 2,
		"显式指定 R1 归还 T-B 成功，R1 完成 2/3")
	r2After := decodeMap(r.call("GET", "/api/v1/receipts/"+r2ID, nil, "").body)
	r.check(!itemReturned(r2After, "T-B"), "R1 的 T-B 归还不影响 R2：R2 的 T-B 仍待交回")

	// 现在 T-A 仅在 R2 待还（R1 已还），箱级归还应唯一路由到 R2（更正序号 1）。
	ta := r.call("POST", "/api/v1/boxes/BOX-S3/returns", map[string]any{
		"item_key": "T-A", "checker_id": "核对员-赵",
	}, "S3-BOX-TA")
	r.check(ta.status == 200, "箱级归还 T-A：唯一待还命中 R2", ta.status, string(ta.body))
	taMap := decodeMap(ta.body)
	disp := asMap(taMap["disposition"])
	r.check(asString(disp["receipt_id"]) == r2ID && asInt(disp["correction_seq"]) == 1 && asString(disp["item_key"]) == "T-A",
		"处置坐标指明为 R2（更正序号1）中的 T-A", disp)
	r.check(asInt(asMap(taMap["result"])["returned_count"]) == 1, "R2 完成件数变为 1（记录记在 R2）")

	// T-C 仅 R1 有 => 路由回 R1，R1 完成。
	tc := r.call("POST", "/api/v1/boxes/BOX-S3/returns", map[string]any{
		"item_key": "T-C", "checker_id": "核对员-赵",
	}, "S3-BOX-TC")
	tcMap := decodeMap(tc.body)
	tcDisp := asMap(tcMap["disposition"])
	r.check(tc.status == 200 && asString(tcDisp["receipt_id"]) == r1ID && asInt(tcDisp["correction_seq"]) == 0,
		"箱级归还 T-C 路由到原版 R1（序号0）", tc.status, tcDisp)
	r1Final := decodeMap(r.call("GET", "/api/v1/receipts/"+r1ID, nil, "").body)
	r2Final := decodeMap(r.call("GET", "/api/v1/receipts/"+r2ID, nil, "").body)
	r.check(asInt(r1Final["returned_count"]) == 3 && asString(r1Final["status"]) == "complete", "R1 最终 3/3 完成")
	r.check(asInt(r2Final["returned_count"]) == 1 && len(asSlice(r2Final["return_records"])) == 1 &&
		asString(asMap(asSlice(r2Final["return_records"])[0])["item_key"]) == "T-A",
		"R2 只有自己名下的 T-A 一条归还记录，无跨单迁移", r2Final["return_records"])

	// 不存在的编号 => 404。
	nope := r.call("POST", "/api/v1/boxes/BOX-S3/returns", map[string]any{
		"item_key": "T-NOPE", "checker_id": "核对员-赵",
	}, "S3-BOX-NOPE")
	r.check(nope.status == 404 && errorCode(nope.body) == "ITEM_NOT_ON_ANY_RECEIPT",
		"任何凭条清单都没有的编号返回 404", nope.status, errorCode(nope.body))

	// 更正序号占用冲突。
	seqConflict := r.call("POST", "/api/v1/receipts", map[string]any{
		"box_id": "BOX-S3", "correction_of": r1ID, "correction_seq": 1, "manifest_revision": "LIST-1",
	}, "S3-R2-DUPSEQ")
	r.check(seqConflict.status == 409 && errorCode(seqConflict.body) == "CORRECTION_SEQ_EXISTS",
		"同一更正链上重复使用序号 1 => 409", seqConflict.status, errorCode(seqConflict.body))
}

// ---------- 需求 4：并发确认互斥 ----------

func (r *runner) concurrentConfirm() {
	r.section("需求4｜两个核对员同时确认不同清单：不允许都通过（乐观锁 + 版本校验）")

	r.call("POST", "/api/v1/boxes", map[string]any{"box_id": "BOX-S4", "name": "并发核对箱"}, "S4-BOX")
	r.call("POST", "/api/v1/boxes/BOX-S4/manifests", map[string]any{
		"revision": "CONC-V1", "effective_at": "2026-01-01T09:00:00+08:00",
		"items": []map[string]any{{"key": "P-1", "name": "件1"}, {"key": "P-2", "name": "件2"}},
	}, "S4-M1")
	r.call("POST", "/api/v1/boxes/BOX-S4/manifests", map[string]any{
		"revision": "CONC-V2", "effective_at": "2026-01-02T09:00:00+08:00",
		"items": []map[string]any{{"key": "P-1", "name": "件1"}, {"key": "P-2X", "name": "件2换新"}},
	}, "S4-M2")
	rcRes := r.call("POST", "/api/v1/receipts", map[string]any{
		"box_id": "BOX-S4", "manifest_revision": "CONC-V1",
	}, "S4-RC")
	rc := decodeMap(rcRes.body)
	rcID := asString(rc["id"])
	r.call("POST", fmt.Sprintf("/api/v1/receipts/%s/returns", rcID), map[string]any{
		"checker_id": "核对员-林", "items": []map[string]any{{"key": "P-1"}, {"key": "P-2"}},
	}, "S4-RET-ALL")
	rcBefore := decodeMap(r.call("GET", "/api/v1/receipts/"+rcID, nil, "").body)
	revBefore := asInt(rcBefore["rev"])

	// 场景一：甲按旧清单 CONC-V1 确认（正确），乙按新清单 CONC-V2 确认（错误清单），
	// 两人基于同一个 rev 同时发起。
	statuses := r.concurrentConfirms(fmt.Sprintf("/api/v1/receipts/%s/confirm", rcID), revBefore, []confirmSpec{
		{checker: "核对员-甲", rev: "CONC-V1", key: "S4-CONF-A"},
		{checker: "核对员-乙", rev: "CONC-V2", key: "S4-CONF-B"},
	})
	okN, conflictN := countStatus2xx(statuses)
	r.check(okN == 1 && conflictN == 1,
		fmt.Sprintf("不同清单并发确认结果 %v：恰好一个 200、一个 409", statuses), statuses)

	rcAfter := decodeMap(r.call("GET", "/api/v1/receipts/"+rcID, nil, "").body)
	conf := asMap(rcAfter["confirmation"])
	r.check(asString(conf["checker_id"]) == "核对员-甲" && asString(conf["checked_manifest_revision"]) == "CONC-V1",
		"唯一通过的是按凭条冻结清单 CONC-V1 核对的甲；按新清单确认的乙被拒", conf)
	r.check(asInt(rcAfter["rev"]) == revBefore+1, "确认提交后凭条 rev 只推进一次", revBefore, rcAfter["rev"])
	rcChain := r.call("GET", "/api/v1/chain?receipt_id="+rcID, nil, "")
	confirmEvents := 0
	for _, e := range asSlice(decodeMap(rcChain.body)["events"]) {
		if asString(asMap(e)["type"]) == "receipt_confirmed" {
			confirmEvents++
		}
	}
	r.check(confirmEvents == 1, "链上该凭条只有一条 receipt_confirmed 事件", confirmEvents)

	// 场景二：两个核对员都按正确清单、基于同一 rev 并发确认 => CAS 保证只有一个提交。
	rc2Res := r.call("POST", "/api/v1/receipts", map[string]any{
		"box_id": "BOX-S4", "manifest_revision": "CONC-V1",
	}, "S4-RC2")
	rc2ID := asString(decodeMap(rc2Res.body)["id"])
	r.call("POST", fmt.Sprintf("/api/v1/receipts/%s/returns", rc2ID), map[string]any{
		"checker_id": "核对员-林", "items": []map[string]any{{"key": "P-1"}, {"key": "P-2"}},
	}, "S4-RET-ALL2")
	rev2 := asInt(decodeMap(r.call("GET", "/api/v1/receipts/"+rc2ID, nil, "").body)["rev"])
	statuses2 := r.concurrentConfirms(fmt.Sprintf("/api/v1/receipts/%s/confirm", rc2ID), rev2, []confirmSpec{
		{checker: "核对员-丙", rev: "CONC-V1", key: "S4-CONF-C"},
		{checker: "核对员-丁", rev: "CONC-V1", key: "S4-CONF-D"},
	})
	ok2, c2 := countStatus2xx(statuses2)
	r.check(ok2 == 1 && c2 == 1,
		fmt.Sprintf("同清单同版本并发确认结果 %v：乐观锁 CAS 只放行一个", statuses2), statuses2)
	rc2After := decodeMap(r.call("GET", "/api/v1/receipts/"+rc2ID, nil, "").body)
	r.check(rc2After["confirmation"] != nil && asInt(rc2After["rev"]) == rev2+1,
		"第二份凭条也只有一个确认落库、rev 仅 +1")
}

// ---------- 需求 4：幂等签发重放 + 链总校验 ----------

func (r *runner) idempotencyAndChain() {
	r.section("需求4｜签发请求重发得原回应；同 key 异 body 被拒；变更链完整可校验")

	r.call("POST", "/api/v1/boxes", map[string]any{"box_id": "BOX-S6", "name": "幂等箱"}, "S6-BOX")
	r.call("POST", "/api/v1/boxes/BOX-S6/manifests", map[string]any{
		"revision": "IDEM-V1", "effective_at": "2026-01-01T09:00:00+08:00",
		"items": []map[string]any{{"key": "Q-1", "name": "量具Q"}},
	}, "S6-M1")

	issuePayload := map[string]any{
		"box_id": "BOX-S6", "course_id": "COURSE-IDEM", "manifest_revision": "IDEM-V1",
	}
	first := r.call("POST", "/api/v1/receipts", issuePayload, "S6-ISSUE-IDEM")
	r.check(first.status == 201, "首次签发成功", first.status, string(first.body))
	replay := r.callRaw("POST", "/api/v1/receipts", first.reqBody, "application/json", "S6-ISSUE-IDEM")
	r.check(replay.status == first.status && bytes.Equal(replay.body, first.body),
		"同一签发请求重发返回字节级相同的原回应（含同一凭条号）")
	list := r.call("GET", "/api/v1/receipts?box_id=BOX-S6", nil, "")
	r.check(asInt(decodeMap(list.body)["count"]) == 1, "重发没有创建第二份凭条", decodeMap(list.body)["count"])

	diff := r.call("POST", "/api/v1/receipts", map[string]any{
		"box_id": "BOX-S6", "course_id": "COURSE-DIFFERENT", "manifest_revision": "IDEM-V1",
	}, "S6-ISSUE-IDEM")
	r.check(diff.status == 409 && errorCode(diff.body) == "IDEMPOTENCY_KEY_REUSED",
		"同一幂等键搭配不同请求体 => 409 IDEMPOTENCY_KEY_REUSED", diff.status, errorCode(diff.body))

	verify := r.call("GET", "/api/v1/chain/verify", nil, "")
	vf := decodeMap(verify.body)
	r.check(verify.status == 200 && vf["valid"] == true && asInt(vf["event_count"]) > 20,
		fmt.Sprintf("全局哈希变更链校验通过（事件 %d 条）", asInt(vf["event_count"])), string(verify.body))

	chain := r.call("GET", "/api/v1/chain?limit=5", nil, "")
	last5 := asSlice(decodeMap(chain.body)["events"])
	r.check(len(last5) == 5, "变更链支持按条查询与 limit 分页", len(last5))
}
