package main

import (
	"fmt"
	"sync"
	"testing"
)

func f64(v float64) *float64 { return &v }

func newTestStore(t *testing.T) *Store {
	t.Helper()
	s := NewStore()
	if _, err := s.CreateExperiment("EXP-1", "mg/L", f64(0)); err != nil {
		t.Fatal(err)
	}
	return s
}

func mustUpload(t *testing.T, s *Store, expID string, entries ...Entry) []EntryResult {
	t.Helper()
	res, err := s.Upload(expID, entries)
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range res {
		if r.Status == "error" {
			t.Fatalf("entry %s: %s", r.EntryID, r.Error)
		}
	}
	return res
}

// 需求 5 的例子：小于 2（开上界）与实测 3，约定下限 0，
// 总量应落在 [3, 5)，达不到 5；排除未知点后统计范围应变窄。
func TestExampleBelowLimitPlusExact(t *testing.T) {
	s := newTestStore(t)
	mustUpload(t, s, "EXP-1",
		Entry{EntryID: "e1", Point: "Pb", Kind: KindUpper, Value: 2, Open: true, Unit: "mg/L"},
		Entry{EntryID: "e2", Point: "Cd", Kind: KindExact, Value: 3, Unit: "mg/L"},
		Entry{EntryID: "e3", Point: "Hg", Kind: KindUnknown},
	)

	res, err := s.Total("EXP-1", TotalQuery{Points: []string{"Pb", "Cd", "Hg"}})
	if err != nil {
		t.Fatal(err)
	}
	// Hg 未知且实验无上限约定 → 上侧无界；下界 = 0 + 3 + 0 = 3
	if !res.Lower.Bounded || res.Lower.Val() != 3 || res.Lower.Open {
		t.Fatalf("lower: %+v", res.Lower)
	}
	if res.Upper.Bounded {
		t.Fatalf("upper should be unbounded with unknown point included: %+v", res.Upper)
	}

	// 排除未知点后：总量 [3, 5)，上界开（达不到 5）
	res, err = s.Total("EXP-1", TotalQuery{Points: []string{"Pb", "Cd", "Hg"}, ExcludeUnknown: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.ExcludedUnknownPoints) != 1 || res.ExcludedUnknownPoints[0] != "Hg" {
		t.Fatalf("excluded: %v", res.ExcludedUnknownPoints)
	}
	if !res.Upper.Bounded || res.Upper.Val() != 5 || !res.Upper.Open {
		t.Fatalf("upper should be 5, open: %+v", res.Upper)
	}
	if res.Lower.Val() != 3 || res.Lower.Open {
		t.Fatalf("lower should be 3, closed: %+v", res.Lower)
	}
	// 边界组成可追溯到原项
	if len(res.Upper.ComposedOf) != 2 {
		t.Fatalf("upper composed of %d items, want 2", len(res.Upper.ComposedOf))
	}
}

// 未测点位与显式 unknown 一样参与统计（下界按约定取 0），排除后范围变化可见。
func TestUnmeasuredPointIsUnknown(t *testing.T) {
	s := newTestStore(t)
	mustUpload(t, s, "EXP-1",
		Entry{EntryID: "e1", Point: "Cd", Kind: KindExact, Value: 3, Unit: "mg/L"},
	)
	res, err := s.Total("EXP-1", TotalQuery{Points: []string{"Cd", "As"}})
	if err != nil {
		t.Fatal(err)
	}
	if res.Upper.Bounded {
		t.Fatal("unmeasured point should make upper unbounded")
	}
	res, err = s.Total("EXP-1", TotalQuery{Points: []string{"Cd", "As"}, ExcludeUnknown: true})
	if err != nil {
		t.Fatal(err)
	}
	if res.Upper.Val() != 3 || len(res.ExcludedUnknownPoints) != 1 {
		t.Fatalf("after exclusion: %+v", res)
	}
}

// 需求 3：补进更精确的数据只收窄可知范围。
func TestRefinementOnlyNarrows(t *testing.T) {
	s := newTestStore(t)
	mustUpload(t, s, "EXP-1",
		Entry{EntryID: "e1", Point: "Pb", Kind: KindUpper, Value: 2, Open: true, Unit: "mg/L"},
	)
	res := mustUpload(t, s, "EXP-1",
		Entry{EntryID: "e2", Point: "Pb", Kind: KindUpper, Value: 1.5, Open: true, Unit: "mg/L"},
	)
	if res[0].Status != "created" {
		t.Fatalf("refinement should be accepted, got %s", res[0].Status)
	}
	total, _ := s.Total("EXP-1", TotalQuery{Points: []string{"Pb"}})
	if total.Upper.Val() != 1.5 || !total.Upper.Open {
		t.Fatalf("upper should narrow to 1.5 (open): %+v", total.Upper)
	}
	// 确值落进已知范围也合法：(-Inf,1.5) ∩ [1,1] = [1,1]
	mustUpload(t, s, "EXP-1",
		Entry{EntryID: "e3", Point: "Pb", Kind: KindExact, Value: 1, Unit: "mg/L"},
	)
	total, _ = s.Total("EXP-1", TotalQuery{Points: []string{"Pb"}})
	if total.Lower.Val() != 1 || total.Upper.Val() != 1 {
		t.Fatalf("should narrow to exact 1: %+v", total)
	}
}

// 需求 3：新旧范围互不相交 → 两条来源都列在冲突单里，只能人工撤掉或另记。
func TestDisjointConflictAndRetract(t *testing.T) {
	s := newTestStore(t)
	mustUpload(t, s, "EXP-1",
		Entry{EntryID: "e1", Point: "Pb", Kind: KindExact, Value: 3, Unit: "mg/L"},
	)
	res := mustUpload(t, s, "EXP-1",
		Entry{EntryID: "e2", Point: "Pb", Kind: KindExact, Value: 10, Unit: "mg/L"},
	)
	if res[0].Status != "held" || res[0].ConflictID == "" {
		t.Fatalf("expected held conflict, got %+v", res[0])
	}
	cid := res[0].ConflictID

	// 冲突未了结前，汇总仍按旧记录算，且提示有未决冲突
	total, _ := s.Total("EXP-1", TotalQuery{Points: []string{"Pb"}})
	if total.Lower.Val() != 3 || total.Upper.Val() != 3 {
		t.Fatalf("held observation must not affect totals: %+v", total)
	}
	if len(total.PendingConflicts) != 1 || total.PendingConflicts[0] != cid {
		t.Fatalf("pending conflicts: %v", total.PendingConflicts)
	}

	// 冲突单里两条来源都在
	cs, _ := s.ListConflicts("EXP-1")
	if len(cs) != 1 || len(cs[0].SourceObservationIDs) != 1 || cs[0].HeldObservationID == "" {
		t.Fatalf("conflict should list both sources: %+v", cs[0])
	}

	// 撤掉旧记录 → 挂起的新记录激活，总量变为 10
	if _, err := s.ResolveConflict(cid, "retract", cs[0].SourceObservationIDs[0], ""); err != nil {
		t.Fatal(err)
	}
	total, _ = s.Total("EXP-1", TotalQuery{Points: []string{"Pb"}})
	if total.Lower.Val() != 10 || total.Upper.Val() != 10 || len(total.PendingConflicts) != 0 {
		t.Fatalf("after retract: %+v", total)
	}
}

// 需求 3：互不相交时也可以选择「另记」到独立序列，两条来源都保留。
func TestDisjointConflictRecordedSeparately(t *testing.T) {
	s := newTestStore(t)
	mustUpload(t, s, "EXP-1",
		Entry{EntryID: "e1", Point: "Pb", Kind: KindExact, Value: 3, Unit: "mg/L"},
	)
	res := mustUpload(t, s, "EXP-1",
		Entry{EntryID: "e2", Point: "Pb", Kind: KindExact, Value: 10, Unit: "mg/L"},
	)
	cid := res[0].ConflictID
	if _, err := s.ResolveConflict(cid, "separate", "", "retest"); err != nil {
		t.Fatal(err)
	}
	main, _ := s.Total("EXP-1", TotalQuery{Points: []string{"Pb"}})
	if main.Lower.Val() != 3 || main.Upper.Val() != 3 {
		t.Fatalf("main series should stay 3: %+v", main)
	}
	alt, _ := s.Total("EXP-1", TotalQuery{Points: []string{"Pb"}, Series: "retest"})
	if alt.Lower.Val() != 10 || alt.Upper.Val() != 10 {
		t.Fatalf("retest series should be 10: %+v", alt)
	}
}

// 需求 4：重复上传（同一 entry_id）幂等，不重复计数。
func TestDuplicateUploadIdempotent(t *testing.T) {
	s := newTestStore(t)
	e := Entry{EntryID: "e1", Point: "Cd", Kind: KindExact, Value: 3, Unit: "mg/L"}
	first := mustUpload(t, s, "EXP-1", e)
	second := mustUpload(t, s, "EXP-1", e)
	if first[0].Status != "created" || second[0].Status != "duplicate" {
		t.Fatalf("statuses: %s, %s", first[0].Status, second[0].Status)
	}
	if second[0].ObservationID != first[0].ObservationID {
		t.Fatal("duplicate should reference the original observation")
	}
	total, _ := s.Total("EXP-1", TotalQuery{Points: []string{"Cd"}})
	if total.Upper.Val() != 3 {
		t.Fatalf("duplicate upload must not double-count: %+v", total.Upper)
	}
}

// 需求 4：并发补录。多 goroutine 同时上传不同点位与重复条目，
// 结果应确定：唯一条目各计一次，重复条目只建一条。
func TestConcurrentUploads(t *testing.T) {
	s := newTestStore(t)
	const workers = 32
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			entries := []Entry{
				{EntryID: fmt.Sprintf("pt-%d", i), Point: fmt.Sprintf("P%d", i), Kind: KindExact, Value: float64(i + 1), Unit: "mg/L"},
				{EntryID: "shared", Point: "Shared", Kind: KindExact, Value: 100, Unit: "mg/L"},
			}
			if _, err := s.Upload("EXP-1", entries); err != nil {
				t.Error(err)
			}
		}(i)
	}
	wg.Wait()

	points := []string{"Shared"}
	want := 100.0
	for i := 0; i < workers; i++ {
		points = append(points, fmt.Sprintf("P%d", i))
		want += float64(i + 1)
	}
	total, err := s.Total("EXP-1", TotalQuery{Points: points})
	if err != nil {
		t.Fatal(err)
	}
	if total.Lower.Val() != want || total.Upper.Val() != want {
		t.Fatalf("total = [%v, %v], want %v", total.Lower.Val(), total.Upper.Val(), want)
	}
	// shared 条目只应创建一次
	created := 0
	s.mu.Lock()
	for _, o := range s.experiments["EXP-1"].obs {
		if o.EntryID == "shared" {
			created++
		}
	}
	s.mu.Unlock()
	if created != 1 {
		t.Fatalf("shared entry created %d times, want 1", created)
	}
}

// 需求 4：跨版本读取。签发报告后继续补录，旧报告仍按签发时的记录重算。
func TestReportRecomputedAsOfIssuance(t *testing.T) {
	s := newTestStore(t)
	mustUpload(t, s, "EXP-1",
		Entry{EntryID: "e1", Point: "Pb", Kind: KindUpper, Value: 2, Open: true, Unit: "mg/L"},
		Entry{EntryID: "e2", Point: "Cd", Kind: KindExact, Value: 3, Unit: "mg/L"},
	)
	rep, err := s.IssueReport("EXP-1", TotalQuery{Points: []string{"Pb", "Cd"}})
	if err != nil {
		t.Fatal(err)
	}
	if rep.Result.Upper.Val() != 5 || !rep.Result.Upper.Open {
		t.Fatalf("report at issuance: %+v", rep.Result.Upper)
	}

	// 签发后补录更精确的数据并撤回一条旧记录
	res := mustUpload(t, s, "EXP-1",
		Entry{EntryID: "e3", Point: "Cd", Kind: KindExact, Value: 8, Unit: "mg/L"},
	)
	if _, err := s.ResolveConflict(res[0].ConflictID, "retract", "obs-2", ""); err != nil {
		t.Fatal(err)
	}

	// 当前汇总已变
	cur, _ := s.Total("EXP-1", TotalQuery{Points: []string{"Pb", "Cd"}})
	if cur.Upper.Val() != 10 {
		t.Fatalf("current total should be 10, got %+v", cur.Upper)
	}
	// 旧报告重算仍得签发时的 [3, 5)
	got, recomputed, err := s.GetReport(rep.ID)
	if err != nil {
		t.Fatal(err)
	}
	if recomputed.Upper.Val() != 5 || !recomputed.Upper.Open {
		t.Fatalf("recomputed should match issuance: %+v", recomputed.Upper)
	}
	if !totalResultsEqual(got.Result, recomputed) {
		t.Fatal("snapshot and recomputation diverged")
	}
}

// 单位换算：上传 ug/L，实验单位 mg/L，查询再换回 ug/L。
func TestUnitConversion(t *testing.T) {
	s := newTestStore(t)
	mustUpload(t, s, "EXP-1",
		Entry{EntryID: "e1", Point: "Pb", Kind: KindExact, Value: 1500, Unit: "ug/L"},
	)
	res, err := s.Total("EXP-1", TotalQuery{Points: []string{"Pb"}})
	if err != nil {
		t.Fatal(err)
	}
	if res.Upper.Val() != 1.5 {
		t.Fatalf("want 1.5 mg/L, got %v", res.Upper.Val())
	}
	res, err = s.Total("EXP-1", TotalQuery{Points: []string{"Pb"}, Unit: "ug/L"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Upper.Val() != 1500 {
		t.Fatalf("want 1500 ug/L, got %v", res.Upper.Val())
	}
	// 维度不同的单位必须报错，不能混加
	bad := mustUploadExpectError(t, s, "EXP-1",
		Entry{EntryID: "e2", Point: "W", Kind: KindExact, Value: 1, Unit: "kg"},
	)
	if bad == "" {
		t.Fatal("dimension mismatch should be rejected")
	}
}

func mustUploadExpectError(t *testing.T, s *Store, expID string, entries ...Entry) string {
	t.Helper()
	res, err := s.Upload(expID, entries)
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range res {
		if r.Status == "error" {
			return r.Error
		}
	}
	return ""
}
