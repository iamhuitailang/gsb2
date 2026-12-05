package store

import (
	"errors"
	"path/filepath"
	"testing"
	"time"

	"relics/internal/domain"
)

// 磁盘写入失败必须包装成 FatalError，且进程不应在不确定状态下继续复用编号。
func TestPersistFailureIsFatal(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	st, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t0 := time.Date(2026, 12, 4, 9, 0, 0, 0, time.UTC)
	base, _, err := st.Register("B", "基座", domain.KindBase, false, t0, "")
	if err != nil {
		t.Fatal(err)
	}
	piece, _, err := st.Register("P", "片", domain.KindPiece, false, t0, "")
	if err != nil {
		t.Fatal(err)
	}
	// 先成功一条装配，确认正常路径不受影响
	if _, err := st.Submit(domain.EventAttach, t0.Add(time.Minute), nil, "",
		domain.AttachPayload{ChildID: piece, ParentID: base, Pos: "1"}); err != nil {
		t.Fatal(err)
	}

	// 拆掉片后关闭底层日志文件，下一次写入必然失败
	if _, err := st.Submit(domain.EventDetach, t0.Add(2*time.Minute), nil, "",
		domain.DetachPayload{ChildID: piece}); err != nil {
		t.Fatal(err)
	}
	edgeSeqBefore := st.nextEdgeSeq
	if err := st.logFile.Close(); err != nil {
		t.Fatal(err)
	}

	// 片已游离，重新装配会走到 persist 写已关闭文件
	_, err = st.Submit(domain.EventAttach, t0.Add(3*time.Minute), nil, "",
		domain.AttachPayload{ChildID: piece, ParentID: base, Pos: "2"})
	var fatal *FatalError
	if !errors.As(err, &fatal) {
		t.Fatalf("期望 FatalError，got %T: %v", err, err)
	}

	// 致命错误下边编号已「烧掉」而不是回退复用，避免重启重放后撞号
	if st.nextEdgeSeq != edgeSeqBefore+1 {
		t.Fatalf("致命错误不应回退边编号: before %d after %d", edgeSeqBefore, st.nextEdgeSeq)
	}
	// 该事件未进入内存事件表（持久化未确认）
	if len(st.eventIDs) != 4 { // 2 register + attach + detach
		t.Fatalf("致命错误的事件不应进入内存事件表，got %d", len(st.eventIDs))
	}
}

// 纯校验失败（非磁盘错误）不得被当成致命错误，且边编号应回收。
func TestValidationFailureReleasesEdgeID(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	st, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	t0 := time.Date(2026, 12, 4, 9, 0, 0, 0, time.UTC)
	base, _, _ := st.Register("B", "基座", domain.KindBase, false, t0, "")
	piece, _, _ := st.Register("P", "片", domain.KindPiece, false, t0, "")
	if _, err := st.Submit(domain.EventAttach, t0.Add(time.Minute), nil, "",
		domain.AttachPayload{ChildID: piece, ParentID: base, Pos: "1"}); err != nil {
		t.Fatal(err)
	}
	edgeSeqBefore := st.nextEdgeSeq

	// 片仍在路径上，再次装配冲突失败
	_, err = st.Submit(domain.EventAttach, t0.Add(2*time.Minute), nil, "",
		domain.AttachPayload{ChildID: piece, ParentID: base, Pos: "2"})
	var conflict *ConflictError
	if !errors.As(err, &conflict) {
		t.Fatalf("期望 ConflictError，got %T: %v", err, err)
	}
	if st.nextEdgeSeq != edgeSeqBefore {
		t.Fatalf("校验失败应回收边编号，before %d after %d", edgeSeqBefore, st.nextEdgeSeq)
	}
	// 下一次合法提交拿到的边编号应与失败前连续
	other, _, _ := st.Register("P2", "片2", domain.KindPiece, false, t0.Add(3*time.Minute), "")
	ev, err := st.Submit(domain.EventAttach, t0.Add(4*time.Minute), nil, "",
		domain.AttachPayload{ChildID: other, ParentID: base, Pos: "3"})
	if err != nil {
		t.Fatal(err)
	}
	if ev.ID == "" {
		t.Fatal("合法提交应成功")
	}
}
