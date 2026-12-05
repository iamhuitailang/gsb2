package store_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"relics/internal/domain"
	"relics/internal/store"
)

// 要求4：校验/冲突失败的请求绝不能写进事件日志，部件不能从树里丢失，
// 编号序列也不能因失败请求产生空洞。
func TestFailedRequestsDoNotTouchLogOrTree(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t0 := time.Date(2026, 12, 3, 9, 0, 0, 0, time.UTC)
	base, ev1, err := st.Register("B", "基座", domain.KindBase, false, t0, "")
	if err != nil {
		t.Fatal(err)
	}
	piece, ev2, err := st.Register("P", "片", domain.KindPiece, false, t0, "")
	if err != nil {
		t.Fatal(err)
	}
	ev3, err := st.Submit(domain.EventAttach, t0.Add(time.Minute), nil, "",
		domain.AttachPayload{ChildID: piece, ParentID: base, Pos: "1"})
	if err != nil {
		t.Fatal(err)
	}

	// 一系列必然失败的请求：冲突装配、拆不存在的节点、时间倒挂、环装配
	base2, _, err := st.Register("B2", "基座乙", domain.KindBase, false, t0.Add(2*time.Minute), "")
	if err != nil {
		t.Fatal(err)
	}
	failures := []func() error{
		func() error { // 片已在路径上，再装冲突
			_, e := st.Submit(domain.EventAttach, t0.Add(3*time.Minute), nil, "",
				domain.AttachPayload{ChildID: piece, ParentID: base2, Pos: "X"})
			return e
		},
		func() error { // 拆一个不存在的节点
			_, e := st.Submit(domain.EventDetach, t0.Add(4*time.Minute), nil, "",
				domain.DetachPayload{ChildID: "P999999"})
			return e
		},
		func() error { // 记录时间倒挂
			_, e := st.Submit(domain.EventDetach, t0.Add(-time.Hour), nil, "",
				domain.DetachPayload{ChildID: piece})
			return e
		},
	}
	for i, f := range failures {
		if err := f(); err == nil {
			t.Fatalf("第 %d 个失败用例应当报错", i)
		}
	}

	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	// 日志里只能有成功事件，编号连续无空洞
	raw, err := os.ReadFile(filepath.Join(dir, "events.log"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	wantIDs := []string{ev1, ev2, ev3.ID, "E000004"} // base2 是第 4 条
	if len(lines) != len(wantIDs) {
		t.Fatalf("失败请求污染了日志: got %d 行 want %d；内容=%s", len(lines), len(wantIDs), raw)
	}
	for i, line := range lines {
		if !strings.Contains(line, "\"id\":\""+wantIDs[i]+"\"") {
			t.Fatalf("日志第 %d 行编号异常: %s", i+1, line)
		}
	}

	// 重放后部件仍在唯一有效路径上，没有因失败请求丢失
	st2, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()
	path, err := st2.Path(piece, t0.Add(10*time.Minute), time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	if got := idsOf(path); eq(got, []string{base, piece}) != nil {
		t.Fatalf("失败请求后部件路径被破坏: %v", got)
	}

	// 下一条事件编号紧接其后，证明失败没吃掉编号、也没撞号
	next, err := st2.Submit(domain.EventRegister, t0.Add(5*time.Minute), nil, "",
		domain.RegisterPayload{NodeID: "P000099", Num: "P2", Kind: domain.KindPiece})
	if err != nil {
		t.Fatal(err)
	}
	if next.ID != "E000005" {
		t.Fatalf("失败请求后事件编号不连续: got %s want E000005", next.ID)
	}
}

// 补记后原始边与修正边有效区间重叠时，树视图不得把同一节点重复挂出。
func TestTreeDeduplicatesBitemporalVersions(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	t0 := time.Date(2026, 12, 3, 9, 0, 0, 0, time.UTC)
	base, _, _ := st.Register("B", "基座", domain.KindBase, false, t0, "")
	piece, _, _ := st.Register("P", "片", domain.KindPiece, false, t0, "")
	if _, err := st.Submit(domain.EventAttach, t0.Add(10*time.Minute), nil, "",
		domain.AttachPayload{ChildID: piece, ParentID: base, Pos: "1"}); err != nil {
		t.Fatal(err)
	}
	actual := t0.Add(2 * time.Hour)
	recorded := t0.Add(4 * time.Hour)
	if _, err := st.Submit(domain.EventBackfillDetach, recorded, &actual, "",
		domain.BackfillDetachPayload{ChildID: piece, ActualAt: actual}); err != nil {
		t.Fatal(err)
	}

	// 回查补记前、关系存续的时刻，片应只出现一次
	roots := st.Tree(t0.Add(30*time.Minute), time.Time{})
	count := 0
	var walk func(store.TreeNode)
	walk = func(tn store.TreeNode) {
		if tn.NodeID == piece {
			count++
		}
		for _, ch := range tn.Children {
			walk(ch)
		}
	}
	for _, r := range roots {
		walk(r)
	}
	if count != 1 {
		t.Fatalf("补记后树视图中该节点出现 %d 次，应为 1", count)
	}

	// 最新时刻片已游离，应作为独立根出现且不在基座下
	rootsNow := st.Tree(t0.Add(5*time.Hour), time.Time{})
	count = 0
	for _, r := range rootsNow {
		if r.NodeID == piece {
			count++
			if len(r.Children) != 0 {
				t.Fatal("游离片不应有子节点")
			}
		}
	}
	if count != 1 {
		t.Fatalf("游离片应作为唯一独立根出现，got %d", count)
	}
}

// 且各历史认知版本都可分别回查。
func TestRepeatedBackfillKeepsSingleOpenVersion(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	t0 := time.Date(2026, 12, 3, 9, 0, 0, 0, time.UTC)
	base, _, _ := st.Register("B", "基座", domain.KindBase, false, t0, "")
	piece, _, _ := st.Register("P", "片", domain.KindPiece, false, t0, "")
	if _, err := st.Submit(domain.EventAttach, t0.Add(10*time.Minute), nil, "",
		domain.AttachPayload{ChildID: piece, ParentID: base, Pos: "1"}); err != nil {
		t.Fatal(err)
	}
	// 第一次补记：实际 10:30 拆，12:00 录入
	actual1 := t0.Add(90 * time.Minute)
	rec1 := t0.Add(3 * time.Hour)
	if _, err := st.Submit(domain.EventBackfillDetach, rec1, &actual1, "",
		domain.BackfillDetachPayload{ChildID: piece, ActualAt: actual1}); err != nil {
		t.Fatal(err)
	}
	// 第二次补记：更正为实际 10:00 就拆了，14:00 录入
	actual2 := t0.Add(time.Hour)
	rec2 := t0.Add(5 * time.Hour)
	if _, err := st.Submit(domain.EventBackfillDetach, rec2, &actual2, "",
		domain.BackfillDetachPayload{ChildID: piece, ActualAt: actual2}); err != nil {
		t.Fatal(err)
	}

	view, err := st.Bitemporal(piece)
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Current) != 1 {
		t.Fatalf("两次补记后最新认知应只剩 1 条当前版本，got %d: %+v", len(view.Current), view.Current)
	}
	if len(view.Revised) != 2 {
		t.Fatalf("应有 2 条历史认知版本（原始 + 第一次补记），got %d", len(view.Revised))
	}
	// 当前版本的有效结束时间是第二次补记的 actual2
	if view.Current[0].ValidEnd == nil || !view.Current[0].ValidEnd.Equal(actual2) {
		t.Fatalf("当前版本有效结束时间应为第二次补记时间: %+v", view.Current[0].ValidEnd)
	}

	// 认知时点回查 9:45（早于两次补记的实际拆下时间 10:00/10:30）：
	// 无论哪种认知，此时关系都还成立，应能回溯到基座。
	qEarly := t0.Add(45 * time.Minute) // 9:45
	earlyOldest, _ := st.Path(piece, qEarly, rec1.Add(-time.Hour))
	if eq(idsOf(earlyOldest), []string{base, piece}) != nil {
		t.Fatalf("原始认知回查 9:45 应在路径上: %v", idsOf(earlyOldest))
	}
	earlyLatest, _ := st.Path(piece, qEarly, time.Time{})
	if eq(idsOf(earlyLatest), []string{base, piece}) != nil {
		t.Fatalf("最新认知回查 9:45 仍应在路径上: %v", idsOf(earlyLatest))
	}

	// 回查 10:45（晚于两次实际拆下时间）：
	// 原始认知（补记前）以为还装着；补记后的认知都认为已游离。
	qLate := t0.Add(105 * time.Minute) // 10:45
	lateOldest, _ := st.Path(piece, qLate, rec1.Add(-time.Hour))
	if eq(idsOf(lateOldest), []string{base, piece}) != nil {
		t.Fatalf("原始认知回查 10:45 应误以为还在路径上: %v", idsOf(lateOldest))
	}
	afterFirst, _ := st.Path(piece, qLate, rec1.Add(time.Minute))
	if eq(idsOf(afterFirst), []string{piece}) != nil {
		t.Fatalf("第一次补记后认知应为游离: %v", idsOf(afterFirst))
	}
	afterSecond, _ := st.Path(piece, qLate, time.Time{})
	if eq(idsOf(afterSecond), []string{piece}) != nil {
		t.Fatalf("第二次补记后认知应为游离: %v", idsOf(afterSecond))
	}
}

func TestMergeAtomicity(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	t0 := time.Date(2026, 12, 3, 9, 0, 0, 0, time.UTC)
	base, _, _ := st.Register("B", "基座", domain.KindBase, false, t0, "")
	p1, _, _ := st.Register("P1", "片1", domain.KindPiece, false, t0, "")
	p2, _, _ := st.Register("P2", "片2", domain.KindPiece, false, t0, "")
	// p1 先装到基座上（占用），p2 游离
	if _, err := st.Submit(domain.EventAttach, t0.Add(time.Minute), nil, "",
		domain.AttachPayload{ChildID: p1, ParentID: base, Pos: "1"}); err != nil {
		t.Fatal(err)
	}
	edgeCountBefore := len(st.Timeline(""))

	// 合并 p1（冲突）+ p2，应整体失败
	_, err = st.Submit(domain.EventMerge, t0.Add(2*time.Minute), nil, "", domain.MergePayload{
		ParentID: base,
		Items: []domain.MergeItem{
			{ChildID: p1, Pos: "A"},
			{ChildID: p2, Pos: "B"},
		},
	})
	if err == nil {
		t.Fatal("含冲突子项的合并应当失败")
	}
	if _, ok := err.(*store.ConflictError); !ok {
		t.Fatalf("应返回冲突错误，got %T: %v", err, err)
	}
	// 没有任何新事件落盘
	if got := len(st.Timeline("")); got != edgeCountBefore {
		t.Fatalf("失败的合并不应产生事件: before %d after %d", edgeCountBefore, got)
	}
	// p2 仍游离、p1 路径不变
	p2Path, _ := st.Path(p2, t0.Add(3*time.Minute), time.Time{})
	if eq(idsOf(p2Path), []string{p2}) != nil {
		t.Fatalf("失败合并不应改动 p2: %v", idsOf(p2Path))
	}
	p1Path, _ := st.Path(p1, t0.Add(3*time.Minute), time.Time{})
	if eq(idsOf(p1Path), []string{base, p1}) != nil {
		t.Fatalf("失败合并不应改动 p1: %v", idsOf(p1Path))
	}
}
