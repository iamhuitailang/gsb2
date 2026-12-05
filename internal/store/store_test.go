package store_test

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"relics/internal/domain"
	"relics/internal/store"
)

func at(h, m int) time.Time {
	return time.Date(2026, 12, 2, h, m, 0, 0, time.UTC)
}

func ptr(t time.Time) *time.Time { return &t }

func mustSubmit(t *testing.T, st *store.Store, evType string, rec time.Time, valid *time.Time, note string, p any) string {
	t.Helper()
	ev, err := st.Submit(evType, rec, valid, note, p)
	if err != nil {
		t.Fatalf("提交 %s 失败: %v", evType, err)
	}
	return ev.ID
}

// 三层固定样例 + 拆半组并到另一基座 + 重启一致性，端到端走事件日志。
func TestSplitHalfGroupMoveBaseAndRestart(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")

	st, err := store.Open(dir)
	if err != nil {
		t.Fatalf("打开存储: %v", err)
	}

	// 第一层：两个基座
	register := func(num, name string, kind domain.Kind, sample bool) string {
		nodeID, _, err := st.Register(num, name, kind, sample, at(9, 0), "")
		if err != nil {
			t.Fatalf("登记失败: %v", err)
		}
		return nodeID
	}
	baseA := register("BASE-A", "基座甲", domain.KindBase, false)
	baseB := register("BASE-B", "基座乙", domain.KindBase, false)
	// 第二层：两个半组
	gL := register("G-L", "左半组", domain.KindGroup, false)
	gR := register("G-R", "右半组", domain.KindGroup, false)
	// 第三层：四片，其中两片重号
	p1 := register("片-1", "兽首片", domain.KindPiece, false)
	p2 := register("片-2", "云纹片", domain.KindPiece, false)
	p3 := register("片-9", "重号片甲", domain.KindPiece, false)
	p4 := register("片-9", "重号片乙", domain.KindPiece, false)

	attach := func(child, parent, pos, pair string, when time.Time) {
		mustSubmit(t, st, domain.EventAttach, when, &when, "", domain.AttachPayload{
			ChildID: child, ParentID: parent, Pos: pos, PairWith: pair,
		})
	}
	attach(gL, baseA, "L", "", at(9, 10))
	attach(gR, baseA, "R", "", at(9, 10))
	attach(p1, gL, "L-1", "", at(9, 20))
	attach(p2, gL, "L-2", "", at(9, 20))
	attach(p3, gR, "R-1", p4, at(9, 20))
	attach(p4, gR, "R-2", p3, at(9, 20))

	// 拆半组：先把右半组整组从基座甲拆下（组下两片随之脱离）
	mustSubmit(t, st, domain.EventDetach, at(10, 0), ptr(at(10, 0)), "右半组整体拆修",
		domain.DetachPayload{ChildID: gR})

	// 并到另一基座：整组（含两片）装到基座乙
	mustSubmit(t, st, domain.EventAttach, at(11, 0), ptr(at(11, 0)), "右半组改配基座乙",
		domain.AttachPayload{ChildID: gR, ParentID: baseB, Pos: "R"})

	// 回查旧件：旧时刻重号片仍能回到原位置（基座甲→右半组→片）
	for _, pid := range []string{p3, p4} {
		path, err := st.Path(pid, at(9, 30), time.Time{})
		if err != nil {
			t.Fatalf("回查旧件路径: %v", err)
		}
		got := idsOf(path)
		want := []string{baseA, gR, pid}
		if eq(got, want) != nil {
			t.Fatalf("旧件回查未到原位置: got %v want %v", got, want)
		}
		// 新时刻路径指向基座乙
		pathNow, err := st.Path(pid, at(11, 30), time.Time{})
		if err != nil {
			t.Fatalf("查新路径: %v", err)
		}
		gotNow := idsOf(pathNow)
		if eq(gotNow, []string{baseB, gR, pid}) != nil {
			t.Fatalf("迁移后路径错误: got %v", gotNow)
		}
	}

	// 重启前记录关键事实
	eventsBefore := st.Timeline("")
	treeBefore := st.Tree(at(11, 30), time.Time{})
	pathP1Before, _ := st.Path(p1, at(11, 30), time.Time{})
	dupesBefore := st.FindByNum("片-9")
	if len(dupesBefore) != 2 {
		t.Fatalf("重号双方应都可查，got %d", len(dupesBefore))
	}
	if err := st.Close(); err != nil {
		t.Fatalf("关闭存储: %v", err)
	}

	// 确认日志文件确实落盘
	if fi, err := os.Stat(filepath.Join(dir, "events.log")); err != nil || fi.Size() == 0 {
		t.Fatalf("事件日志未落盘: %v", err)
	}

	// ---- 重启：重新打开同一目录，从日志重放 ----
	st2, err := store.Open(dir)
	if err != nil {
		t.Fatalf("重开存储: %v", err)
	}
	defer st2.Close()

	// 1) 事件编号保持：时间线逐条一致
	eventsAfter := st2.Timeline("")
	if len(eventsAfter) != len(eventsBefore) {
		t.Fatalf("重启后事件数变化: before %d after %d", len(eventsBefore), len(eventsAfter))
	}
	for i := range eventsBefore {
		if eventsBefore[i].EventID != eventsAfter[i].EventID ||
			eventsBefore[i].Type != eventsAfter[i].Type ||
			!eventsBefore[i].RecordedAt.Equal(eventsAfter[i].RecordedAt) {
			t.Fatalf("第 %d 条事件重启后不一致: %+v vs %+v", i, eventsBefore[i], eventsAfter[i])
		}
	}

	// 2) 查询保持：旧件回查仍到原位置
	for _, pid := range []string{p3, p4} {
		path, err := st2.Path(pid, at(9, 30), time.Time{})
		if err != nil {
			t.Fatalf("重启后回查: %v", err)
		}
		if eq(idsOf(path), []string{baseA, gR, pid}) != nil {
			t.Fatalf("重启后旧件位置丢失: %v", idsOf(path))
		}
		pathNow, _ := st2.Path(pid, at(11, 30), time.Time{})
		if eq(idsOf(pathNow), []string{baseB, gR, pid}) != nil {
			t.Fatalf("重启后新位置丢失: %v", idsOf(pathNow))
		}
	}
	pathP1After, _ := st2.Path(p1, at(11, 30), time.Time{})
	if eq(idsOf(pathP1After), idsOf(pathP1Before)) != nil {
		t.Fatalf("重启后未迁移部件路径变化")
	}

	// 3) 树结构保持
	treeAfter := st2.Tree(at(11, 30), time.Time{})
	if countNodes(treeAfter) != countNodes(treeBefore) {
		t.Fatalf("重启后树节点数变化: before %d after %d",
			countNodes(treeBefore), countNodes(treeAfter))
	}

	// 4) 重号原编号保持
	dupesAfter := st2.FindByNum("片-9")
	if len(dupesAfter) != 2 {
		t.Fatalf("重启后重号查询失败: got %d", len(dupesAfter))
	}
	for _, n := range dupesAfter {
		if n.Num != "片-9" {
			t.Fatalf("重启后原编号被改写: %v", n)
		}
	}

	// 5) 重启后新事件编号继续递增，不与历史编号撞号。
	// 历史事件：8 次登记 + 6 次装配 + 1 拆 + 1 合 = 16 条，下一条应为 E000017。
	ev := mustSubmit(t, st2, domain.EventRegister, at(12, 0), nil, "重启后新登记",
		domain.RegisterPayload{Num: "片-10", Name: "新增片", Kind: domain.KindPiece, NodeID: "P000099"})
	if ev != "E000017" {
		t.Fatalf("重启后事件编号未正确续号: got %s want E000017", ev)
	}
	// 直接走 Register 的编号也应继续递增
	nodeID, ev2, err := st2.Register("片-11", "再增片", domain.KindPiece, false, at(12, 1), "")
	if err != nil {
		t.Fatalf("重启后登记失败: %v", err)
	}
	if ev2 != "E000018" || nodeID == "" {
		t.Fatalf("重启后 Register 续号错误: node=%s event=%s", nodeID, ev2)
	}
}

// 重启后再补记，双时间轴版本仍可分别回查。
func TestRestartThenBackfill(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	base, _, err := st.Register("B", "基座", domain.KindBase, false, at(9, 0), "")
	if err != nil {
		t.Fatal(err)
	}
	piece, _, err := st.Register("P", "片", domain.KindPiece, false, at(9, 0), "")
	if err != nil {
		t.Fatal(err)
	}
	attachAt := at(9, 10)
	mustSubmit(t, st, domain.EventAttach, attachAt, &attachAt, "",
		domain.AttachPayload{ChildID: piece, ParentID: base, Pos: "1"})
	_ = st.Close()

	st2, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()
	mustSubmit(t, st2, domain.EventBackfillDetach, at(12, 0), ptr(at(10, 30)), "补记提前拆下",
		domain.BackfillDetachPayload{ChildID: piece, ActualAt: at(10, 30)})

	// 补记前认知：11:00 仍在基座上
	old, err := st2.Path(piece, at(11, 0), at(11, 30))
	if err != nil {
		t.Fatal(err)
	}
	if eq(idsOf(old), []string{base, piece}) != nil {
		t.Fatalf("补记前认知错误: %v", idsOf(old))
	}
	// 补记后认知：11:00 已游离
	newPath, err := st2.Path(piece, at(11, 0), time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	if eq(idsOf(newPath), []string{piece}) != nil {
		t.Fatalf("补记后认知错误: %v", idsOf(newPath))
	}
}

func idsOf(p []store.PathNode) []string {
	out := make([]string, len(p))
	for i, n := range p {
		out[i] = n.NodeID
	}
	return out
}

func eq(a, b []string) error {
	if len(a) != len(b) {
		return &store.ValidationError{Message: "长度不同"}
	}
	for i := range a {
		if a[i] != b[i] {
			return &store.ValidationError{Message: "元素不同"}
		}
	}
	return nil
}

func countNodes(roots []store.TreeNode) int {
	n := 0
	var walk func(store.TreeNode)
	walk = func(tn store.TreeNode) {
		n++
		for _, ch := range tn.Children {
			walk(ch)
		}
	}
	for _, r := range roots {
		walk(r)
	}
	return n
}
