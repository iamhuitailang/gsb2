// Package store 是本机服务的内存状态库与追加式哈希变更链。
//
// 所有状态变更都必须在 Store.Update 的写事务中完成，状态实体指针不会逃逸到锁外：
// 读路径通过 Store.View 取得深拷贝。变更链事件与状态修改在同一把写锁内提交，
// 因此“状态已变但链上缺事件”不会发生。
package store

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"sync"
	"time"

	"receiptver/internal/domain"
)

// Clock 是可替换的时钟（测试可注入固定时钟）。
type Clock func() time.Time

// State 是全部领域状态。仅允许在持有 Store 锁时访问。
type State struct {
	Boxes     map[string]*domain.Box      // boxID -> Box
	Manifests map[string]*domain.Manifest // ManifestKey(boxID, revision) -> Manifest
	Receipts  map[string]*domain.Receipt  // receiptID -> Receipt
	Events    []*domain.Event             // 追加式变更链，Seq 从 1 递增
	nextSeq   int64
	boxN      int
	receiptN  int
}

// Store 是并发安全的内存存储。
type Store struct {
	mu    sync.RWMutex
	clock Clock
	st    *State
}

// Option 配置 Store。
type Option func(*Store)

// WithClock 注入时钟。
func WithClock(c Clock) Option {
	return func(s *Store) {
		if c != nil {
			s.clock = c
		}
	}
}

// New 创建空存储。
func New(opts ...Option) *Store {
	s := &Store{
		clock: time.Now,
		st: &State{
			Boxes:     map[string]*domain.Box{},
			Manifests: map[string]*domain.Manifest{},
			Receipts:  map[string]*domain.Receipt{},
		},
	}
	for _, opt := range opts {
		opt(s)
	}
	return s
}

// Now 返回当前服务时间。
func (s *Store) Now() time.Time { return s.clock() }

// ManifestKey 生成清单在 State 中的复合键（用 NUL 分隔，避免 ID 前缀碰撞）。
func ManifestKey(boxID, revision string) string {
	return boxID + "\x00" + revision
}

// NextBoxSeq 分配下一个测量箱序号（调用方须持有写锁）。
func (st *State) NextBoxSeq() int {
	st.boxN++
	return st.boxN
}

// NextReceiptSeq 分配下一个凭条序号（调用方须持有写锁）。
func (st *State) NextReceiptSeq() int {
	st.receiptN++
	return st.receiptN
}

// Tx 是一次写事务的上下文。
type Tx struct {
	st    *State
	clock Clock
}

// Now 返回事务内的服务时间。
func (tx *Tx) Now() time.Time { return tx.clock() }

// State 暴露事务内状态（供 service 层做校验与修改）。
func (tx *Tx) State() *State { return tx.st }

// Emit 追加一条变更链事件并计算哈希链。事件的 Seq/Time/Hash 由存储分配。
func (tx *Tx) Emit(eventType, boxID, aggType, aggID, actor string, payload any) *domain.Event {
	tx.st.nextSeq++
	ev := &domain.Event{
		Seq:     tx.st.nextSeq,
		Time:    tx.clock(),
		Type:    eventType,
		BoxID:   boxID,
		AggType: aggType,
		AggID:   aggID,
		Actor:   actor,
	}
	if payload != nil {
		if b, err := json.Marshal(payload); err == nil {
			ev.Payload = b
		}
	}
	if n := len(tx.st.Events); n > 0 {
		ev.PrevHash = tx.st.Events[n-1].Hash
	}
	ev.Hash = HashEvent(ev)
	tx.st.Events = append(tx.st.Events, ev)
	return ev
}

// Update 在写锁内执行 fn。fn 返回的错误直接透传（service 层返回 *service.Error）。
func (s *Store) Update(fn func(tx *Tx) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx := &Tx{st: s.st, clock: s.clock}
	return fn(tx)
}

// View 在读锁内执行 fn，返回 fn 的结果。fn 应只返回深拷贝，不要把内部指针带出。
func View[T any](s *Store, fn func(st *State) T) T {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return fn(s.st)
}

// SnapshotEvents 返回变更链事件的深拷贝（按 Seq 升序）。
func (s *Store) SnapshotEvents() []domain.Event {
	return View(s, func(st *State) []domain.Event {
		out := make([]domain.Event, 0, len(st.Events))
		for _, e := range st.Events {
			out = append(out, *cloneEvent(e))
		}
		return out
	})
}

// VerifyChain 重算整条哈希链并校验前后链接。
// 返回 (是否有效, 事件数, 首个断裂 Seq, 原因)。
func (s *Store) VerifyChain() (valid bool, count int64, brokenSeq int64, reason string) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var prev string
	for _, e := range s.st.Events {
		if e.PrevHash != prev {
			return false, int64(len(s.st.Events)), e.Seq, "prev_hash_mismatch"
		}
		if HashEvent(e) != e.Hash {
			return false, int64(len(s.st.Events)), e.Seq, "hash_mismatch"
		}
		prev = e.Hash
	}
	return true, int64(len(s.st.Events)), 0, ""
}

// hashBody 是参与哈希的规范化字段集合（结构体字段顺序固定，Payload 原样嵌入）。
type hashBody struct {
	Seq      int64           `json:"seq"`
	Time     time.Time       `json:"time"`
	Type     string          `json:"type"`
	BoxID    string          `json:"box_id"`
	AggType  string          `json:"agg_type"`
	AggID    string          `json:"agg_id"`
	Actor    string          `json:"actor"`
	Payload  json.RawMessage `json:"payload"`
	PrevHash string          `json:"prev_hash"`
}

// HashEvent 计算事件的链上哈希（SHA-256，十六进制）。
func HashEvent(e *domain.Event) string {
	b, err := json.Marshal(hashBody{
		Seq:      e.Seq,
		Time:     e.Time,
		Type:     e.Type,
		BoxID:    e.BoxID,
		AggType:  e.AggType,
		AggID:    e.AggID,
		Actor:    e.Actor,
		Payload:  e.Payload,
		PrevHash: e.PrevHash,
	})
	if err != nil {
		// 所有字段均可 JSON 序列化，理论上不会发生。
		panic(err)
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func cloneEvent(e *domain.Event) *domain.Event {
	cp := *e
	if e.Payload != nil {
		cp.Payload = append(json.RawMessage(nil), e.Payload...)
	}
	return &cp
}

// Clone 用 JSON 往返做深拷贝，供读路径把实体副本带出锁。
func Clone[T any](in T) T {
	var out T
	b, err := json.Marshal(in)
	if err != nil {
		panic(err)
	}
	if err := json.Unmarshal(b, &out); err != nil {
		panic(err)
	}
	return out
}
