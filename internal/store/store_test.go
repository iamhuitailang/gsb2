package store

import (
	"testing"
	"time"

	"receiptver/internal/domain"
)

func fixedClock() Clock {
	fixed := time.Date(2026, 1, 1, 8, 0, 0, 0, time.FixedZone("CST", 8*3600))
	return func() time.Time { return fixed }
}

func TestHashChainValidAndOrdered(t *testing.T) {
	s := New(WithClock(fixedClock()))
	err := s.Update(func(tx *Tx) error {
		tx.State().Boxes["B1"] = &domain.Box{ID: "B1", Name: "箱", CreatedAt: tx.Now()}
		tx.Emit(domain.EventBoxCreated, "B1", "box", "B1", "", map[string]any{"name": "箱"})
		tx.Emit(domain.EventBoxCreated, "B1", "box", "B1", "actor", nil)
		return nil
	})
	if err != nil {
		t.Fatalf("update failed: %v", err)
	}
	valid, count, broken, reason := s.VerifyChain()
	if !valid || count != 2 || broken != 0 || reason != "" {
		t.Fatalf("期望链有效且 2 条事件, got valid=%v count=%d broken=%d reason=%q", valid, count, broken, reason)
	}
	events := s.SnapshotEvents()
	if events[0].Seq != 1 || events[1].Seq != 2 {
		t.Fatalf("事件序号应从 1 递增: %d,%d", events[0].Seq, events[1].Seq)
	}
	if events[1].PrevHash != events[0].Hash {
		t.Fatal("第二条事件的 PrevHash 应链接第一条 Hash")
	}
	if !events[0].Time.Equal(fixedClock()()) {
		t.Fatal("注入时钟应决定事件时间（同一时刻即可，Location 实例可不同）")
	}
}

func TestHashChainDetectsPayloadTamper(t *testing.T) {
	s := New()
	_ = s.Update(func(tx *Tx) error {
		tx.Emit(domain.EventBoxCreated, "B1", "box", "B1", "", map[string]any{"name": "a"})
		tx.Emit(domain.EventBoxCreated, "B1", "box", "B1", "", map[string]any{"name": "b"})
		return nil
	})

	// 篡改第一条事件的 actor（参与哈希）。
	s.mu.Lock()
	s.st.Events[0].Actor = "intruder"
	s.mu.Unlock()

	valid, _, broken, reason := s.VerifyChain()
	if valid {
		t.Fatal("篡改事件后哈希链应校验失败")
	}
	if broken != 1 || reason != "hash_mismatch" {
		t.Fatalf("应在 seq=1 报告 hash_mismatch, got broken=%d reason=%q", broken, reason)
	}
}

func TestHashChainDetectsBrokenLink(t *testing.T) {
	s := New()
	_ = s.Update(func(tx *Tx) error {
		tx.Emit(domain.EventBoxCreated, "B1", "box", "B1", "", nil)
		tx.Emit(domain.EventBoxCreated, "B1", "box", "B1", "", nil)
		return nil
	})

	// 破坏第二条的前向链接（不重算哈希）。
	s.mu.Lock()
	s.st.Events[1].PrevHash = "0000000000000000000000000000000000000000000000000000000000000000"
	s.mu.Unlock()

	valid, _, broken, reason := s.VerifyChain()
	if valid {
		t.Fatal("断链后校验应失败")
	}
	if broken != 2 || reason != "prev_hash_mismatch" {
		t.Fatalf("应在 seq=2 报告 prev_hash_mismatch, got broken=%d reason=%q", broken, reason)
	}
}

func TestCloneDeepCopiesPayload(t *testing.T) {
	s := New()
	_ = s.Update(func(tx *Tx) error {
		tx.Emit(domain.EventReceiptIssued, "B1", "receipt", "R1", "", map[string]any{"keys": []string{"A"}})
		return nil
	})
	events := s.SnapshotEvents()
	events[0].Actor = "mutated-copy"
	if got := s.SnapshotEvents()[0].Actor; got != "" {
		t.Fatalf("SnapshotEvents 应返回深拷贝，内部事件被外部修改影响: %q", got)
	}
}
