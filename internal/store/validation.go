// Package store 是滚圈水表服务的存储与用例层：并发安全、带校验、可持久化到 JSON 文件。
package store

import (
	"errors"
	"fmt"
	"time"

	"waterroll/internal/meter"
)

var (
	ErrNotFound   = errors.New("not found")
	ErrValidation = errors.New("validation error")
	ErrConflict   = errors.New("conflict")
)

// CreateMeterInput 是创建（登记）逻辑表号的入参。
type CreateMeterInput struct {
	MeterNo       string    `json:"meter_no"`
	Serial        string    `json:"serial,omitempty"` // 首具物理表序列号，留空则自动生成
	StartValue    int64     `json:"start_value"`
	MaxDailyUsage int64     `json:"max_daily_usage"`
	At            time.Time `json:"-"`
	Note          string    `json:"note,omitempty"`
}

// ReadingInput 是录入/补录一条读数的入参。
type ReadingInput struct {
	MeterNo   string    `json:"meter_no"`
	ReadingID string    `json:"reading_id"`
	Serial    string    `json:"serial,omitempty"`
	Dial      int64     `json:"dial"`
	At        time.Time `json:"at"`
	Note      string    `json:"note,omitempty"`
}

// IngestResult 说明一条读数录入的处理方式。
type IngestResult struct {
	MeterNo   string `json:"meter_no"`
	ReadingID string `json:"reading_id"`
	Outcome   string `json:"outcome"` // inserted | duplicate | corrected
	Serial    string `json:"serial"`
	Dial      int64  `json:"dial"`
	Message   string `json:"message,omitempty"`
}

// ItemError 是批量录入中单项的失败信息；一项失败不影响其他项。
type ItemError struct {
	MeterNo   string `json:"meter_no,omitempty"`
	ReadingID string `json:"reading_id,omitempty"`
	Error     string `json:"error"`
}

// BatchResult 是批量录入的逐项结果。
type BatchResult struct {
	Results []IngestResult `json:"results"`
	Errors  []ItemError    `json:"errors"`
}

// ReplacementInput 是登记换表事件的入参，旧表终值与新表起值分开给。
type ReplacementInput struct {
	MeterNo   string    `json:"meter_no"`
	At        time.Time `json:"at"`
	OldSerial string    `json:"old_serial,omitempty"` // 留空则取当前唯一有效序列号
	OldFinal  int64     `json:"old_final"`
	NewSerial string    `json:"new_serial,omitempty"` // 留空自动生成
	NewStart  int64     `json:"new_start"`
	Note      string    `json:"note,omitempty"`
}

func validDial(v int64) bool { return v >= 0 && v < meter.DialSize }

func validateTime(t time.Time, name string) error {
	if t.IsZero() {
		return fmt.Errorf("%w: %s 不能为空", ErrValidation, name)
	}
	return nil
}

// resolveSerial 解析读数归属的物理序列号：显式指定则校验，留空且仅一具有效表时自动归属，
// 与换表同刻（两表并存）又不指定则拒绝，强迫调用方说明它属于旧表还是新表。
func (s *Store) resolveSerial(m *meter.Meter, serial string, at time.Time) (string, error) {
	if serial != "" {
		if !m.KnownSerials[serial] {
			return "", fmt.Errorf("%w: 序列号 %s 不属于表号 %s", ErrValidation, serial, m.MeterNo)
		}
		active := m.ActiveSerialsAt(at)
		if !contains(active, serial) {
			return "", fmt.Errorf("%w: 序列号 %s 在 %s 不处于有效期（可能尚未安装或已被换掉）",
				ErrValidation, serial, at.Format(time.RFC3339))
		}
		return serial, nil
	}
	active := m.ActiveSerialsAt(at)
	if len(active) == 0 {
		return "", fmt.Errorf("%w: %s 时该表号没有处于有效期的物理表", ErrValidation, at.Format(time.RFC3339))
	}
	if len(active) > 1 {
		return "", fmt.Errorf("%w: %s 恰好发生换表，新旧两表并存，读数必须显式指定 serial 说明归属",
			ErrValidation, at.Format(time.RFC3339))
	}
	return active[0], nil
}

func indexOfReading(rs []meter.Reading, id string) int {
	for i := range rs {
		if rs[i].ReadingID == id {
			return i
		}
	}
	return -1
}

func contains(xs []string, x string) bool {
	for _, v := range xs {
		if v == x {
			return true
		}
	}
	return false
}
