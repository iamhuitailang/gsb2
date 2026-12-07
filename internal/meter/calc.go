package meter

import "time"

// PointRef 是查询结果里对时间线锚点的引用（读数或换表终/起值）。
type PointRef struct {
	Kind      string    `json:"kind"`
	At        time.Time `json:"at"`
	Serial    string    `json:"serial"`
	Dial      int64     `json:"dial"`
	ReadingID string    `json:"reading_id,omitempty"`
	Phase     string    `json:"phase,omitempty"`
}

// Segment 是两个同序列号相邻锚点之间的一段消耗。
// 不确定时 MinConsumption 是"至少走了这么多"，MaxExtraTurns 是在用量预算内
// 还可能多走的整圈数；MinConsumption + MaxExtraTurns*DialSize 是可能的最大值。
type Segment struct {
	From            PointRef `json:"from"`
	To              PointRef `json:"to"`
	Serial          string   `json:"serial"`
	ElapsedSeconds  int64    `json:"elapsed_seconds"`
	MinConsumption  int64    `json:"min_consumption"`
	Certain         bool     `json:"certain"`
	MaxExtraTurns   int64    `json:"max_extra_turns"`
	UncertainReason string   `json:"uncertain_reason,omitempty"`
	Partial         bool     `json:"partial"` // 段的一端落在查询窗口之外
}

// ConsumptionReport 是一次区间查询的完整结果。
type ConsumptionReport struct {
	MeterNo     string    `json:"meter_no"`
	From        time.Time `json:"from"`
	To          time.Time `json:"to"`
	StartAnchor *PointRef `json:"start_anchor,omitempty"`
	EndAnchor   *PointRef `json:"end_anchor,omitempty"`
	Segments    []Segment `json:"segments"`
	AllCertain  bool      `json:"all_certain"`
	TotalMin    int64     `json:"total_min"`
	TotalMax    int64     `json:"total_max"` // AllCertain 时与 TotalMin 相等
	Notice      string    `json:"notice,omitempty"`
}

func toRef(p Point) PointRef {
	return PointRef{
		Kind:      p.Kind,
		At:        p.At,
		Serial:    p.Serial,
		Dial:      p.Dial,
		ReadingID: p.ReadingID,
		Phase:     p.Phase,
	}
}

// ComputeSegment 计算两个相邻锚点之间的消耗，全程整数运算。
// 预算规则：该表每日最大用量 MaxDailyUsage 按经过秒数折算成整数预算，
// 若预算还容得下一整圈，则无法确认实际跑了几圈，段标记为不确定。
func (m *Meter) ComputeSegment(a, b Point) Segment {
	seg := Segment{
		From:   toRef(a),
		To:     toRef(b),
		Serial: b.Serial,
	}
	elapsed := b.At.Sub(a.At).Seconds()
	seg.ElapsedSeconds = int64(elapsed)

	// 同刻不同序列号（换表瞬间）不构成消耗段。
	if a.Serial != b.Serial {
		seg.Certain = true
		return seg
	}
	consumption := (b.Dial - a.Dial) % DialSize
	if consumption < 0 {
		consumption += DialSize
	}
	seg.MinConsumption = consumption

	budget := m.MaxDailyUsage * seg.ElapsedSeconds / 86400
	if budget-consumption >= DialSize {
		// 预算内除最小增量外还容得下一整圈：可能多跑了圈，不能擅自只算一次。
		seg.Certain = false
		seg.MaxExtraTurns = (budget - consumption) / DialSize
		seg.UncertainReason = "rate_budget_allows_extra_turn"
	} else {
		seg.Certain = true
	}
	return seg
}

// Query 查询 [from, to] 区间内的消耗增量及不确定段。
// 为保证首段完整，窗口会向两侧各延伸一个同序列号锚点，延伸进来的段标记 Partial。
func (m *Meter) Query(from, to time.Time) ConsumptionReport {
	rep := ConsumptionReport{
		MeterNo:    m.MeterNo,
		From:       from,
		To:         to,
		Segments:   []Segment{},
		AllCertain: true,
	}
	all := m.BuildPoints()
	// 安装事件只是台账记录，消耗计算只在锚点（读数、换表终/起值）之间进行。
	anchors := make([]Point, 0, len(all))
	for _, p := range all {
		if p.IsAnchor {
			anchors = append(anchors, p)
		}
	}
	if len(anchors) == 0 {
		rep.AllCertain = true
		rep.Notice = "该表号暂无任何消耗锚点（读数或换表事件）"
		return rep
	}

	first, last := -1, -1
	for i, p := range anchors {
		if !p.At.Before(from) && !p.At.After(to) {
			if first == -1 {
				first = i
			}
			last = i
		}
	}
	if first == -1 {
		rep.Notice = "查询区间内没有读数或换表事件"
		return rep
	}

	// 窗口可能落在两个锚点之间：若窗口边缘与相邻锚点属于同一只物理表，
	// 就向外延伸一个锚点，把横跨窗口边界的那段纳入（该段随后标记 Partial）；
	// 遇到序列号变化（换表）则停，绝不把换表两侧拼成一段。
	lo := first
	if lo > 0 && anchors[lo-1].Serial == anchors[lo].Serial {
		lo--
	}
	hi := last
	if hi+1 < len(anchors) && anchors[hi+1].Serial == anchors[hi].Serial {
		hi++
	}

	startRef := toRef(anchors[lo])
	endRef := toRef(anchors[hi])
	rep.StartAnchor = &startRef
	rep.EndAnchor = &endRef

	for i := lo; i < hi; i++ {
		a, b := anchors[i], anchors[i+1]
		if a.Serial != b.Serial || a.At.Equal(b.At) {
			continue // 换表断点或同刻点，不构成消耗段
		}
		seg := m.ComputeSegment(a, b)
		seg.Partial = a.At.Before(from) || b.At.After(to)
		rep.Segments = append(rep.Segments, seg)
	}

	rep.TotalMin, rep.TotalMax = 0, 0
	reasons := map[string]bool{}
	for _, s := range rep.Segments {
		rep.TotalMin += s.MinConsumption
		rep.TotalMax += s.MinConsumption + s.MaxExtraTurns*DialSize
		if !s.Certain {
			rep.AllCertain = false
			reasons[s.UncertainReason] = true
		}
	}
	if !rep.AllCertain {
		rep.Notice = "存在无法确认圈数的不确定段，total_min/total_max 给出整数上下界，未擅自只算一圈"
	}
	return rep
}
