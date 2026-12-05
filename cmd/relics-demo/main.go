// relics-demo 用一个三层固定样例端到端演示服务能力，并在结尾真实重启一次进程内存储：
//
//	基座甲（BASE-A）
//	├── 左半组 G-1：云纹片(甲-3)、样品片(丙-2)
//	└── 右半组 G-2：两片重号「乙-7」（兽面片左出/右出）
//	基座乙（BASE-B）
//
// 演示流程对应需求：
//  1. 三层组装、编号位置、成对记录、样品分拆
//  2. 重号部件合并不改原编号
//  3. 补记提前拆下，双时间轴分别回查
//  4. 并发同片装配的冲突路径
//  5. 拆半组并到另一基座、旧件回查原位置、重启后编号与查询保持
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"relics/internal/domain"
	"relics/internal/store"
)

func main() {
	dir := flag.String("data", "", "数据目录（默认使用临时目录）")
	flag.Parse()
	if *dir == "" {
		*dir = filepath.Join(os.TempDir(), "relics-demo")
		_ = os.RemoveAll(*dir)
	}
	if err := os.MkdirAll(*dir, 0o755); err != nil {
		fail(err)
	}

	step("初始化存储并搭建三层固定样例")
	st, err := store.Open(*dir)
	if err != nil {
		fail(err)
	}
	t0 := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)

	reg := func(num, name string, kind domain.Kind) string {
		id, ev, err := st.Register(num, name, kind, false, t0, "")
		ok(err)
		fmt.Printf("  登记 %-8s 原编号=%-6s 名称=%s（事件 %s）\n", id, num, name, ev)
		return id
	}
	baseA := reg("BASE-A", "基座甲", domain.KindBase)
	baseB := reg("BASE-B", "基座乙", domain.KindBase)
	gL := reg("G-1", "左半组", domain.KindGroup)
	gR := reg("G-2", "右半组", domain.KindGroup)
	pA := reg("甲-3", "云纹片", domain.KindPiece)
	pB1 := reg("乙-7", "兽面片（左出）", domain.KindPiece)
	pB2 := reg("乙-7", "兽面片（右出）", domain.KindPiece)
	pC := reg("丙-2", "样品片", domain.KindPiece)

	attach := func(child, parent, pos, pair string, at time.Time, note string) {
		ev, err := st.Submit(domain.EventAttach, at, &at, note, domain.AttachPayload{
			ChildID: child, ParentID: parent, Pos: pos, PairWith: pair,
		})
		ok(err)
		fmt.Printf("  装配 事件 %-8s %s → %s 位置=%s %s\n", ev.ID, child, parent, pos, note)
	}
	attach(gL, baseA, "L", "", t0, "左半组上基座甲")
	attach(gR, baseA, "R", "", t0, "右半组上基座甲")
	attach(pA, gL, "L-1", "", t0.Add(10*time.Minute), "")
	attach(pB1, gR, "R-1", pB2, t0.Add(10*time.Minute), "成对组装")
	attach(pB2, gR, "R-2", pB1, t0.Add(10*time.Minute), "成对组装")
	attach(pC, gL, "L-2", "", t0.Add(10*time.Minute), "")

	step("要求3：补记样品片其实 10:30 就拆了（13:00 才录入），并标记为分样")
	// 此时 pC 尚未做过常规拆下，系统当前认知仍认为它装在左半组上
	actual := t0.Add(90 * time.Minute)
	recorded := t0.Add(4 * time.Hour)
	bf, err := st.Submit(domain.EventBackfillDetach, recorded, &actual, "修复日志补记：丙-2 上午已取下送检",
		domain.BackfillDetachPayload{ChildID: pC, ActualAt: actual, AsSample: true})
	ok(err)
	fmt.Printf("  补记事件 %s（含样品标记）\n", bf.ID)
	showPath(st, pC, t0.Add(2*time.Hour), recorded.Add(-time.Hour), "  用补记前认知(12:00)回查 11:00")
	showPath(st, pC, t0.Add(2*time.Hour), time.Time{}, "  用补记后最新认知回查 11:00")
	view, _ := st.Bitemporal(pC)
	sample, _ := st.IsSample(pC)
	fmt.Printf("  双时间轴版本：当前 %d 条 / 历史修正 %d 条；样品标记=%v\n",
		len(view.Current), len(view.Revised), sample)

	step("要求1：云纹片临时分样，旧时刻仍能回溯到原基座位置")
	d1 := t0.Add(5 * time.Hour)
	_, err = st.Submit(domain.EventDetach, d1, &d1, "云纹片分样送检", domain.DetachPayload{
		ChildID: pA, AsSample: true,
	})
	ok(err)
	showPath(st, pA, t0.Add(30*time.Minute), time.Time{}, "  云纹片拆下前(09:30)路径")
	showPath(st, pA, d1.Add(time.Hour), time.Time{}, "  云纹片拆下后路径（游离样品）")

	step("要求2：两片重号「乙-7」合并，原编号双方可查、不生成新唯一号")
	d2 := t0.Add(6 * time.Hour)
	for _, id := range []string{pB1, pB2} {
		_, err = st.Submit(domain.EventDetach, d2, &d2, "待合并", domain.DetachPayload{ChildID: id})
		ok(err)
	}
	mergeEv, err := st.Submit(domain.EventMerge, d2.Add(30*time.Minute), &d2, "重号乙-7成对合并", domain.MergePayload{
		ParentID: gL,
		Items: []domain.MergeItem{
			{ChildID: pB1, Pos: "L-3", PairWith: pB2},
			{ChildID: pB2, Pos: "L-4", PairWith: pB1},
		},
	})
	ok(err)
	fmt.Printf("  合并事件 %s：两节点 num 均保持「乙-7」，按原编号可查到 %d 个节点\n",
		mergeEv.ID, len(st.FindByNum("乙-7")))

	step("要求5（上）：整组拆下右半组，并到另一基座乙")
	d3 := t0.Add(8 * time.Hour)
	_, err = st.Submit(domain.EventDetach, d3, &d3, "右半组整体拆修", domain.DetachPayload{ChildID: gR})
	ok(err)
	_, err = st.Submit(domain.EventAttach, d3.Add(time.Hour), &d3, "右半组改配基座乙",
		domain.AttachPayload{ChildID: gR, ParentID: baseB, Pos: "R"})
	ok(err)
	// 右半组此刻已无片子（重号片已合并走），直接回查右半组本身在迁移前后的位置
	showPath(st, gR, t0.Add(30*time.Minute), time.Time{}, "  右半组旧时刻(09:30)路径→原基座甲")
	showPath(st, gR, d3.Add(2*time.Hour), time.Time{}, "  右半组新时刻路径→基座乙")

	step("要求4：并发把云纹片装到两个基座（串行化提交，一成一败）")
	// 云纹片在要求1中已作为样品拆下，当前是游离节点，两个并发装配抢同一片
	type outcome struct {
		name string
		err  error
	}
	ch := make(chan outcome, 2)
	concurrencyBase := d3.Add(3 * time.Hour)
	// 虚拟单调时钟：并发提交时按实际拿锁顺序取递增时间戳，
	// 模拟生产里服务端给每个请求打单调 recorded_at 的行为。
	var clockMu sync.Mutex
	clock := concurrencyBase
	nextClock := func() time.Time {
		clockMu.Lock()
		clock = clock.Add(time.Second)
		t := clock
		clockMu.Unlock()
		return t
	}
	try := func(name, base string) {
		at := nextClock()
		_, e := st.Submit(domain.EventAttach, at, &at, "并发装配",
			domain.AttachPayload{ChildID: pA, ParentID: base, Pos: "X"})
		ch <- outcome{name, e}
	}
	go try("装到基座甲", baseA)
	go try("装到基座乙", baseB)
	for i := 0; i < 2; i++ {
		o := <-ch
		if ce, ok := o.err.(*store.ConflictError); ok {
			fmt.Printf("  %s：冲突失败，冲突现有路径=%s\n", o.name, pathIDs(ce.ConflictPath))
		} else if o.err != nil {
			fmt.Printf("  %s：其他错误 %v\n", o.name, o.err)
		} else {
			fmt.Printf("  %s：成功\n", o.name)
		}
	}
	// 无论成败，部件仍可查到唯一有效路径
	showPath(st, pA, concurrencyBase.Add(time.Minute), time.Time{}, "  云纹片当前唯一有效路径")

	step("要求5（下）：关闭并重新打开存储（模拟进程重启），从事件日志重放")
	ok(st.Close())
	st2, err := store.Open(*dir)
	ok(err)
	defer st2.Close()
	before := len(st.Timeline(""))
	after := len(st2.Timeline(""))
	fmt.Printf("  重启前事件 %d 条，重放后 %d 条\n", before, after)
	showPath(st2, gR, t0.Add(30*time.Minute), time.Time{}, "  重启后右半组旧位置仍可回查")
	showPath(st2, gR, d3.Add(2*time.Hour), time.Time{}, "  重启后右半组新位置保持")
	dupes := st2.FindByNum("乙-7")
	fmt.Printf("  重启后重号「乙-7」仍可查到 %d 个节点，原编号未被改写\n", len(dupes))
	next, _, err := st2.Register("丁-1", "重启后新片", domain.KindPiece, false, concurrencyBase.Add(2*time.Hour), "")
	ok(err)
	fmt.Printf("  重启后新登记节点 %s，事件编号继续递增不撞号\n", next)

	step("当前整棵组装森林（最新认知）")
	roots := st2.Tree(concurrencyBase.Add(3*time.Hour), time.Time{})
	printTree(roots, "")
	fmt.Println("\n演示完成。事件日志位于：" + filepath.Join(*dir, "events.log"))
}

func step(title string) {
	fmt.Printf("\n=== %s ===\n", title)
}

func showPath(st *store.Store, id string, at, knownAt time.Time, label string) {
	p, err := st.Path(id, at, knownAt)
	ok(err)
	fmt.Printf("%s: %s\n", label, pathIDs(p))
}

func pathIDs(p []store.PathNode) string {
	s := ""
	for i, n := range p {
		if i > 0 {
			s += " → "
		}
		mark := ""
		if n.Sample {
			mark = "[样品]"
		}
		s += fmt.Sprintf("%s(%s%s)", n.NodeID, n.Num, mark)
	}
	return s
}

func printTree(nodes []store.TreeNode, indent string) {
	for _, n := range nodes {
		mark := ""
		if n.Sample {
			mark = " [样品]"
		}
		pos := ""
		if n.Pos != "" {
			pos = " 位置=" + n.Pos
		}
		fmt.Printf("%s%s %s（%s）%s%s\n", indent, n.NodeID, n.Name, n.Num, pos, mark)
		printTree(n.Children, indent+"  ")
	}
}

func ok(err error) {
	if err != nil {
		fail(err)
	}
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "演示失败:", err)
	os.Exit(1)
}
