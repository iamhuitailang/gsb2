package store_test

import (
	"path/filepath"
	"testing"
	"time"

	"waterroll/internal/store"
)

func day(n int) time.Time {
	return time.Date(2026, 1, 1+n, 0, 0, 0, 0, time.UTC)
}

func newTestStore(t *testing.T) *store.Store {
	t.Helper()
	st, err := store.New(filepath.Join(t.TempDir(), "data.json"))
	if err != nil {
		t.Fatalf("打开存储失败: %v", err)
	}
	return st
}

func createMeter(t *testing.T, st *store.Store, no string) {
	t.Helper()
	if _, err := st.CreateMeter(store.CreateMeterInput{
		MeterNo:       no,
		StartValue:    0,
		MaxDailyUsage: 100,
		At:            day(0),
	}); err != nil {
		t.Fatalf("建表失败: %v", err)
	}
}

func TestDuplicateAndCorrection(t *testing.T) {
	st := newTestStore(t)
	createMeter(t, st, "M1")

	in := store.ReadingInput{MeterNo: "M1", ReadingID: "r1", Dial: 100, At: day(1)}
	r1, err := st.AddReading(in)
	if err != nil {
		t.Fatalf("首次录入失败: %v", err)
	}
	if r1.Outcome != "inserted" {
		t.Fatalf("首次应为 inserted，得到 %s", r1.Outcome)
	}

	// 相同编号同内容：重复。
	r2, err := st.AddReading(in)
	if err != nil {
		t.Fatalf("重复录入不应报错: %v", err)
	}
	if r2.Outcome != "duplicate" {
		t.Fatalf("同编号同内容应为 duplicate，得到 %s", r2.Outcome)
	}

	// 相同编号不同内容：更正，旧值留存。
	r3, err := st.AddReading(store.ReadingInput{MeterNo: "M1", ReadingID: "r1", Dial: 120, At: day(1)})
	if err != nil {
		t.Fatalf("更正失败: %v", err)
	}
	if r3.Outcome != "corrected" || r3.Dial != 120 {
		t.Fatalf("更正结果异常: %+v", r3)
	}
	cs, err := st.Corrections("M1")
	if err != nil {
		t.Fatalf("读取更正历史失败: %v", err)
	}
	if len(cs) != 1 || cs[0].OldDial != 100 || cs[0].NewDial != 120 {
		t.Fatalf("更正历史应留存旧值 100，得到 %+v", cs)
	}

	// 已被更正的编号不能再次复用。
	if _, err := st.AddReading(store.ReadingInput{
		MeterNo: "M1", ReadingID: "r1", Dial: 130, At: day(1),
	}); err == nil {
		t.Fatal("复用已更正编号应失败")
	}
}

func TestBackfillAndCorrectionFailureKeepsOriginal(t *testing.T) {
	st := newTestStore(t)
	createMeter(t, st, "M1")

	if _, err := st.AddReading(store.ReadingInput{
		MeterNo: "M1", ReadingID: "r1", Dial: 100, At: day(10), // 晚于当前时间即补录
	}); err != nil {
		t.Fatalf("补录失败: %v", err)
	}
	// 非法刻度的更正必须失败，且原读数保持不变。
	if _, err := st.AddReading(store.ReadingInput{
		MeterNo: "M1", ReadingID: "r1", Dial: 1000, At: day(10),
	}); err == nil {
		t.Fatal("越界刻度的更正应失败")
	}
	m, err := st.GetMeter("M1")
	if err != nil {
		t.Fatalf("取表失败: %v", err)
	}
	if len(m.Readings) != 1 || m.Readings[0].Dial != 100 || m.Readings[0].ReplacedBy != "" {
		t.Fatalf("更正失败后原读数应原样保留，得到 %+v", m.Readings)
	}
}

func TestReplacementSameTimeRequiresSerial(t *testing.T) {
	st := newTestStore(t)
	createMeter(t, st, "M1")

	if _, err := st.AddReading(store.ReadingInput{
		MeterNo: "M1", ReadingID: "r1", Dial: 900, At: day(1),
	}); err != nil {
		t.Fatalf("录入失败: %v", err)
	}
	rep, err := st.AddReplacement(store.ReplacementInput{
		MeterNo: "M1", At: day(2), OldFinal: 995, NewStart: 3,
	})
	if err != nil {
		t.Fatalf("换表失败: %v", err)
	}

	// 同刻读数不指定序列号：拒绝，要求说明归属。
	if _, err := st.AddReading(store.ReadingInput{
		MeterNo: "M1", ReadingID: "r2", Dial: 995, At: day(2),
	}); err == nil {
		t.Fatal("换表同刻不指定序列号应被拒绝")
	}
	// 指定旧表序列号：接受并归属旧表。
	old, err := st.AddReading(store.ReadingInput{
		MeterNo: "M1", ReadingID: "r2", Serial: rep.OldSerial, Dial: 995, At: day(2),
	})
	if err != nil {
		t.Fatalf("旧表同刻读数应接受: %v", err)
	}
	if old.Serial != rep.OldSerial {
		t.Fatalf("应归属旧表，得到 %s", old.Serial)
	}
	// 指定新表序列号：接受并归属新表。
	newR, err := st.AddReading(store.ReadingInput{
		MeterNo: "M1", ReadingID: "r3", Serial: rep.NewSerial, Dial: 3, At: day(2),
	})
	if err != nil {
		t.Fatalf("新表同刻读数应接受: %v", err)
	}
	if newR.Serial != rep.NewSerial {
		t.Fatalf("应归属新表，得到 %s", newR.Serial)
	}
}

func TestBatchIsolation(t *testing.T) {
	st := newTestStore(t)
	createMeter(t, st, "M1")
	createMeter(t, st, "M2")

	res := st.AddReadings([]store.ReadingInput{
		{MeterNo: "M1", ReadingID: "a", Dial: 10, At: day(1)},
		{MeterNo: "M2", ReadingID: "b", Dial: 9999, At: day(1)}, // 非法，单项失败
		{MeterNo: "M2", ReadingID: "c", Dial: 20, At: day(1)},
		{MeterNo: "M3", ReadingID: "d", Dial: 5, At: day(1)}, // 自动建表也应成功
	})
	if len(res.Errors) != 1 {
		t.Fatalf("应恰好一项失败，得到 %+v", res.Errors)
	}
	if res.Errors[0].ReadingID != "b" {
		t.Fatalf("失败项应是 b，得到 %+v", res.Errors[0])
	}
	if len(res.Results) != 3 {
		t.Fatalf("其余三项应独立成功，得到 %d 项", len(res.Results))
	}
	if _, err := st.GetMeter("M3"); err != nil {
		t.Fatalf("M3 应已自动建表: %v", err)
	}
}

func TestPersistenceRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "data.json")
	st, err := store.New(path)
	if err != nil {
		t.Fatalf("打开存储失败: %v", err)
	}
	createMeter(t, st, "M1")
	if _, err := st.AddReading(store.ReadingInput{
		MeterNo: "M1", ReadingID: "r1", Dial: 990, At: day(1),
	}); err != nil {
		t.Fatalf("录入失败: %v", err)
	}
	if _, err := st.AddReading(store.ReadingInput{
		MeterNo: "M1", ReadingID: "r1", Dial: 991, At: day(1),
	}); err != nil {
		t.Fatalf("更正失败: %v", err)
	}

	// 重新打开同一数据文件，模拟服务重启。
	st2, err := store.New(path)
	if err != nil {
		t.Fatalf("重新打开存储失败: %v", err)
	}
	rep, err := st2.Query("M1", day(1), day(1))
	if err != nil {
		t.Fatalf("重启后查询失败: %v", err)
	}
	if rep.EndAnchor == nil || rep.EndAnchor.Dial != 991 {
		t.Fatalf("重启后应读到更正后的 991，得到 %+v", rep.EndAnchor)
	}
	cs, _ := st2.Corrections("M1")
	if len(cs) != 1 || cs[0].OldDial != 990 {
		t.Fatalf("重启后更正历史应保留旧值 990，得到 %+v", cs)
	}
}

func TestReplacementConsumption(t *testing.T) {
	st := newTestStore(t)
	createMeter(t, st, "M1")
	if _, err := st.AddReading(store.ReadingInput{
		MeterNo: "M1", ReadingID: "r1", Dial: 990, At: day(1),
	}); err != nil {
		t.Fatalf("录入失败: %v", err)
	}
	if _, err := st.AddReplacement(store.ReplacementInput{
		MeterNo: "M1", At: day(2), OldFinal: 995, NewStart: 3,
	}); err != nil {
		t.Fatalf("换表失败: %v", err)
	}
	if _, err := st.AddReading(store.ReadingInput{
		MeterNo: "M1", ReadingID: "r2", Dial: 8, At: day(3),
	}); err != nil {
		t.Fatalf("新表录入失败: %v", err)
	}
	rep, err := st.Query("M1", day(1), day(3))
	if err != nil {
		t.Fatalf("查询失败: %v", err)
	}
	// 旧表 990->995=5，新表 3->8=5，合计 10；同两个刻度在不换表时本应是 18。
	if rep.TotalMin != 10 || !rep.AllCertain {
		t.Fatalf("换表场景应得确定的 10，得到 %+v", rep)
	}
}
