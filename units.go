package main

import "fmt"

// unitInfo 单位注册表：dimension 相同的单位之间才能换算，
// factor 是该单位换算到本维度基准单位（factor=1 的那个）的倍率。
type unitInfo struct {
	dimension string
	factor    float64
}

var unitTable = map[string]unitInfo{
	"mg/L":  {"concentration", 1},
	"ug/L":  {"concentration", 1e-3},
	"g/L":   {"concentration", 1e3},
	"mg/kg": {"mass_fraction", 1},
	"ug/kg": {"mass_fraction", 1e-3},
	"g/kg":  {"mass_fraction", 1e3},
	"mg":    {"mass", 1},
	"ug":    {"mass", 1e-3},
	"g":     {"mass", 1e3},
	"kg":    {"mass", 1e6},
}

// convert 把数值从 from 单位换算到 to 单位。单位未知或维度不同都会报错，
// 不允许静默把不同量纲的数加在一起。
func convert(v float64, from, to string) (float64, error) {
	f, ok := unitTable[from]
	if !ok {
		return 0, fmt.Errorf("unknown unit %q", from)
	}
	t, ok := unitTable[to]
	if !ok {
		return 0, fmt.Errorf("unknown unit %q", to)
	}
	if f.dimension != t.dimension {
		return 0, fmt.Errorf("unit dimension mismatch: %q (%s) vs %q (%s)", from, f.dimension, to, t.dimension)
	}
	return v * f.factor / t.factor, nil
}
