package store

import (
	"fmt"
	"sort"
	"sync"
	"time"

	"waterroll/internal/meter"
)

// fileData 是 JSON 持久化文件的顶层结构。
type fileData struct {
	Version int                     `json:"version"`
	Meters  map[string]*meter.Meter `json:"meters"`
}

// Store 持有全部表号数据，读写均加锁；每次变更后整体原子落盘。
type Store struct {
	mu       sync.RWMutex
	path     string
	meters   map[string]*meter.Meter
	seqCount int
}

// New 打开（或初始化）一个由 JSON 文件支撑的存储。
func New(path string) (*Store, error) {
	s := &Store{path: path, meters: map[string]*meter.Meter{}}
	if err := s.load(); err != nil {
		return nil, err
	}
	return s, nil
}

// CreateMeter 登记一个逻辑表号及其首具物理表。
func (s *Store) CreateMeter(in CreateMeterInput) (*meter.Meter, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if in.MeterNo == "" {
		return nil, fmt.Errorf("%w: meter_no 不能为空", ErrValidation)
	}
	if _, ok := s.meters[in.MeterNo]; ok {
		return nil, fmt.Errorf("%w: 表号 %s 已存在", ErrConflict, in.MeterNo)
	}
	if err := validateTime(in.At, "at"); err != nil {
		return nil, err
	}
	if !validDial(in.StartValue) {
		return nil, fmt.Errorf("%w: start_value 必须在 [0,%d) 整数范围内", ErrValidation, meter.DialSize-1)
	}
	if in.MaxDailyUsage < 0 {
		return nil, fmt.Errorf("%w: max_daily_usage 不能为负", ErrValidation)
	}
	serial := in.Serial
	if serial == "" {
		serial = s.autoSerial(in.MeterNo, 1)
	}
	m := meter.NewMeter(in.MeterNo, in.MaxDailyUsage)
	m.KnownSerials[serial] = true
	m.Installs = append(m.Installs, meter.Install{
		Serial:     serial,
		StartValue: in.StartValue,
		At:         in.At,
		Note:       in.Note,
	})
	s.meters[in.MeterNo] = m
	if err := s.persistLocked(); err != nil {
		delete(s.meters, in.MeterNo)
		return nil, err
	}
	return m, nil
}

// ensureMeterLocked 为"首条读数自动建表"服务：登记零起值的首具表。
func (s *Store) ensureMeterLocked(meterNo string, at time.Time) *meter.Meter {
	if m, ok := s.meters[meterNo]; ok {
		return m
	}
	serial := s.autoSerial(meterNo, 1)
	m := meter.NewMeter(meterNo, 0) // 未配置用量预算时，长间隔一律按不确定处理（保守）
	m.KnownSerials[serial] = true
	m.Installs = append(m.Installs, meter.Install{
		Serial:     serial,
		StartValue: 0,
		At:         at,
		Note:       "首条读数自动建表，起值按 0 计",
	})
	s.meters[meterNo] = m
	return m
}

// AddReading 录入/补录一条读数，处理重复与更正三种结局。
func (s *Store) AddReading(in ReadingInput) (IngestResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if in.MeterNo == "" {
		return IngestResult{}, fmt.Errorf("%w: meter_no 不能为空", ErrValidation)
	}
	if in.ReadingID == "" {
		return IngestResult{}, fmt.Errorf("%w: reading_id 不能为空", ErrValidation)
	}
	if err := validateTime(in.At, "at"); err != nil {
		return IngestResult{}, err
	}
	if !validDial(in.Dial) {
		return IngestResult{}, fmt.Errorf("%w: dial 必须在 [0,%d) 整数范围内", ErrValidation, meter.DialSize-1)
	}

	m := s.ensureMeterLocked(in.MeterNo, in.At)

	// 同编号处理：同内容幂等；不同内容走更正并留存被替掉的值。
	if idx := indexOfReading(m.Readings, in.ReadingID); idx >= 0 {
		existing := &m.Readings[idx]
		if existing.ReplacedBy != "" {
			return IngestResult{}, fmt.Errorf("%w: 编号 %s 已被更正，不能再次复用", ErrConflict, in.ReadingID)
		}
		sameSerial := in.Serial == "" || in.Serial == existing.Serial
		if sameSerial && existing.Dial == in.Dial && existing.At.Equal(in.At) {
			return IngestResult{
				MeterNo:   in.MeterNo,
				ReadingID: in.ReadingID,
				Outcome:   "duplicate",
				Serial:    existing.Serial,
				Dial:      existing.Dial,
				Message:   "相同编号同内容，按重复读数忽略",
			}, nil
		}
		// 更正：新序列号默认沿用原读数，也允许显式指定（如同刻换表重新归属）。
		newSerial := existing.Serial
		if in.Serial != "" {
			newSerial = in.Serial
		}
		if !m.KnownSerials[newSerial] {
			return IngestResult{}, fmt.Errorf("%w: 序列号 %s 不属于表号 %s", ErrValidation, newSerial, in.MeterNo)
		}
		if !contains(m.ActiveSerialsAt(in.At), newSerial) {
			return IngestResult{}, fmt.Errorf("%w: 序列号 %s 在 %s 不处于有效期", ErrValidation, newSerial, in.At.Format(time.RFC3339))
		}
		old := *existing
		corr := meter.Correction{
			ReadingID: old.ReadingID,
			Serial:    old.Serial,
			OldDial:   old.Dial,
			OldAt:     old.At,
			NewDial:   in.Dial,
			NewAt:     in.At,
			At:        time.Now().UTC(),
		}
		existing.ReplacedBy = in.ReadingID
		m.Readings = append(m.Readings, meter.Reading{
			ReadingID:  in.ReadingID,
			Serial:     newSerial,
			Dial:       in.Dial,
			At:         in.At,
			Backfilled: true,
			CreatedAt:  time.Now().UTC(),
			Note:       in.Note,
		})
		m.Corrections = append(m.Corrections, corr)
		if err := s.persistLocked(); err != nil {
			// 落盘失败：按切片位置回滚内存变更，保持原读数可用。
			m.Readings[idx] = old
			m.Readings = m.Readings[:len(m.Readings)-1]
			m.Corrections = m.Corrections[:len(m.Corrections)-1]
			return IngestResult{}, err
		}
		return IngestResult{
			MeterNo:   in.MeterNo,
			ReadingID: in.ReadingID,
			Outcome:   "corrected",
			Serial:    newSerial,
			Dial:      in.Dial,
			Message:   fmt.Sprintf("已更正，旧值 dial=%d @%s 留存于更正历史", old.Dial, old.At.Format(time.RFC3339)),
		}, nil
	}

	serial, err := s.resolveSerial(m, in.Serial, in.At)
	if err != nil {
		return IngestResult{}, err
	}
	// 同刻同序列号重复读数（编号不同）属于冲突，防止时间线出现同刻同表两个刻度。
	for _, rd := range m.Readings {
		if rd.ReplacedBy == "" && rd.Serial == serial && rd.At.Equal(in.At) {
			return IngestResult{}, fmt.Errorf("%w: 序列号 %s 在 %s 已有读数 %s，同一物理表同一时刻只接受一个刻度",
				ErrConflict, serial, in.At.Format(time.RFC3339), rd.ReadingID)
		}
	}
	rd := meter.Reading{
		ReadingID:  in.ReadingID,
		Serial:     serial,
		Dial:       in.Dial,
		At:         in.At,
		Backfilled: in.At.Before(time.Now().UTC()),
		CreatedAt:  time.Now().UTC(),
		Note:       in.Note,
	}
	m.Readings = append(m.Readings, rd)
	if err := s.persistLocked(); err != nil {
		m.Readings = m.Readings[:len(m.Readings)-1]
		return IngestResult{}, err
	}
	return IngestResult{
		MeterNo:   in.MeterNo,
		ReadingID: in.ReadingID,
		Outcome:   "inserted",
		Serial:    serial,
		Dial:      in.Dial,
	}, nil
}

// AddReadings 批量录入：逐项独立成败，一笔失败不影响其他表/其他项。
func (s *Store) AddReadings(items []ReadingInput) BatchResult {
	res := BatchResult{Results: []IngestResult{}, Errors: []ItemError{}}
	for _, in := range items {
		r, err := s.AddReading(in)
		if err != nil {
			res.Errors = append(res.Errors, ItemError{
				MeterNo:   in.MeterNo,
				ReadingID: in.ReadingID,
				Error:     err.Error(),
			})
			continue
		}
		res.Results = append(res.Results, r)
	}
	return res
}

// AddReplacement 登记换表事件。
func (s *Store) AddReplacement(in ReplacementInput) (meter.Replacement, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	m, ok := s.meters[in.MeterNo]
	if !ok {
		return meter.Replacement{}, fmt.Errorf("%w: 表号 %s 不存在", ErrNotFound, in.MeterNo)
	}
	if err := validateTime(in.At, "at"); err != nil {
		return meter.Replacement{}, err
	}
	if !validDial(in.OldFinal) || !validDial(in.NewStart) {
		return meter.Replacement{}, fmt.Errorf("%w: 旧表终值/新表起值必须在 [0,%d) 整数范围内", ErrValidation, meter.DialSize-1)
	}
	for _, r := range m.Replacements {
		if r.At.Equal(in.At) {
			return meter.Replacement{}, fmt.Errorf("%w: 表号 %s 在 %s 已有换表事件", ErrConflict, in.MeterNo, in.At.Format(time.RFC3339))
		}
	}

	oldSerial := in.OldSerial
	if oldSerial == "" {
		active := m.ActiveSerialsAt(in.At)
		// 同刻多表只能发生在已有换表的时刻，上面已拒绝，因此这里至多一个。
		if len(active) != 1 {
			return meter.Replacement{}, fmt.Errorf("%w: 无法唯一确定旧表序列号，请显式指定 old_serial", ErrValidation)
		}
		oldSerial = active[0]
	}
	if !m.KnownSerials[oldSerial] {
		return meter.Replacement{}, fmt.Errorf("%w: 旧序列号 %s 不属于表号 %s", ErrValidation, oldSerial, in.MeterNo)
	}
	newSerial := in.NewSerial
	if newSerial == "" {
		newSerial = s.autoSerial(in.MeterNo, len(m.Installs)+1)
	}
	if m.KnownSerials[newSerial] {
		return meter.Replacement{}, fmt.Errorf("%w: 新序列号 %s 已被占用", ErrConflict, newSerial)
	}

	rep := meter.Replacement{
		At:        in.At,
		OldSerial: oldSerial,
		OldFinal:  in.OldFinal,
		NewSerial: newSerial,
		NewStart:  in.NewStart,
		Note:      in.Note,
	}
	m.Replacements = append(m.Replacements, rep)
	m.Installs = append(m.Installs, meter.Install{
		Serial:     newSerial,
		StartValue: in.NewStart,
		At:         in.At,
		Note:       "换表安装：" + in.Note,
	})
	m.KnownSerials[newSerial] = true
	if err := s.persistLocked(); err != nil {
		m.Replacements = m.Replacements[:len(m.Replacements)-1]
		m.Installs = m.Installs[:len(m.Installs)-1]
		delete(m.KnownSerials, newSerial)
		return meter.Replacement{}, err
	}
	return rep, nil
}

// GetMeter 返回表号数据的副本，避免调用方绕开锁修改内部状态。
func (s *Store) GetMeter(meterNo string) (*meter.Meter, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	m, ok := s.meters[meterNo]
	if !ok {
		return nil, fmt.Errorf("%w: 表号 %s 不存在", ErrNotFound, meterNo)
	}
	return cloneMeter(m), nil
}

// ListMeters 按表号排序返回全部表号。
func (s *Store) ListMeters() []*meter.Meter {
	s.mu.RLock()
	defer s.mu.RUnlock()
	nos := make([]string, 0, len(s.meters))
	for no := range s.meters {
		nos = append(nos, no)
	}
	sort.Strings(nos)
	out := make([]*meter.Meter, 0, len(nos))
	for _, no := range nos {
		out = append(out, cloneMeter(s.meters[no]))
	}
	return out
}

// Query 转调领域层查询。
func (s *Store) Query(meterNo string, from, to time.Time) (meter.ConsumptionReport, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	m, ok := s.meters[meterNo]
	if !ok {
		return meter.ConsumptionReport{}, fmt.Errorf("%w: 表号 %s 不存在", ErrNotFound, meterNo)
	}
	return m.Query(from, to), nil
}

// Timeline 返回拉平后的时间线。
func (s *Store) Timeline(meterNo string) ([]meter.Point, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	m, ok := s.meters[meterNo]
	if !ok {
		return nil, fmt.Errorf("%w: 表号 %s 不存在", ErrNotFound, meterNo)
	}
	return m.BuildPoints(), nil
}

// Corrections 返回更正历史。
func (s *Store) Corrections(meterNo string) ([]meter.Correction, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	m, ok := s.meters[meterNo]
	if !ok {
		return nil, fmt.Errorf("%w: 表号 %s 不存在", ErrNotFound, meterNo)
	}
	out := make([]meter.Correction, len(m.Corrections))
	copy(out, m.Corrections)
	return out, nil
}

func (s *Store) autoSerial(meterNo string, idx int) string {
	s.seqCount++
	return fmt.Sprintf("%s-S%d-%d", meterNo, idx, s.seqCount)
}
