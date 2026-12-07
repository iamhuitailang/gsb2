// Package meter 是滚圈水表的领域层：只依赖标准库，所有量均按整数计算。
package meter

import "time"

// DialSize 是台面刻度满度：刻度 0..DialSize-1，越过 DialSize-1 后从 0 重新开始。
const DialSize int64 = 1000

// Install 记录一次物理表具安装（首次安装或换表后的新表）。
type Install struct {
	Serial     string    `json:"serial"`
	StartValue int64     `json:"start_value"`
	At         time.Time `json:"at"`
	Note       string    `json:"note,omitempty"`
}

// Replacement 是明确的换表事件：旧表终值与新表起值分开留存。
type Replacement struct {
	At        time.Time `json:"at"`
	OldSerial string    `json:"old_serial"`
	OldFinal  int64     `json:"old_final"`
	NewSerial string    `json:"new_serial"`
	NewStart  int64     `json:"new_start"`
	Note      string    `json:"note,omitempty"`
}

// Reading 是一条读数。ReadingID 由调用方提供，用于重复识别与更正。
type Reading struct {
	ReadingID  string    `json:"reading_id"`
	Serial     string    `json:"serial"`
	Dial       int64     `json:"dial"`
	At         time.Time `json:"at"`
	Backfilled bool      `json:"backfilled"`
	CreatedAt  time.Time `json:"created_at"`
	ReplacedBy string    `json:"replaced_by,omitempty"` // 被更正时记录新读数编号
	Note       string    `json:"note,omitempty"`
}

// Correction 留存一次更正中被替掉的旧值。
type Correction struct {
	ReadingID string    `json:"reading_id"`
	Serial    string    `json:"serial"`
	OldDial   int64     `json:"old_dial"`
	OldAt     time.Time `json:"old_at"`
	NewDial   int64     `json:"new_dial"`
	NewAt     time.Time `json:"new_at"`
	At        time.Time `json:"at"`
}

// Meter 是一个逻辑表号，其生命周期由一串物理表具（序列号）拼接而成。
type Meter struct {
	MeterNo       string          `json:"meter_no"`
	MaxDailyUsage int64           `json:"max_daily_usage"` // 整数；用于判断长间隔内是否可能多跑整圈
	Installs      []Install       `json:"installs"`
	Replacements  []Replacement   `json:"replacements"`
	Readings      []Reading       `json:"readings"`
	Corrections   []Correction    `json:"corrections"`
	KnownSerials  map[string]bool `json:"known_serials"`
}

func NewMeter(meterNo string, maxDailyUsage int64) *Meter {
	return &Meter{
		MeterNo:       meterNo,
		MaxDailyUsage: maxDailyUsage,
		KnownSerials:  map[string]bool{},
	}
}

// Point 是把安装、换表、读数拉平后的时间线事件点。
// Kind 取值：reading（普通/补录读数）、replacement_final（换表旧表终值）、
// replacement_start（换表新表起值）、install（首次安装）。
type Point struct {
	Kind      string    `json:"kind"` // reading | replacement | install
	At        time.Time `json:"at"`
	Serial    string    `json:"serial"`
	Dial      int64     `json:"dial"`
	ReadingID string    `json:"reading_id,omitempty"`
	Phase     string    `json:"phase,omitempty"` // 仅换表时刻读数：old_meter / new_meter
	Note      string    `json:"note,omitempty"`
	// 换表点的两个序列号，供查询说明同一时刻的读数归属。
	OldSerial string `json:"old_serial,omitempty"`
	NewSerial string `json:"new_serial,omitempty"`
	OldFinal  int64  `json:"old_final,omitempty"`
	NewStart  int64  `json:"new_start,omitempty"`
	// IsAnchor 标记该点能否作为消耗计算锚点：读数与换表终/起值可以，
	// 纯安装事件只是台账记录，不参与消耗计算。
	IsAnchor bool `json:"is_anchor"`
	rank     int  `json:"-"`
}

// 同一时刻的排序优先级：旧表读数 → 旧表终值锚点 → 新表起值锚点 → 新表读数，
// 保证相邻锚点方向正确、换表处的段自然断开。
const (
	rankOldReading       = 0
	rankReplacementFinal = 1
	rankReplacementStart = 2
	rankNewReading       = 3
	rankNormal           = 4
	rankInstall          = 5
)

// ActiveSerialsAt 返回某时刻处于"有效"状态的物理序列号。
// 换表恰好发生在该时刻时，新旧两个序列号同时有效，因此同刻读数必须显式指定序列号。
func (m *Meter) ActiveSerialsAt(t time.Time) []string {
	active := map[string]bool{}
	for _, ins := range m.Installs {
		if !ins.At.After(t) {
			active[ins.Serial] = true
		}
	}
	for _, r := range m.Replacements {
		if r.At.After(t) {
			continue
		}
		// 换表之后旧序列号失效；恰好同刻时先保留，后面再补新序列号。
		delete(active, r.OldSerial)
		active[r.NewSerial] = true
	}
	// 同刻换表：把旧序列号重新放回，表达"此刻两表并存"。
	for _, r := range m.Replacements {
		if r.At.Equal(t) {
			active[r.OldSerial] = true
			active[r.NewSerial] = true
		}
	}
	out := make([]string, 0, len(active))
	for s := range active {
		out = append(out, s)
	}
	return out
}

// BuildPoints 拉平时间线并按 (时间, 同刻顺序) 排序。
func (m *Meter) BuildPoints() []Point {
	pts := make([]Point, 0, len(m.Readings)+len(m.Replacements)+len(m.Installs))
	for _, ins := range m.Installs {
		pts = append(pts, Point{
			Kind:   "install",
			At:     ins.At,
			Serial: ins.Serial,
			Dial:   ins.StartValue,
			Note:   ins.Note,
		})
	}
	for _, r := range m.Replacements {
		// 一个换表事件在时间线上产生两个锚点：旧表终值与新表起值，
		// 消费段因此在换表处自然断开。
		pts = append(pts, Point{
			Kind:      "replacement_final",
			At:        r.At,
			Serial:    r.OldSerial,
			Dial:      r.OldFinal,
			OldSerial: r.OldSerial,
			NewSerial: r.NewSerial,
			OldFinal:  r.OldFinal,
			NewStart:  r.NewStart,
			Note:      r.Note,
			IsAnchor:  true,
		})
		pts = append(pts, Point{
			Kind:      "replacement_start",
			At:        r.At,
			Serial:    r.NewSerial,
			Dial:      r.NewStart,
			OldSerial: r.OldSerial,
			NewSerial: r.NewSerial,
			OldFinal:  r.OldFinal,
			NewStart:  r.NewStart,
			Note:      r.Note,
			IsAnchor:  true,
		})
	}
	for _, rd := range m.Readings {
		if rd.ReplacedBy != "" {
			continue // 已被更正的读数退出时间线，原值仍留在更正历史里
		}
		phase := ""
		for _, r := range m.Replacements {
			if r.At.Equal(rd.At) {
				if rd.Serial == r.OldSerial {
					phase = "old_meter"
				} else if rd.Serial == r.NewSerial {
					phase = "new_meter"
				}
			}
		}
		pts = append(pts, Point{
			Kind:      "reading",
			At:        rd.At,
			Serial:    rd.Serial,
			Dial:      rd.Dial,
			ReadingID: rd.ReadingID,
			Phase:     phase,
			IsAnchor:  true,
		})
	}
	for i := range pts {
		pts[i].rankFix(m)
	}
	sortPoints(pts)
	return pts
}

func (p *Point) rankFix(m *Meter) {
	p.rank = p.computeRank(m)
}

func (p Point) computeRank(m *Meter) int {
	switch p.Kind {
	case "replacement_final":
		return rankReplacementFinal
	case "replacement_start":
		return rankReplacementStart
	case "install":
		return rankInstall
	case "reading":
		for _, r := range m.Replacements {
			if r.At.Equal(p.At) {
				if p.Serial == r.OldSerial {
					return rankOldReading
				}
				if p.Serial == r.NewSerial {
					return rankNewReading
				}
			}
		}
		return rankNormal
	}
	return rankNormal
}
