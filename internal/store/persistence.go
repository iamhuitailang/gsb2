package store

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"

	"waterroll/internal/meter"
)

const fileVersion = 1

// persistLocked 把当前全量数据原子落盘：先写临时文件再 rename，重启不会读到半截文件。
// 调用方必须持有写锁。
func (s *Store) persistLocked() error {
	data := fileData{Version: fileVersion, Meters: s.meters}
	buf, err := json.MarshalIndent(data, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(s.path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".waterroll-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if _, err := tmp.Write(buf); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpName, s.path)
}

func (s *Store) load() error {
	buf, err := os.ReadFile(s.path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil // 首次运行，空库启动
		}
		return err
	}
	if len(buf) == 0 {
		return nil
	}
	var data fileData
	if err := json.Unmarshal(buf, &data); err != nil {
		return err
	}
	if data.Meters == nil {
		data.Meters = map[string]*meter.Meter{}
	}
	for _, m := range data.Meters {
		if m.KnownSerials == nil {
			m.KnownSerials = map[string]bool{}
		}
	}
	s.meters = data.Meters
	return nil
}

// cloneMeter 深拷贝一份表数据，使读接口返回的对象与内部状态隔离。
func cloneMeter(m *meter.Meter) *meter.Meter {
	cp := *m
	cp.Installs = append([]meter.Install(nil), m.Installs...)
	cp.Replacements = append([]meter.Replacement(nil), m.Replacements...)
	cp.Readings = append([]meter.Reading(nil), m.Readings...)
	cp.Corrections = append([]meter.Correction(nil), m.Corrections...)
	cp.KnownSerials = map[string]bool{}
	for k, v := range m.KnownSerials {
		cp.KnownSerials[k] = v
	}
	return &cp
}
