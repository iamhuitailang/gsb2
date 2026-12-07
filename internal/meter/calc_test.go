package meter_test

import (
	"testing"
	"time"

	"waterroll/internal/meter"
)

var base = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

func day(n int) time.Time { return base.AddDate(0, 0, n) }

// 990 到 8：确定过一整圈时增量应为 18（样例一的领域级断言）。
func TestWrapDeterminedTurn(t *testing.T) {
	m := meter.NewMeter("M1", 100)
	m.KnownSerials["S1"] = true
	m.Installs = []meter.Install{{Serial: "S1", StartValue: 0, At: day(0)}}
	m.Readings = []meter.Reading{
		{ReadingID: "r1", Serial: "S1", Dial: 990, At: day(1)},
		{ReadingID: "r2", Serial: "S1", Dial: 8, At: day(2)},
	}

	rep := m.Query(day(1), day(2))
	if !rep.AllCertain {
		t.Fatalf("应能确定圈数，实际不确定: %+v", rep.Segments)
	}
	if rep.TotalMin != 18 || rep.TotalMax != 18 {
		t.Fatalf("990->8 确定过一圈应涨 18，得到 min=%d max=%d", rep.TotalMin, rep.TotalMax)
	}
	if len(rep.Segments) != 1 {
		t.Fatalf("应只有一段，得到 %d 段", len(rep.Segments))
	}
}

// 同样 990->8，但间隔长到预算内容得下一整圈：不得擅自只算一次，要给整数上下界。
func TestWrapUncertainLongGap(t *testing.T) {
	m := meter.NewMeter("M1", 1) // 每日最多 1 个单位
	m.KnownSerials["S1"] = true
	m.Installs = []meter.Install{{Serial: "S1", StartValue: 990, At: day(0)}}
	// 间隔 2000 天，预算 2000：最小增量 18 之外还容得下一整圈 1000。
	m.Readings = []meter.Reading{
		{ReadingID: "r1", Serial: "S1", Dial: 990, At: day(0)},
		{ReadingID: "r2", Serial: "S1", Dial: 8, At: day(2000)},
	}

	rep := m.Query(day(0), day(2000))
	if rep.AllCertain {
		t.Fatal("长间隔应判定为不确定段")
	}
	if len(rep.Segments) != 1 || rep.Segments[0].Certain {
		t.Fatalf("应含一个不确定段，得到 %+v", rep.Segments)
	}
	seg := rep.Segments[0]
	if seg.MinConsumption != 18 {
		t.Fatalf("最小增量应为 18，得到 %d", seg.MinConsumption)
	}
	if seg.MaxExtraTurns != 1 {
		t.Fatalf("预算内最多多 1 圈，得到 %d", seg.MaxExtraTurns)
	}
	if rep.TotalMin != 18 || rep.TotalMax != 1018 {
		t.Fatalf("总量上下界应为 [18,1018]，得到 [%d,%d]", rep.TotalMin, rep.TotalMax)
	}
}

// 不跨圈的普通增量。
func TestNoWrap(t *testing.T) {
	m := meter.NewMeter("M1", 100)
	m.KnownSerials["S1"] = true
	m.Installs = []meter.Install{{Serial: "S1", StartValue: 0, At: day(0)}}
	m.Readings = []meter.Reading{
		{ReadingID: "r1", Serial: "S1", Dial: 100, At: day(1)},
		{ReadingID: "r2", Serial: "S1", Dial: 142, At: day(2)},
	}
	rep := m.Query(day(1), day(2))
	if rep.TotalMin != 42 || !rep.AllCertain {
		t.Fatalf("100->142 应确定为 42，得到 %+v", rep)
	}
}

// 查询窗口落在两个锚点之间：横跨窗口边界的段必须被纳入并标记 partial，不能漏掉。
func TestWindowBetweenAnchorsIncludesPartialSegment(t *testing.T) {
	m := meter.NewMeter("M1", 100)
	m.KnownSerials["S1"] = true
	m.Installs = []meter.Install{{Serial: "S1", StartValue: 0, At: day(0)}}
	m.Readings = []meter.Reading{
		{ReadingID: "r1", Serial: "S1", Dial: 100, At: day(1)}, // 100
		{ReadingID: "r2", Serial: "S1", Dial: 142, At: day(3)}, // 142
		{ReadingID: "r3", Serial: "S1", Dial: 200, At: day(5)}, // 200
	}
	// 窗口 [day2, day4] 内没有任何锚点落在边界上，但 r1->r2、r2->r3 两段横跨窗口。
	rep := m.Query(day(2), day(4))
	if len(rep.Segments) != 2 {
		t.Fatalf("应纳入两个横跨窗口的段，得到 %d 段: %+v", len(rep.Segments), rep.Segments)
	}
	for _, s := range rep.Segments {
		if !s.Partial {
			t.Fatalf("横跨窗口的段应标记 partial: %+v", s)
		}
	}
	// 增量 42 + 58 = 100，起止锚点延伸到窗口外的 r1 与 r3。
	if rep.TotalMin != 100 {
		t.Fatalf("两段合计应为 100，得到 %d", rep.TotalMin)
	}
	if rep.StartAnchor == nil || rep.StartAnchor.Dial != 100 {
		t.Fatalf("起始锚点应延伸到 100，得到 %+v", rep.StartAnchor)
	}
	if rep.EndAnchor == nil || rep.EndAnchor.Dial != 200 {
		t.Fatalf("末端锚点应延伸到 200，得到 %+v", rep.EndAnchor)
	}
}

// 窗口边缘紧邻换表：延伸必须在序列号变化处停下，任何消耗段都不得跨越换表。
func TestWindowExtensionStopsAtReplacement(t *testing.T) {
	m := meter.NewMeter("M1", 100)
	m.KnownSerials["S1"] = true
	m.KnownSerials["S2"] = true
	m.Installs = []meter.Install{
		{Serial: "S1", StartValue: 0, At: day(0)},
		{Serial: "S2", StartValue: 3, At: day(4)},
	}
	m.Replacements = []meter.Replacement{{
		At: day(4), OldSerial: "S1", OldFinal: 995, NewSerial: "S2", NewStart: 3,
	}}
	m.Readings = []meter.Reading{
		{ReadingID: "r1", Serial: "S1", Dial: 990, At: day(2)},
		{ReadingID: "r2", Serial: "S2", Dial: 8, At: day(6)},
	}
	rep := m.Query(day(3), day(5))
	// 不变量：每一段的两端必须是同一只物理表，绝不允许出现 S1->S2 的跨界段。
	for _, s := range rep.Segments {
		if s.From.Serial != s.To.Serial {
			t.Fatalf("存在跨越换表的消耗段: %+v", s)
		}
	}
	// 窗口内首锚点是旧表终值，向左侧同序列号延伸到 r1（990），产生旧表段 990->995=5。
	if rep.StartAnchor == nil || rep.StartAnchor.Serial != "S1" || rep.StartAnchor.Dial != 990 {
		t.Fatalf("起始锚点应是旧表读数 990，得到 %+v", rep.StartAnchor)
	}
	// 旧表段增量应为 5，且不与新表起值拼成滚圈段。
	var oldSeg *meter.Segment
	for i := range rep.Segments {
		if rep.Segments[i].Serial == "S1" {
			oldSeg = &rep.Segments[i]
		}
	}
	if oldSeg == nil || oldSeg.MinConsumption != 5 {
		t.Fatalf("应保留旧表 990->995 的 5 增量段，得到 %+v", rep.Segments)
	}
}

// 换表把时间线切成两段：旧表段与新表段分别计算，不把换表当成滚圈。
func TestReplacementSplitsTimeline(t *testing.T) {
	m := meter.NewMeter("M1", 100)
	m.KnownSerials["S1"] = true
	m.KnownSerials["S2"] = true
	m.Installs = []meter.Install{
		{Serial: "S1", StartValue: 0, At: day(0)},
		{Serial: "S2", StartValue: 3, At: day(2)},
	}
	m.Replacements = []meter.Replacement{{
		At: day(2), OldSerial: "S1", OldFinal: 995, NewSerial: "S2", NewStart: 3,
	}}
	m.Readings = []meter.Reading{
		{ReadingID: "r1", Serial: "S1", Dial: 990, At: day(1)},
		{ReadingID: "r2", Serial: "S2", Dial: 8, At: day(3)},
	}

	rep := m.Query(day(1), day(3))
	if !rep.AllCertain {
		t.Fatalf("换表场景两段都应确定: %+v", rep.Segments)
	}
	// 旧表 990->995 = 5；新表 3->8 = 5；合计 10，而不是滚圈意义上的 18。
	if rep.TotalMin != 10 || rep.TotalMax != 10 {
		t.Fatalf("换表后应涨 10，得到 [%d,%d]", rep.TotalMin, rep.TotalMax)
	}
	if len(rep.Segments) != 2 {
		t.Fatalf("换表应产生两段，得到 %d 段", len(rep.Segments))
	}
}

// 与换表同刻的读数在时间线上带 old_meter/new_meter 归属标记。
func TestSameTimeReadingPhase(t *testing.T) {
	m := meter.NewMeter("M1", 100)
	m.KnownSerials["S1"] = true
	m.KnownSerials["S2"] = true
	m.Installs = []meter.Install{
		{Serial: "S1", StartValue: 0, At: day(0)},
		{Serial: "S2", StartValue: 0, At: day(2)},
	}
	m.Replacements = []meter.Replacement{{
		At: day(2), OldSerial: "S1", OldFinal: 995, NewSerial: "S2", NewStart: 0,
	}}
	m.Readings = []meter.Reading{
		{ReadingID: "old", Serial: "S1", Dial: 995, At: day(2)},
		{ReadingID: "new", Serial: "S2", Dial: 0, At: day(2)},
	}

	pts := m.BuildPoints()
	var phases []string
	for _, p := range pts {
		if p.Kind == "reading" {
			phases = append(phases, p.Phase)
		}
	}
	want := map[string]bool{"old_meter": false, "new_meter": false}
	for _, ph := range phases {
		if _, ok := want[ph]; ok {
			want[ph] = true
		}
	}
	if !want["old_meter"] || !want["new_meter"] {
		t.Fatalf("同刻读数应分别标注新旧表归属，得到 %v", phases)
	}
	// 排序：旧读数在换表终值锚点之前，新读数在新表起值锚点之后。
	var order []string
	for _, p := range pts {
		if p.At.Equal(day(2)) && p.Kind != "install" {
			order = append(order, p.Kind+"/"+p.Serial)
		}
	}
	joined := ""
	for _, o := range order {
		joined += o + "|"
	}
	// reading/S1 -> replacement_final/S1 -> replacement_start/S2 -> reading/S2
	if joined != "reading/S1|replacement_final/S1|replacement_start/S2|reading/S2|" {
		t.Fatalf("同刻排序不符合预期: %s", joined)
	}
}
