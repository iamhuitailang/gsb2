package main

import "math"

// Interval 表示一个可能取值的范围，端点可开可闭，±Inf 表示该侧无界。
type Interval struct {
	Lo, Hi         float64
	LoOpen, HiOpen bool
}

// Exact 确值：[v, v]
func Exact(v float64) Interval { return Interval{Lo: v, Hi: v} }

// UpperBound 上界观测：(-Inf, v)，open 表示严格小于（达不到 v）。
func UpperBound(v float64, open bool) Interval {
	return Interval{Lo: math.Inf(-1), Hi: v, LoOpen: true, HiOpen: open}
}

// LowerBound 下界观测：(v, +Inf)，open 表示严格大于。
func LowerBound(v float64, open bool) Interval {
	return Interval{Lo: v, Hi: math.Inf(1), LoOpen: open, HiOpen: true}
}

// Unknown 完全未知：(-Inf, +Inf)
func Unknown() Interval {
	return Interval{Lo: math.Inf(-1), Hi: math.Inf(1), LoOpen: true, HiOpen: true}
}

// Intersect 取两个区间的交。用于把同一点位的多条观测合并成可知范围。
func (a Interval) Intersect(b Interval) Interval {
	lo, loOpen := a.Lo, a.LoOpen
	if b.Lo > lo {
		lo, loOpen = b.Lo, b.LoOpen
	} else if b.Lo == lo {
		loOpen = loOpen || b.LoOpen
	}
	hi, hiOpen := a.Hi, a.HiOpen
	if b.Hi < hi {
		hi, hiOpen = b.Hi, b.HiOpen
	} else if b.Hi == hi {
		hiOpen = hiOpen || b.HiOpen
	}
	return Interval{Lo: lo, Hi: hi, LoOpen: loOpen, HiOpen: hiOpen}
}

// Empty 区间是否为空（用于检测新旧范围互不相交）。
func (a Interval) Empty() bool {
	return a.Lo > a.Hi || (a.Lo == a.Hi && (a.LoOpen || a.HiOpen))
}

// Add 区间加法（总量 = 各点位区间之和）。
// 和的下界可达成当且仅当每一项下界都可达成；任一项开则和开。
func (a Interval) Add(b Interval) Interval {
	return Interval{
		Lo:     a.Lo + b.Lo,
		Hi:     a.Hi + b.Hi,
		LoOpen: a.LoOpen || b.LoOpen,
		HiOpen: a.HiOpen || b.HiOpen,
	}
}
