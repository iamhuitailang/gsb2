package main

import (
	"math"
	"testing"
)

func TestIntersectOpenClosed(t *testing.T) {
	// (-Inf, 2) ∩ [0, +Inf) = [0, 2)
	got := UpperBound(2, true).Intersect(LowerBound(0, false))
	if got.Lo != 0 || got.LoOpen || got.Hi != 2 || !got.HiOpen {
		t.Fatalf("unexpected: %+v", got)
	}
	// 等值端点取并集开闭：(-Inf, 2] ∩ (-Inf, 2) = (-Inf, 2)
	got = UpperBound(2, false).Intersect(UpperBound(2, true))
	if got.Hi != 2 || !got.HiOpen {
		t.Fatalf("unexpected: %+v", got)
	}
}

func TestEmptyDetection(t *testing.T) {
	if !Exact(3).Intersect(Exact(10)).Empty() {
		t.Fatal("disjoint exact values should be empty")
	}
	// (2, +Inf) ∩ (-Inf, 2) 端点相碰但都开 → 空
	if !LowerBound(2, true).Intersect(UpperBound(2, true)).Empty() {
		t.Fatal("touching open bounds should be empty")
	}
	// [2, +Inf) ∩ (-Inf, 2] = {2} 非空
	if LowerBound(2, false).Intersect(UpperBound(2, false)).Empty() {
		t.Fatal("closed touching bound should not be empty")
	}
}

func TestAddOpenness(t *testing.T) {
	// [0,2) + [3,3] = [3,5)：下界闭、上界开
	got := Interval{Lo: 0, Hi: 2, HiOpen: true}.Add(Exact(3))
	if got.Lo != 3 || got.LoOpen || got.Hi != 5 || !got.HiOpen {
		t.Fatalf("unexpected: %+v", got)
	}
	// 含无界项的和该侧无界
	got = Unknown().Add(Exact(3))
	if !got.LoOpen || !got.HiOpen || got.Lo != math.Inf(-1) || got.Hi != math.Inf(1) {
		t.Fatalf("unexpected: %+v", got)
	}
}
