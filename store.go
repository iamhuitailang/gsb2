package main

import (
	"errors"
	"fmt"
	"math"
	"sync"
)

// Kind 观测值形态：确值 / 上界 / 下界 / 未知。
type Kind string

const (
	KindExact   Kind = "exact"
	KindUpper   Kind = "upper"
	KindLower   Kind = "lower"
	KindUnknown Kind = "unknown"
)

// Observation 一条观测记录。创建后不可变；
// 撤回、激活、换序列都通过 Experiment 上带序号的事件表达，以支持按签发时点重算。
type Observation struct {
	ID      string  `json:"id"`
	Seq     int64   `json:"seq"`
	EntryID string  `json:"entry_id"` // 上传方幂等键，重复上传不产生新记录
	Point   string  `json:"point"`
	Kind    Kind    `json:"kind"`
	Value   float64 `json:"value"` // 已换算到实验单位
	Open    bool    `json:"open"`  // upper/lower 的端点开闭
	Unit    string  `json:"unit"`  // 上传时的原始单位
	Series  string  `json:"series"`
	Held    bool    `json:"held"` // 因冲突被挂起，等待人工处理
}

func (o *Observation) interval() Interval {
	switch o.Kind {
	case KindExact:
		return Exact(o.Value)
	case KindUpper:
		return UpperBound(o.Value, o.Open)
	case KindLower:
		return LowerBound(o.Value, o.Open)
	default:
		return Unknown()
	}
}

type seriesChange struct {
	series string
	seq    int64
}

type Experiment struct {
	ID           string
	Unit         string   // 汇总用的规范单位
	DefaultLower *float64 // 实验约定下限（如 0）；nil 表示无约定，下侧可无界

	obs         []*Observation
	byEntry     map[string]*Observation
	retractedAt map[string]int64 // obsID -> 撤回事件序号
	activatedAt map[string]int64 // obsID -> 挂起观测被激活的序号
	seriesAt    map[string]seriesChange
	conflicts   []*Conflict
}

// Conflict 新旧范围互不相交时生成的冲突单，两条来源都列出，只能人工了结。
type Conflict struct {
	ID                   string   `json:"id"`
	ExperimentID         string   `json:"experiment_id"`
	Point                string   `json:"point"`
	Series               string   `json:"series"`
	SourceObservationIDs []string `json:"source_observation_ids"` // 既有的有效观测
	HeldObservationID    string   `json:"held_observation_id"`    // 被挂起的新观测
	Status               string   `json:"status"`                 // pending | resolved_retract | resolved_separate
	CreatedAtSeq         int64    `json:"created_at_seq"`
	ResolvedAtSeq        int64    `json:"resolved_at_seq,omitempty"`
	Detail               string   `json:"detail,omitempty"`
}

type Store struct {
	mu          sync.Mutex
	seq         int64
	experiments map[string]*Experiment
	reports     map[string]*Report
	conflicts   map[string]*Conflict
}

var errNotFound = errors.New("not found")

func NewStore() *Store {
	return &Store{
		experiments: map[string]*Experiment{},
		reports:     map[string]*Report{},
		conflicts:   map[string]*Conflict{},
	}
}

func (s *Store) nextSeqLocked() int64 {
	s.seq++
	return s.seq
}

func (s *Store) CreateExperiment(id, unit string, defaultLower *float64) (*Experiment, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := unitTable[unit]; !ok {
		return nil, fmt.Errorf("unknown unit %q", unit)
	}
	if _, exists := s.experiments[id]; exists {
		return nil, fmt.Errorf("experiment %q already exists", id)
	}
	exp := &Experiment{
		ID:           id,
		Unit:         unit,
		DefaultLower: defaultLower,
		byEntry:      map[string]*Observation{},
		retractedAt:  map[string]int64{},
		activatedAt:  map[string]int64{},
		seriesAt:     map[string]seriesChange{},
	}
	s.experiments[id] = exp
	return exp, nil
}

// Entry 一条上传条目。
type Entry struct {
	EntryID string  `json:"entry_id"`
	Point   string  `json:"point"`
	Kind    Kind    `json:"kind"`
	Value   float64 `json:"value"`
	Open    bool    `json:"open"`
	Unit    string  `json:"unit"`
	Series  string  `json:"series"`
}

// EntryResult 单条上传结果；批量上传时逐条返回，单条失败不影响其他条目。
type EntryResult struct {
	EntryID       string `json:"entry_id"`
	Status        string `json:"status"` // created | duplicate | held | error
	ObservationID string `json:"observation_id,omitempty"`
	ConflictID    string `json:"conflict_id,omitempty"`
	Seq           int64  `json:"seq,omitempty"`
	Error         string `json:"error,omitempty"`
}

func (s *Store) Upload(expID string, entries []Entry) ([]EntryResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	exp, ok := s.experiments[expID]
	if !ok {
		return nil, errNotFound
	}
	results := make([]EntryResult, 0, len(entries))
	for _, e := range entries {
		results = append(results, s.uploadOneLocked(exp, e))
	}
	return results, nil
}

func (s *Store) uploadOneLocked(exp *Experiment, e Entry) EntryResult {
	res := EntryResult{EntryID: e.EntryID}
	if e.EntryID == "" || e.Point == "" {
		res.Status, res.Error = "error", "entry_id and point are required"
		return res
	}
	switch e.Kind {
	case KindExact, KindUpper, KindLower:
		if e.Unit == "" {
			res.Status, res.Error = "error", "unit is required for valued observations"
			return res
		}
	case KindUnknown:
	default:
		res.Status, res.Error = "error", fmt.Sprintf("unknown kind %q", e.Kind)
		return res
	}
	// 幂等：同一 entry_id 重复上传直接返回原记录，不重复计数。
	if prev, dup := exp.byEntry[e.EntryID]; dup {
		res.Status = "duplicate"
		res.ObservationID = prev.ID
		res.Seq = prev.Seq
		for _, c := range exp.conflicts {
			if c.HeldObservationID == prev.ID {
				res.ConflictID = c.ID
			}
		}
		return res
	}
	value := e.Value
	if e.Kind != KindUnknown {
		v, err := convert(e.Value, e.Unit, exp.Unit)
		if err != nil {
			res.Status, res.Error = "error", err.Error()
			return res
		}
		value = v
	}
	series := e.Series
	if series == "" {
		series = "main"
	}
	seq := s.nextSeqLocked()
	obs := &Observation{
		ID:      fmt.Sprintf("obs-%d", seq),
		Seq:     seq,
		EntryID: e.EntryID,
		Point:   e.Point,
		Kind:    e.Kind,
		Value:   value,
		Open:    e.Open,
		Unit:    e.Unit,
		Series:  series,
	}
	// 与既有可知范围求交：相交则只收窄；互不相交则挂起并生成冲突单。
	if e.Kind != KindUnknown {
		cur, sources := exp.rawRangeLocked(e.Point, series, s.seq)
		if !cur.Empty() && cur.Intersect(obs.interval()).Empty() {
			obs.Held = true
			cseq := s.nextSeqLocked()
			c := &Conflict{
				ID:                   fmt.Sprintf("conf-%d", cseq),
				ExperimentID:         exp.ID,
				Point:                e.Point,
				Series:               series,
				SourceObservationIDs: sourceIDs(sources),
				HeldObservationID:    obs.ID,
				Status:               "pending",
				CreatedAtSeq:         cseq,
			}
			exp.conflicts = append(exp.conflicts, c)
			s.conflicts[c.ID] = c
			res.Status = "held"
			res.ConflictID = c.ID
		} else {
			res.Status = "created"
		}
	} else {
		res.Status = "created"
	}
	exp.obs = append(exp.obs, obs)
	exp.byEntry[e.EntryID] = obs
	res.ObservationID = obs.ID
	res.Seq = obs.Seq
	return res
}

func sourceIDs(obs []*Observation) []string {
	ids := make([]string, 0, len(obs))
	for _, o := range obs {
		ids = append(ids, o.ID)
	}
	return ids
}

// rawRangeLocked 某点位在某序列、某序号时点下的原始可知范围（不含约定下限）。
func (exp *Experiment) rawRangeLocked(point, series string, asOf int64) (Interval, []*Observation) {
	iv := Unknown()
	var list []*Observation
	for _, o := range exp.obs {
		if o.Point != point || o.Seq > asOf {
			continue
		}
		if r, ok := exp.retractedAt[o.ID]; ok && r <= asOf {
			continue
		}
		if o.Held {
			act, ok := exp.activatedAt[o.ID]
			if !ok || act > asOf {
				continue
			}
		}
		if exp.seriesOfLocked(o, asOf) != series {
			continue
		}
		list = append(list, o)
		iv = iv.Intersect(o.interval())
	}
	return iv, list
}

func (exp *Experiment) seriesOfLocked(o *Observation, asOf int64) string {
	if sc, ok := exp.seriesAt[o.ID]; ok && sc.seq <= asOf {
		return sc.series
	}
	return o.Series
}

// TotalQuery 总量查询：指定点位集合，可排除未知点、指定序列、时点与单位。
type TotalQuery struct {
	Points         []string
	ExcludeUnknown bool
	Series         string
	Unit           string
	AsOf           int64
}

// BoundContribution 组成总量某侧边界的一个原项。
type BoundContribution struct {
	Point          string   `json:"point"`
	ObservationIDs []string `json:"observation_ids,omitempty"`
	Bounded        bool     `json:"bounded"`
	Value          *float64 `json:"value,omitempty"`
	Open           bool     `json:"open"`
	Note           string   `json:"note,omitempty"`
}

// BoundJSON 总量的一侧边界。Bounded=false 表示该侧无界（信息不足），
// 此时不给出任何数值，绝不补成点估计。
type BoundJSON struct {
	Bounded    bool                `json:"bounded"`
	Value      *float64            `json:"value,omitempty"`
	Open       bool                `json:"open"`
	ComposedOf []BoundContribution `json:"composed_of,omitempty"`
}

// Val 返回边界值；无界时返回 0，调用方应先检查 Bounded。
func (b BoundJSON) Val() float64 {
	if b.Value == nil {
		return 0
	}
	return *b.Value
}

type TotalResult struct {
	ExperimentID          string    `json:"experiment_id"`
	Unit                  string    `json:"unit"`
	Series                string    `json:"series"`
	AsOf                  int64     `json:"as_of"`
	Lower                 BoundJSON `json:"lower"`
	Upper                 BoundJSON `json:"upper"`
	IncludedPoints        []string  `json:"included_points"`
	ExcludedUnknownPoints []string  `json:"excluded_unknown_points,omitempty"`
	PendingConflicts      []string  `json:"pending_conflicts,omitempty"`
}

func (s *Store) Total(expID string, q TotalQuery) (TotalResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	exp, ok := s.experiments[expID]
	if !ok {
		return TotalResult{}, errNotFound
	}
	return s.totalLocked(exp, q)
}

func (s *Store) totalLocked(exp *Experiment, q TotalQuery) (TotalResult, error) {
	asOf := q.AsOf
	if asOf <= 0 {
		asOf = s.seq
	}
	series := q.Series
	if series == "" {
		series = "main"
	}
	unit := q.Unit
	if unit == "" {
		unit = exp.Unit
	}
	tu, ok := unitTable[unit]
	if !ok {
		return TotalResult{}, fmt.Errorf("unknown unit %q", unit)
	}
	if tu.dimension != unitTable[exp.Unit].dimension {
		return TotalResult{}, fmt.Errorf("query unit %q dimension mismatch with experiment unit %q", unit, exp.Unit)
	}
	cf := unitTable[exp.Unit].factor / tu.factor // 实验单位 -> 查询单位

	res := TotalResult{
		ExperimentID: exp.ID,
		Unit:         unit,
		Series:       series,
		AsOf:         asOf,
	}
	sum := Exact(0)
	loBounded, hiBounded := true, true
	var loComps, hiComps []BoundContribution

	for _, p := range q.Points {
		iv, obs := exp.rawRangeLocked(p, series, asOf)
		informative := false
		for _, o := range obs {
			if o.Kind != KindUnknown {
				informative = true
				break
			}
		}
		if !informative && q.ExcludeUnknown {
			res.ExcludedUnknownPoints = append(res.ExcludedUnknownPoints, p)
			continue
		}
		res.IncludedPoints = append(res.IncludedPoints, p)
		ids := sourceIDs(obs)
		note := ""
		if !informative {
			note = "no informative measurement"
		}
		// 实验约定下限：只在下侧无界时补上，作为闭端点（可达成）。
		loNote := note
		if math.IsInf(iv.Lo, -1) && exp.DefaultLower != nil {
			iv.Lo = *exp.DefaultLower
			iv.LoOpen = false
			loNote = trimNote(note, "experiment default lower bound")
		}
		sum = sum.Add(iv)
		loC := BoundContribution{Point: p, ObservationIDs: ids, Note: loNote}
		if math.IsInf(iv.Lo, -1) {
			loBounded = false
		} else {
			v := iv.Lo * cf
			loC.Bounded, loC.Value, loC.Open = true, &v, iv.LoOpen
		}
		loComps = append(loComps, loC)
		hiC := BoundContribution{Point: p, ObservationIDs: ids, Note: note}
		if math.IsInf(iv.Hi, 1) {
			hiBounded = false
		} else {
			v := iv.Hi * cf
			hiC.Bounded, hiC.Value, hiC.Open = true, &v, iv.HiOpen
		}
		hiComps = append(hiComps, hiC)
	}
	res.Lower = BoundJSON{Bounded: loBounded, Open: sum.LoOpen, ComposedOf: loComps}
	res.Upper = BoundJSON{Bounded: hiBounded, Open: sum.HiOpen, ComposedOf: hiComps}
	if loBounded {
		v := sum.Lo * cf
		res.Lower.Value = &v
	}
	if hiBounded {
		v := sum.Hi * cf
		res.Upper.Value = &v
	}
	inQuery := map[string]bool{}
	for _, p := range q.Points {
		inQuery[p] = true
	}
	for _, c := range exp.conflicts {
		if c.Status == "pending" && c.Series == series && inQuery[c.Point] {
			res.PendingConflicts = append(res.PendingConflicts, c.ID)
		}
	}
	return res, nil
}

func trimNote(existing, add string) string {
	if existing == "" {
		return add
	}
	return existing + "; " + add
}

// Report 签发时记录查询条件与时点序号，之后可按签发时的记录重算。
type Report struct {
	ID             string      `json:"id"`
	ExperimentID   string      `json:"experiment_id"`
	Points         []string    `json:"points"`
	ExcludeUnknown bool        `json:"exclude_unknown"`
	Series         string      `json:"series"`
	Unit           string      `json:"unit"`
	AsOf           int64       `json:"as_of"`
	Result         TotalResult `json:"result"`
}

func (s *Store) IssueReport(expID string, q TotalQuery) (*Report, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	exp, ok := s.experiments[expID]
	if !ok {
		return nil, errNotFound
	}
	q.AsOf = s.seq
	res, err := s.totalLocked(exp, q)
	if err != nil {
		return nil, err
	}
	seq := s.nextSeqLocked()
	rep := &Report{
		ID:             fmt.Sprintf("rep-%d", seq),
		ExperimentID:   expID,
		Points:         q.Points,
		ExcludeUnknown: q.ExcludeUnknown,
		Series:         res.Series,
		Unit:           res.Unit,
		AsOf:           q.AsOf,
		Result:         res,
	}
	s.reports[rep.ID] = rep
	return rep, nil
}

// GetReport 返回签发快照与按签发时点重算的结果，二者应一致。
func (s *Store) GetReport(id string) (rep *Report, recomputed TotalResult, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rep, ok := s.reports[id]
	if !ok {
		return nil, TotalResult{}, errNotFound
	}
	exp := s.experiments[rep.ExperimentID]
	recomputed, err = s.totalLocked(exp, TotalQuery{
		Points:         rep.Points,
		ExcludeUnknown: rep.ExcludeUnknown,
		Series:         rep.Series,
		Unit:           rep.Unit,
		AsOf:           rep.AsOf,
	})
	return rep, recomputed, err
}

func (s *Store) ListConflicts(expID string) ([]*Conflict, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	exp, ok := s.experiments[expID]
	if !ok {
		return nil, errNotFound
	}
	out := make([]*Conflict, len(exp.conflicts))
	copy(out, exp.conflicts)
	return out, nil
}

// ResolveConflict 人工了结冲突：
//   - retract + observation_id：撤掉其中一条来源（既有的或被挂起的）。
//     撤掉既有来源后若挂起观测与剩余范围相容，则激活它；仍不相交则报错，不产生任何变更。
//   - separate：把被挂起的观测另记到独立序列，两条来源都保留。
func (s *Store) ResolveConflict(conflictID, action, observationID, series string) (*Conflict, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.conflicts[conflictID]
	if !ok {
		return nil, errNotFound
	}
	if c.Status != "pending" {
		return nil, fmt.Errorf("conflict %s already %s", c.ID, c.Status)
	}
	exp := s.experiments[c.ExperimentID]
	held := findObs(exp, c.HeldObservationID)
	if held == nil {
		return nil, fmt.Errorf("held observation %s missing", c.HeldObservationID)
	}
	switch action {
	case "retract":
		if observationID == "" {
			return nil, errors.New("observation_id is required for retract")
		}
		isSource := false
		for _, id := range c.SourceObservationIDs {
			if id == observationID {
				isSource = true
			}
		}
		if observationID != c.HeldObservationID && !isSource {
			return nil, fmt.Errorf("observation %s is not part of conflict %s", observationID, c.ID)
		}
		if observationID != c.HeldObservationID {
			// 先验证撤掉这条来源后挂起观测能与剩余范围相容，再落任何变更。
			seq := s.seq + 1
			exp.retractedAt[observationID] = seq
			cur, _ := exp.rawRangeLocked(c.Point, c.Series, seq)
			if cur.Intersect(held.interval()).Empty() {
				delete(exp.retractedAt, observationID)
				return nil, fmt.Errorf("still disjoint after retracting %s; conflict left pending", observationID)
			}
			exp.activatedAt[held.ID] = seq
		} else {
			exp.retractedAt[observationID] = s.seq + 1
		}
		s.nextSeqLocked()
		c.Status = "resolved_retract"
		c.ResolvedAtSeq = s.seq
		c.Detail = fmt.Sprintf("observation %s retracted", observationID)
		return c, nil
	case "separate":
		if series == "" {
			series = "alt-" + c.ID
		}
		seq := s.nextSeqLocked()
		exp.seriesAt[held.ID] = seriesChange{series: series, seq: seq}
		exp.activatedAt[held.ID] = seq
		c.Status = "resolved_separate"
		c.ResolvedAtSeq = seq
		c.Detail = fmt.Sprintf("observation %s recorded separately in series %q", held.ID, series)
		return c, nil
	default:
		return nil, fmt.Errorf("unknown action %q (want retract|separate)", action)
	}
}

func findObs(exp *Experiment, id string) *Observation {
	for _, o := range exp.obs {
		if o.ID == id {
			return o
		}
	}
	return nil
}
