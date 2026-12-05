// Package store 实现基于只追加事件日志的双时间轴关系存储。
//
// 两条时间轴：
//   - 有效时间（valid time）：关系在文物历史上真实成立的区间
//   - 记录时间（record time）：系统「知道/相信」某版本的区间
//
// 补记不改写旧数据，而是关闭旧版本的记录区间、追加新版本，因此
// 「当时已知的信息」和「补记以后的版本」可以分别回查并对比。
package store

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"relics/internal/domain"
)

// ConflictError 表示操作违反「同一片在一个时刻只属于一条有效组装路径」。
type ConflictError struct {
	Message      string     `json:"message"`
	ChildID      string     `json:"child_id"`
	ConflictPath []PathNode `json:"conflict_path"` // 冲突时该部件已在的有效路径
}

func (e *ConflictError) Error() string { return e.Message }

// ValidationError 表示请求本身不合法（节点不存在、时间倒挂等）。
type ValidationError struct{ Message string }

func (e *ValidationError) Error() string { return e.Message }

// FatalError 表示事件日志的磁盘写入/刷盘失败。此时无法确定该行是否已落盘，
// 继续服务会让后续事件编号与磁盘内容产生歧义，调用方应当终止进程并人工核查。
type FatalError struct{ Err error }

func (e *FatalError) Error() string {
	return "事件日志持久化失败（致命，需重启核查）: " + e.Err.Error()
}
func (e *FatalError) Unwrap() error { return e.Err }

// PathNode 是路径回查结果中的一跳。
type PathNode struct {
	NodeID   string `json:"node_id"`
	Num      string `json:"num"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	Pos      string `json:"pos,omitempty"` // 相对父节点的编号位置
	PairWith string `json:"pair_with,omitempty"`
	Sample   bool   `json:"sample"`
}

// Store 是全部关系数据的内存投影 + 事件日志句柄。
// 写操作在 mu 下串行提交，保证并发请求下不变量不被破坏。
type Store struct {
	mu sync.Mutex

	logFile *os.File
	logPath string

	nodes    map[string]*domain.Node
	edges    []*domain.Edge
	events   []*domain.StoredEvent
	eventIDs map[string]struct{}

	nextEventSeq int
	nextNodeSeq  int
	nextEdgeSeq  int
}

// Open 打开（或新建）事件日志并重放，重建内存状态。
func Open(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, fmt.Errorf("创建数据目录: %w", err)
	}
	s := &Store{
		logPath:      filepath.Join(dir, "events.log"),
		nodes:        map[string]*domain.Node{},
		eventIDs:     map[string]struct{}{},
		nextEventSeq: 1,
		nextNodeSeq:  1,
		nextEdgeSeq:  1,
	}
	if err := s.replay(); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(s.logPath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return nil, fmt.Errorf("打开事件日志: %w", err)
	}
	s.logFile = f
	return s, nil
}

func (s *Store) Close() error {
	if s.logFile != nil {
		return s.logFile.Close()
	}
	return nil
}

// replay 逐行读取日志并应用。重放只改内存，不写日志。
// 日志里的事件已带全部固定编号（节点 ID、边 ID），重放逐字节还原提交时的状态。
func (s *Store) replay() error {
	f, err := os.Open(s.logPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	line := 0
	for scanner.Scan() {
		line++
		raw := scanner.Bytes()
		if len(strings.TrimSpace(string(raw))) == 0 {
			continue
		}
		var ev domain.StoredEvent
		if err := json.Unmarshal(raw, &ev); err != nil {
			return fmt.Errorf("事件日志第 %d 行损坏: %w", line, err)
		}
		plan, err := s.validate(&ev)
		if err != nil {
			return fmt.Errorf("重放事件 %s 失败: %w", ev.ID, err)
		}
		s.commit(plan)
		s.events = append(s.events, &ev)
		s.eventIDs[ev.ID] = struct{}{}
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	s.reconcileCounters()
	return nil
}

// reconcileCounters 在重放后按现存最大编号对齐自增计数器，
// 避免重启后新分配的节点/边/事件编号与日志里的固定编号撞号。
func (s *Store) reconcileCounters() {
	maxSeq := func(prefix, id string, cur int) int {
		if !strings.HasPrefix(id, prefix) {
			return cur
		}
		n, err := strconv.Atoi(strings.TrimPrefix(id, prefix))
		if err != nil {
			return cur
		}
		if n >= cur {
			return n + 1
		}
		return cur
	}
	// 节点 ID 前缀按类型区分，逐前缀取最大值；共享计数器取各前缀最大值，保证永不回退。
	prefixMax := map[string]int{}
	for id, n := range s.nodes {
		prefix := map[domain.Kind]string{
			domain.KindBase: "B", domain.KindGroup: "G", domain.KindPiece: "P",
		}[n.Kind]
		prefixMax[prefix] = maxSeq(prefix, id, prefixMax[prefix])
	}
	s.nextNodeSeq = 0
	for _, v := range prefixMax {
		if v > s.nextNodeSeq {
			s.nextNodeSeq = v
		}
	}
	for _, e := range s.edges {
		s.nextEdgeSeq = maxSeq("R", e.ID, s.nextEdgeSeq)
	}
	for _, ev := range s.events {
		s.nextEventSeq = maxSeq("E", ev.ID, s.nextEventSeq)
	}
}

// changePlan 是一次事件校验后产出的内存变更计划。validate 只做只读检查并
// 填好计划，commit 才真正修改 nodes/edges，因此「先落盘后改内存」可以做到
// 磁盘写失败时内存零改动，服务不会停留在不一致状态。
type changePlan struct {
	newNode      *domain.Node
	newEdges     []*domain.Edge
	closeEdge    *domain.Edge // 需要设置 ValidEnd 的边（常规拆下）
	reviseEdge   *domain.Edge // 需要设置 RecordedEnd 的边（补记修正）
	sampleNodeID string
	setSample    bool
	validEnd     *time.Time
	recordedEnd  *time.Time
}

// Register 登记一个节点并返回其固定节点 ID 与事件编号。
// 节点 ID 在写日志前分配并写入事件，因此日志重放与首次提交完全一致。
func (s *Store) Register(num, name string, kind domain.Kind, sample bool, recordedAt time.Time, note string) (nodeID, eventID string, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.checkMonotonic(recordedAt); err != nil {
		return "", "", err
	}
	p := domain.RegisterPayload{Num: num, Name: name, Kind: kind, Sample: sample, NodeID: s.peekNodeID(kind)}
	ev := s.newEvent(domain.EventRegister, recordedAt, nil, note)
	raw, err := json.Marshal(p)
	if err != nil {
		s.nextNodeSeq-- // 纯内存序列化失败，未触盘，安全回收
		return "", "", err
	}
	ev.Payload = raw
	plan, err := s.validate(ev)
	if err != nil {
		s.nextNodeSeq-- // 校验失败，未触盘，安全回收
		return "", "", err
	}
	if err := s.persist(ev); err != nil {
		// 致命磁盘错误：不回收节点编号（磁盘可能已写入），交由进程退出后重启重放对齐。
		return "", "", err
	}
	s.commit(plan)
	return p.NodeID, ev.ID, nil
}

func (s *Store) checkMonotonic(recordedAt time.Time) error {
	if len(s.events) > 0 {
		last := s.events[len(s.events)-1].RecordedAt
		if recordedAt.Before(last) {
			return &ValidationError{Message: "记录时间不能早于上一事件，时间轴必须单调"}
		}
	}
	return nil
}

// newEvent 预分配一个带固定编号的事件（尚未进日志）。
func (s *Store) newEvent(evType string, recordedAt time.Time, validAt *time.Time, note string) *domain.StoredEvent {
	ev := &domain.StoredEvent{
		ID:         fmt.Sprintf("E%06d", s.nextEventSeq),
		Type:       evType,
		RecordedAt: recordedAt.UTC(),
		Note:       note,
	}
	if validAt != nil {
		va := validAt.UTC()
		ev.ValidAt = &va
	}
	return ev
}

// persist 追加事件到日志并 fsync，然后推进事件计数器与事件表。
// 磁盘写入/刷盘失败包装为 FatalError：此时无法确认落盘状态，调用方须终止进程。
func (s *Store) persist(ev *domain.StoredEvent) error {
	line, err := json.Marshal(ev)
	if err != nil {
		return err
	}
	line = append(line, '\n')
	if _, err := s.logFile.Write(line); err != nil {
		return &FatalError{Err: fmt.Errorf("写事件日志: %w", err)}
	}
	if err := s.logFile.Sync(); err != nil {
		return &FatalError{Err: fmt.Errorf("刷盘事件日志: %w", err)}
	}
	s.nextEventSeq++
	s.events = append(s.events, ev)
	s.eventIDs[ev.ID] = struct{}{}
	return nil
}

// Submit 校验并提交一个非登记事件：先产出变更计划（零副作用），再写日志
// fsync，最后才改内存。任何校验/冲突失败都在写日志之前返回；磁盘失败时
// 内存未改动，失败请求不会把部件从树里弄丢。
func (s *Store) Submit(evType string, recordedAt time.Time, validAt *time.Time, note string, payload any) (*domain.StoredEvent, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.checkMonotonic(recordedAt); err != nil {
		return nil, err
	}
	ev := s.newEvent(evType, recordedAt, validAt, note)

	// 提交前给边分配固定编号并写进 payload，使日志成为唯一事实来源。
	payload, err := s.assignEdgeIDs(evType, payload)
	if err != nil {
		return nil, err
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	ev.Payload = raw

	plan, err := s.validate(ev)
	if err != nil {
		// 纯校验失败：事件未触盘，安全回收预分配的边编号。
		s.releasePeekedEdgeIDs(evType, payload)
		return nil, err
	}
	if err := s.persist(ev); err != nil {
		// 致命磁盘错误：不回退边编号——磁盘可能已写入该行，回退会在重启重放后
		// 造成编号复用。编号留空也无妨，进程应在此后退出，重启时由重放对齐计数器。
		return nil, err
	}
	s.commit(plan)
	return ev, nil
}

// peekNodeID 预分配下一个节点 ID 并推进计数器。校验失败时由调用方决定是否回退。
func (s *Store) peekNodeID(k domain.Kind) string {
	prefix := map[domain.Kind]string{
		domain.KindBase: "B", domain.KindGroup: "G", domain.KindPiece: "P",
	}[k]
	id := fmt.Sprintf("%s%06d", prefix, s.nextNodeSeq)
	s.nextNodeSeq++
	return id
}

func (s *Store) peekEdgeID() string {
	id := fmt.Sprintf("R%06d", s.nextEdgeSeq)
	s.nextEdgeSeq++
	return id
}

// assignEdgeIDs 为会产生新边的事件预分配边 ID，回填到 payload。
func (s *Store) assignEdgeIDs(evType string, payload any) (any, error) {
	switch evType {
	case domain.EventAttach:
		p, ok := payload.(domain.AttachPayload)
		if !ok {
			return nil, &ValidationError{Message: "attach 事件载荷类型错误"}
		}
		p.EdgeID = s.peekEdgeID()
		return p, nil
	case domain.EventMerge:
		p, ok := payload.(domain.MergePayload)
		if !ok {
			return nil, &ValidationError{Message: "merge 事件载荷类型错误"}
		}
		for i := range p.Items {
			p.Items[i].EdgeID = s.peekEdgeID()
		}
		return p, nil
	case domain.EventBackfillDetach:
		p, ok := payload.(domain.BackfillDetachPayload)
		if !ok {
			return nil, &ValidationError{Message: "backfill 事件载荷类型错误"}
		}
		p.EdgeID = s.peekEdgeID()
		return p, nil
	default:
		return payload, nil
	}
}

// releasePeekedEdgeIDs 在事件未能提交时把预分配的边 ID 计数器回退，
// 避免失败请求在编号序列里留下空洞。
func (s *Store) releasePeekedEdgeIDs(evType string, payload any) {
	n := 0
	switch p := payload.(type) {
	case domain.AttachPayload:
		if p.EdgeID != "" {
			n = 1
		}
	case domain.MergePayload:
		n = len(p.Items)
	case domain.BackfillDetachPayload:
		if p.EdgeID != "" {
			n = 1
		}
	default:
		return
	}
	s.nextEdgeSeq -= n
}

// validate 只读校验事件并产出变更计划，不修改任何状态。
// 新提交与日志重放走同一函数，保证两边规则完全一致。
func (s *Store) validate(ev *domain.StoredEvent) (*changePlan, error) {
	switch ev.Type {
	case domain.EventRegister:
		var p domain.RegisterPayload
		if err := json.Unmarshal(ev.Payload, &p); err != nil {
			return nil, err
		}
		return s.validateRegister(&p)
	case domain.EventAttach:
		var p domain.AttachPayload
		if err := json.Unmarshal(ev.Payload, &p); err != nil {
			return nil, err
		}
		return s.validateAttach(&p, ev.RecordedAt, ev.ID)
	case domain.EventDetach:
		var p domain.DetachPayload
		if err := json.Unmarshal(ev.Payload, &p); err != nil {
			return nil, err
		}
		return s.validateDetach(&p, ev.RecordedAt)
	case domain.EventMerge:
		var p domain.MergePayload
		if err := json.Unmarshal(ev.Payload, &p); err != nil {
			return nil, err
		}
		return s.validateMerge(&p, ev.RecordedAt, ev.ID)
	case domain.EventBackfillDetach:
		var p domain.BackfillDetachPayload
		if err := json.Unmarshal(ev.Payload, &p); err != nil {
			return nil, err
		}
		return s.validateBackfillDetach(&p, ev.RecordedAt, ev.ID)
	default:
		return nil, fmt.Errorf("未知事件类型 %q", ev.Type)
	}
}

// commit 按计划执行内存变更。调用方已保证计划通过校验。
func (s *Store) commit(plan *changePlan) {
	if plan.newNode != nil {
		s.nodes[plan.newNode.ID] = plan.newNode
	}
	if plan.closeEdge != nil && plan.validEnd != nil {
		end := *plan.validEnd
		plan.closeEdge.ValidEnd = &end
	}
	if plan.reviseEdge != nil && plan.recordedEnd != nil {
		end := *plan.recordedEnd
		plan.reviseEdge.RecordedEnd = &end
	}
	if plan.setSample {
		s.nodes[plan.sampleNodeID].Sample = true
	}
	s.edges = append(s.edges, plan.newEdges...)
}

func (s *Store) validateRegister(p *domain.RegisterPayload) (*changePlan, error) {
	if p.Num == "" {
		return nil, &ValidationError{Message: "原编号不能为空"}
	}
	switch p.Kind {
	case domain.KindBase, domain.KindGroup, domain.KindPiece:
	default:
		return nil, &ValidationError{Message: "节点类型必须是 base/group/piece"}
	}
	// 节点 ID 由 Register 在提交前分配；重放时日志里已带 ID。
	if p.NodeID == "" {
		return nil, &ValidationError{Message: "登记事件缺少节点 ID"}
	}
	if _, exists := s.nodes[p.NodeID]; exists {
		return nil, &ValidationError{Message: "节点 ID 已存在: " + p.NodeID}
	}
	return &changePlan{newNode: &domain.Node{
		ID: p.NodeID, Num: p.Num, Name: p.Name, Kind: p.Kind, Sample: p.Sample,
	}}, nil
}

func (s *Store) node(id string) (*domain.Node, error) {
	n, ok := s.nodes[id]
	if !ok {
		return nil, &ValidationError{Message: "节点不存在: " + id}
	}
	return n, nil
}

// currentOpenEdge 返回某子节点在「最新认知」下仍未结束（有效时间至今）的边。
// 不变量：每个子节点至多一条。
func (s *Store) currentOpenEdge(childID string) *domain.Edge {
	for _, e := range s.edges {
		if e.ChildID == childID && e.RecordedEnd == nil && e.ValidEnd == nil {
			return e
		}
	}
	return nil
}

// latestRecordedEdge 返回某子节点在最新认知下生效的版本（recorded 区间未关闭），
// 不要求有效时间仍在继续——补记产生的修正边虽已带 valid_end，但仍是可被再次
// 修正的当前版本。不变量：每个子节点至多一条。
func (s *Store) latestRecordedEdge(childID string) *domain.Edge {
	var best *domain.Edge
	for _, e := range s.edges {
		if e.ChildID == childID && e.RecordedEnd == nil {
			if best == nil || e.RecordedStart.After(best.RecordedStart) {
				best = e
			}
		}
	}
	return best
}

// edgeAt 返回某子节点在有效时间 at、且在 knownAt 当时的认知下生效的边。
// knownAt 为零值表示用最新认知。
//
// 一条边要同时满足：在 at 的有效区间内、且在 knownAt 已被知晓。候选中取
// recorded_start 最新的一条（代表当时的最新认知）。补记修正边与原始边的有效
// 区间相同、只是结束时间不同，因此在「已结束」的历史时刻，二者都不满足有效
// 条件，会正确返回 nil；而在关系存续的历史时刻，最新认知版本被选中。
func (s *Store) edgeAt(childID string, at, knownAt time.Time) *domain.Edge {
	var best *domain.Edge
	for _, e := range s.edges {
		if e.ChildID != childID {
			continue
		}
		if !recordedActive(e, knownAt) || !validActive(e, at) {
			continue
		}
		if best == nil || e.RecordedStart.After(best.RecordedStart) {
			best = e
		}
	}
	return best
}

func recordedActive(e *domain.Edge, knownAt time.Time) bool {
	if !knownAt.IsZero() && e.RecordedStart.After(knownAt) {
		return false
	}
	if e.RecordedEnd != nil && (knownAt.IsZero() || !knownAt.Before(*e.RecordedEnd)) {
		return false
	}
	return true
}

func validActive(e *domain.Edge, at time.Time) bool {
	if e.ValidStart.After(at) {
		return false
	}
	if e.ValidEnd != nil && !at.Before(*e.ValidEnd) {
		return false
	}
	return true
}

func (s *Store) conflictError(childID, msg string) error {
	path, _ := s.pathAt(childID, time.Now().UTC(), time.Time{})
	return &ConflictError{Message: msg, ChildID: childID, ConflictPath: path}
}

// pathAt 从子节点沿查询时刻生效的边向上回溯，返回根→子的完整路径。
//
// 每一跳都按 at（以及可选的 knownAt 双时间轴认知）选边，而不是沿「当前
// 开边」走：整组拆装后组的父边可能已经改指新基座，但组内旧件回查历史
// 时刻时，每一跳都会落到当时的父节点，因此能一路回到原基座而不在中途断链。
func (s *Store) pathAt(childID string, at, knownAt time.Time) ([]PathNode, error) {
	if _, err := s.node(childID); err != nil {
		return nil, err
	}
	var rev []PathNode
	visited := map[string]bool{}
	cur := childID
	for {
		if visited[cur] {
			return nil, errors.New("组装路径出现环")
		}
		visited[cur] = true
		n := s.nodes[cur]
		entry := PathNode{NodeID: n.ID, Num: n.Num, Name: n.Name, Kind: string(n.Kind), Sample: n.Sample}
		e := s.edgeAt(cur, at, knownAt)
		if e != nil {
			entry.Pos = e.Pos
			entry.PairWith = e.PairWith
			rev = append(rev, entry)
			cur = e.ParentID
			continue
		}
		rev = append(rev, entry)
		break
	}
	for i, j := 0, len(rev)-1; i < j; i, j = i+1, j-1 {
		rev[i], rev[j] = rev[j], rev[i]
	}
	return rev, nil
}

func (s *Store) validateAttach(p *domain.AttachPayload, at time.Time, eventID string) (*changePlan, error) {
	child, err := s.node(p.ChildID)
	if err != nil {
		return nil, err
	}
	if _, err := s.node(p.ParentID); err != nil {
		return nil, err
	}
	if child.Kind == domain.KindBase {
		return nil, &ValidationError{Message: "基座是根节点，不能被装到其他节点下"}
	}
	if p.ChildID == p.ParentID {
		return nil, &ValidationError{Message: "节点不能装到自身下"}
	}
	if open := s.currentOpenEdge(p.ChildID); open != nil {
		return nil, s.conflictError(p.ChildID,
			fmt.Sprintf("节点 %s 仍在有效组装路径上，须先拆下才能装到新位置", p.ChildID))
	}
	if err := s.checkCycle(p.ChildID, p.ParentID); err != nil {
		return nil, err
	}
	if p.EdgeID == "" {
		return nil, &ValidationError{Message: "装配事件缺少边 ID"}
	}
	return &changePlan{newEdges: []*domain.Edge{{
		ID:            p.EdgeID,
		ChildID:       p.ChildID,
		ParentID:      p.ParentID,
		Pos:           p.Pos,
		PairWith:      p.PairWith,
		ValidStart:    at.UTC(),
		RecordedStart: at.UTC(),
		EventID:       eventID,
	}}}, nil
}

// checkCycle 防止把 parent 挂到它自己的后代 child 下面。
func (s *Store) checkCycle(childID, parentID string) error {
	cur := parentID
	seen := map[string]bool{}
	for {
		if cur == childID {
			return &ValidationError{Message: "组装会形成环"}
		}
		if seen[cur] {
			return errors.New("现有组装路径已存在环")
		}
		seen[cur] = true
		e := s.currentOpenEdge(cur)
		if e == nil {
			return nil
		}
		cur = e.ParentID
	}
}

func (s *Store) validateDetach(p *domain.DetachPayload, at time.Time) (*changePlan, error) {
	if _, err := s.node(p.ChildID); err != nil {
		return nil, err
	}
	open := s.currentOpenEdge(p.ChildID)
	if open == nil {
		return nil, s.conflictError(p.ChildID,
			fmt.Sprintf("节点 %s 当前不在任何有效组装路径上，无需拆下", p.ChildID))
	}
	if at.Before(open.ValidStart) {
		return nil, &ValidationError{Message: "拆下时间早于该段关系开始时间"}
	}
	// 常规拆下：关系的有效时间在 at 结束。认知区间保持开放——我们当时就知道
	// 它拆了，这个事实在今天依然成立，因此历史时刻回查仍能沿这条边回溯。
	// 只有补记（validateBackfillDetach）才会关闭旧版本的认知区间、另起修正版本。
	end := at.UTC()
	return &changePlan{
		closeEdge:    open,
		validEnd:     &end,
		sampleNodeID: p.ChildID,
		setSample:    p.AsSample,
	}, nil
}

func (s *Store) validateMerge(p *domain.MergePayload, at time.Time, eventID string) (*changePlan, error) {
	if _, err := s.node(p.ParentID); err != nil {
		return nil, err
	}
	if len(p.Items) == 0 {
		return nil, &ValidationError{Message: "合并至少需要一个子项"}
	}
	seen := map[string]bool{}
	// 第一遍：全部校验，任一不合法则整笔失败、不产生任何边。
	for _, item := range p.Items {
		if seen[item.ChildID] {
			return nil, &ValidationError{Message: "同一合并请求中出现重复子项: " + item.ChildID}
		}
		seen[item.ChildID] = true
		child, err := s.node(item.ChildID)
		if err != nil {
			return nil, err
		}
		if child.Kind == domain.KindBase {
			return nil, &ValidationError{Message: "基座不能作为合并子项"}
		}
		if open := s.currentOpenEdge(item.ChildID); open != nil {
			return nil, s.conflictError(item.ChildID,
				fmt.Sprintf("合并失败：节点 %s 仍在有效组装路径上", item.ChildID))
		}
		if err := s.checkCycle(item.ChildID, p.ParentID); err != nil {
			return nil, err
		}
		if item.EdgeID == "" {
			return nil, &ValidationError{Message: "合并事件存在缺少边 ID 的子项"}
		}
	}
	// 第二遍：构造边。双方原编号都保留在节点上，不生成任何「新唯一号」。
	plan := &changePlan{}
	for _, item := range p.Items {
		plan.newEdges = append(plan.newEdges, &domain.Edge{
			ID:            item.EdgeID,
			ChildID:       item.ChildID,
			ParentID:      p.ParentID,
			Pos:           item.Pos,
			PairWith:      item.PairWith,
			ValidStart:    at.UTC(),
			RecordedStart: at.UTC(),
			EventID:       eventID,
		})
	}
	return plan, nil
}

func (s *Store) validateBackfillDetach(p *domain.BackfillDetachPayload, recordedAt time.Time, eventID string) (*changePlan, error) {
	if _, err := s.node(p.ChildID); err != nil {
		return nil, err
	}
	open := s.latestRecordedEdge(p.ChildID)
	if open == nil {
		return nil, s.conflictError(p.ChildID,
			fmt.Sprintf("节点 %s 当前不在任何有效组装路径上，无法补记拆下", p.ChildID))
	}
	actual := p.ActualAt.UTC()
	rec := recordedAt.UTC()
	if !actual.Before(rec) {
		return nil, &ValidationError{Message: "补记的实际拆下时间必须早于补记录入时间"}
	}
	// 相对这段关系的最初开始时间校验：连续补记时 open 可能已是修正边，
	// 其 ValidStart 仍是原始关系起点（修正边复制该值），故直接用 open 即可。
	if !actual.After(open.ValidStart) {
		return nil, &ValidationError{Message: "补记的拆下时间不晚于该段关系开始时间"}
	}
	if p.EdgeID == "" {
		return nil, &ValidationError{Message: "补记事件缺少修正边 ID"}
	}
	// 旧版本原封不动保留其有效区间，只关闭认知区间——
	// 这样用补记之前的 knownAt 回查，看到的仍是「当时以为还装着」。
	// 无论 open 是原始边还是上一次补记产生的修正边，都先关闭它的认知区间，
	// 保证最新认知下每个子节点至多一条 recorded-open 边。
	recEnd := rec
	// 新版本代表补记后的认知：复制当前边的关系信息，有效时间在 actualAt 即结束。
	newEdge := &domain.Edge{
		ID:            p.EdgeID,
		ChildID:       open.ChildID,
		ParentID:      open.ParentID,
		Pos:           open.Pos,
		PairWith:      open.PairWith,
		ValidStart:    open.ValidStart,
		ValidEnd:      &actual,
		RecordedStart: rec,
		EventID:       eventID,
	}
	return &changePlan{
		reviseEdge:   open,
		recordedEnd:  &recEnd,
		newEdges:     []*domain.Edge{newEdge},
		sampleNodeID: p.ChildID,
		setSample:    p.AsSample,
	}, nil
}

// ---- 查询接口 ----

func (s *Store) SnapshotNodes() []domain.Node {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]domain.Node, 0, len(s.nodes))
	for _, n := range s.nodes {
		out = append(out, *n)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func (s *Store) FindByNum(num string) []domain.Node {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []domain.Node
	for _, n := range s.nodes {
		if n.Num == num {
			out = append(out, *n)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// IsSample 返回某节点当前是否被标记为分样样品。
func (s *Store) IsSample(nodeID string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	n, ok := s.nodes[nodeID]
	if !ok {
		return false, &ValidationError{Message: "节点不存在: " + nodeID}
	}
	return n.Sample, nil
}

func (s *Store) Path(childID string, at, knownAt time.Time) ([]PathNode, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.pathAt(childID, at, knownAt)
}

// EdgeView 是边版本的对外视图。
type EdgeView struct {
	EdgeID        string     `json:"edge_id"`
	ChildID       string     `json:"child_id"`
	ParentID      string     `json:"parent_id"`
	Pos           string     `json:"pos"`
	PairWith      string     `json:"pair_with"`
	ValidStart    time.Time  `json:"valid_start"`
	ValidEnd      *time.Time `json:"valid_end"`
	RecordedStart time.Time  `json:"recorded_start"`
	RecordedEnd   *time.Time `json:"recorded_end"`
	EventID       string     `json:"event_id"`
}

// BitemporalView 返回某节点关系边的当前认知版本与历次修正版本，
// 两组记录并排即可看出补记前后的具体差别。
type BitemporalView struct {
	NodeID  string     `json:"node_id"`
	Current []EdgeView `json:"current"`   // 最新认知（recorded 区间未关闭）
	Revised []EdgeView `json:"revisions"` // 已被修正取代的旧认知
}

func (s *Store) Bitemporal(childID string) (*BitemporalView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.node(childID); err != nil {
		return nil, err
	}
	v := &BitemporalView{NodeID: childID}
	for _, e := range s.edges {
		if e.ChildID != childID {
			continue
		}
		ev := EdgeView{
			EdgeID: e.ID, ChildID: e.ChildID, ParentID: e.ParentID, Pos: e.Pos,
			PairWith: e.PairWith, ValidStart: e.ValidStart, ValidEnd: e.ValidEnd,
			RecordedStart: e.RecordedStart, RecordedEnd: e.RecordedEnd, EventID: e.EventID,
		}
		if e.RecordedEnd == nil {
			v.Current = append(v.Current, ev)
		} else {
			v.Revised = append(v.Revised, ev)
		}
	}
	sort.Slice(v.Current, func(i, j int) bool { return v.Current[i].ValidStart.Before(v.Current[j].ValidStart) })
	sort.Slice(v.Revised, func(i, j int) bool { return v.Revised[i].RecordedStart.Before(v.Revised[j].RecordedStart) })
	return v, nil
}

// TreeNode 是某时刻组装树的对外视图。
type TreeNode struct {
	NodeID   string     `json:"node_id"`
	Num      string     `json:"num"`
	Name     string     `json:"name"`
	Kind     string     `json:"kind"`
	Pos      string     `json:"pos,omitempty"`
	Sample   bool       `json:"sample"`
	Children []TreeNode `json:"children"`
}

// Tree 返回 at（可选 knownAt）时刻的整棵组装森林，根为全部基座。
func (s *Store) Tree(at, knownAt time.Time) []TreeNode {
	s.mu.Lock()
	defer s.mu.Unlock()

	childrenOf := map[string][]EdgeView{}
	// 同一 child 在补记后可能有多条版本边的有效区间重叠，按 child 去重，
	// 保留认知时点下 recorded_start 最新的版本，与 edgeAt 的选择规则一致。
	chosen := map[string]EdgeView{}
	for _, e := range s.edges {
		if !recordedActive(e, knownAt) || !validActive(e, at) {
			continue
		}
		ev := EdgeView{
			EdgeID: e.ID, ChildID: e.ChildID, ParentID: e.ParentID, Pos: e.Pos,
			PairWith: e.PairWith, ValidStart: e.ValidStart, ValidEnd: e.ValidEnd,
			RecordedStart: e.RecordedStart, RecordedEnd: e.RecordedEnd, EventID: e.EventID,
		}
		if cur, ok := chosen[e.ChildID]; !ok || ev.RecordedStart.After(cur.RecordedStart) {
			chosen[e.ChildID] = ev
		}
	}
	for _, ev := range chosen {
		childrenOf[ev.ParentID] = append(childrenOf[ev.ParentID], ev)
	}
	for pid := range childrenOf {
		sort.Slice(childrenOf[pid], func(i, j int) bool {
			return childrenOf[pid][i].Pos < childrenOf[pid][j].Pos
		})
	}
	var build func(id, pos string) TreeNode
	built := map[string]bool{}
	build = func(id, pos string) TreeNode {
		n := s.nodes[id]
		t := TreeNode{NodeID: id, Num: n.Num, Name: n.Name, Kind: string(n.Kind), Pos: pos, Sample: n.Sample}
		built[id] = true
		for _, ev := range childrenOf[id] {
			t.Children = append(t.Children, build(ev.ChildID, ev.Pos))
		}
		return t
	}
	var roots []TreeNode
	for _, n := range s.nodes {
		if n.Kind == domain.KindBase {
			roots = append(roots, build(n.ID, ""))
		}
	}
	// 不在任何基座下的游离节点（如临时分出的样品片）单列，保证不会从视图里消失。
	for _, n := range s.nodes {
		if !built[n.ID] {
			roots = append(roots, build(n.ID, ""))
		}
	}
	sort.Slice(roots, func(i, j int) bool { return roots[i].NodeID < roots[j].NodeID })
	return roots
}

// TimelineEvent 是时间线上的一条事件。
type TimelineEvent struct {
	EventID    string          `json:"event_id"`
	Type       string          `json:"type"`
	RecordedAt time.Time       `json:"recorded_at"`
	ValidAt    *time.Time      `json:"valid_at,omitempty"`
	Note       string          `json:"note,omitempty"`
	Payload    json.RawMessage `json:"payload"`
}

// Timeline 返回事件流水；给定 nodeID 时只返回与该节点有关的事件。
func (s *Store) Timeline(nodeID string) []TimelineEvent {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []TimelineEvent
	for _, ev := range s.events {
		if nodeID != "" && !eventTouches(ev, nodeID) {
			continue
		}
		out = append(out, TimelineEvent{
			EventID: ev.ID, Type: ev.Type, RecordedAt: ev.RecordedAt,
			ValidAt: ev.ValidAt, Note: ev.Note, Payload: ev.Payload,
		})
	}
	return out
}

func eventTouches(ev *domain.StoredEvent, nodeID string) bool {
	switch ev.Type {
	case domain.EventRegister:
		var p domain.RegisterPayload
		_ = json.Unmarshal(ev.Payload, &p)
		return p.NodeID == nodeID
	case domain.EventAttach:
		var p domain.AttachPayload
		_ = json.Unmarshal(ev.Payload, &p)
		return p.ChildID == nodeID || p.ParentID == nodeID
	case domain.EventDetach:
		var p domain.DetachPayload
		_ = json.Unmarshal(ev.Payload, &p)
		return p.ChildID == nodeID
	case domain.EventBackfillDetach:
		var b domain.BackfillDetachPayload
		_ = json.Unmarshal(ev.Payload, &b)
		return b.ChildID == nodeID
	case domain.EventMerge:
		var p domain.MergePayload
		_ = json.Unmarshal(ev.Payload, &p)
		if p.ParentID == nodeID {
			return true
		}
		for _, it := range p.Items {
			if it.ChildID == nodeID {
				return true
			}
		}
	}
	return false
}
