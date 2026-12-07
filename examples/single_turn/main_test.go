// 样例一：同一只表从 990 走到 8，能确定过了一整圈，消耗应涨 18。
// 同时演示：重复读数幂等、读数更正留存旧值、长间隔无法确认圈数、重启后复现。
//
// 运行：go test -v ./examples/single_turn/
package single_turn_test

import (
	"net/url"
	"testing"

	"waterroll/examples/internal/runner"
)

func TestSingleMeterFullTurn(t *testing.T) {
	srv := runner.Start(t)

	runner.Log(t, "建表 M-ONE：每日最大用量 100，台面刻度 0..999，初值 0")
	status, body := srv.Post("/v1/meters", map[string]any{
		"meter_no":        "M-ONE",
		"start_value":     0,
		"max_daily_usage": 100,
		"at":              "2026-01-01",
	})
	runner.AssertEqual(t, "建表状态码", status, 201)

	runner.Log(t, "录入首条读数 990（2026-01-02）")
	status, body = srv.Post("/v1/readings", map[string]any{
		"meter_no": "M-ONE", "reading_id": "r-990", "dial": 990, "at": "2026-01-02",
	})
	runner.AssertEqual(t, "首条录入结果", body["outcome"], "inserted")

	runner.Log(t, "同样的编号与内容再传一次：识别为重复，不产生第二条")
	status, body = srv.Post("/v1/readings", map[string]any{
		"meter_no": "M-ONE", "reading_id": "r-990", "dial": 990, "at": "2026-01-02",
	})
	runner.AssertEqual(t, "重复录入结果", body["outcome"], "duplicate")

	runner.Log(t, "录入读数 8（2026-01-03）：与 990 间隔一天，预算只够 100，装不下第二圈")
	status, body = srv.Post("/v1/readings", map[string]any{
		"meter_no": "M-ONE", "reading_id": "r-8", "dial": 8, "at": "2026-01-03",
	})
	runner.AssertEqual(t, "第二条录入结果", body["outcome"], "inserted")

	runner.Log(t, "查询 2026-01-02 到 2026-01-03 的消耗：990 -> 8 确定过一圈，应涨 18")
	q := url.Values{"from": {"2026-01-02"}, "to": {"2026-01-03"}}
	status, body = srv.Get("/v1/meters/M-ONE/consumption", q)
	runner.AssertEqual(t, "查询状态码", status, 200)
	runner.AssertEqual(t, "全部段可确定", body["all_certain"], true)
	runner.AssertEqual(t, "总消耗下界", body["total_min"], float64(18))
	runner.AssertEqual(t, "总消耗上界", body["total_max"], float64(18))
	t.Logf("  -> total_min=total_max=18，段内 min_consumption=(8-990) mod 1000=18")

	runner.Log(t, "补录一条 60 天后的读数 8：间隔太长，预算内容得下整圈，必须标不确定")
	status, body = srv.Post("/v1/readings", map[string]any{
		"meter_no": "M-ONE", "reading_id": "r-far", "dial": 8, "at": "2026-03-04",
	})
	runner.AssertEqual(t, "补录结果", body["outcome"], "inserted")
	// 从 01-04 起查，避免把左侧 01-02->01-03 的跨边界段延伸进来，只看长间隔这一段 8->8。
	q = url.Values{"from": {"2026-01-04"}, "to": {"2026-03-04"}}
	status, body = srv.Get("/v1/meters/M-ONE/consumption", q)
	runner.AssertEqual(t, "长间隔存在不确定段", body["all_certain"], false)
	runner.AssertEqual(t, "同刻度长间隔最小增量为 0", body["total_min"], float64(0))
	// 60 天、日用量 100 => 预算 6000；最小增量 0，最多还能多跑 6 个整圈。
	runner.AssertEqual(t, "长间隔上界含多个整圈", body["total_max"], float64(6000))
	t.Logf("  -> 不擅自只算一次：total_min=0，total_max=6000，由 max_extra_turns 表达可能多跑的圈数")

	runner.Log(t, "更正 r-8：把读数 8 改成 9（同编号不同内容），旧值必须留存")
	status, body = srv.Post("/v1/readings", map[string]any{
		"meter_no": "M-ONE", "reading_id": "r-8", "dial": 9, "at": "2026-01-03",
	})
	runner.AssertEqual(t, "更正结果", body["outcome"], "corrected")
	status, body = srv.Get("/v1/meters/M-ONE/corrections", nil)
	corrections := body["corrections"].([]any)
	first := corrections[0].(map[string]any)
	runner.AssertEqual(t, "更正历史留存旧刻度", first["old_dial"], float64(8))
	runner.AssertEqual(t, "更正历史记录新刻度", first["new_dial"], float64(9))

	runner.Log(t, "更正后重算：990 -> 9 确定过一圈，应涨 19")
	// 终点取 01-03 中午：窗口内最后锚点仍是当天读数 9，向后续延的远锚点段标记 partial，
	// 这里只断言完全落在窗口内的首段（990->9）增量为 19。
	q = url.Values{"from": {"2026-01-02T00:00:00Z"}, "to": {"2026-01-03T12:00:00Z"}}
	status, body = srv.Get("/v1/meters/M-ONE/consumption", q)
	segs := body["segments"].([]any)
	full := segs[0].(map[string]any)
	runner.AssertEqual(t, "首段非延伸段", full["partial"], false)
	runner.AssertEqual(t, "更正后首段增量 19", full["min_consumption"], float64(19))

	runner.Log(t, "重启服务进程（数据文件不变），查询结果必须原样复现")
	srv.Restart()
	status, body = srv.Get("/v1/meters/M-ONE/consumption", q)
	segs = body["segments"].([]any)
	runner.AssertEqual(t, "重启后首段仍可确定", segs[0].(map[string]any)["certain"], true)
	runner.AssertEqual(t, "重启后首段增量一致", segs[0].(map[string]any)["min_consumption"], float64(19))
	status, body = srv.Get("/v1/meters/M-ONE/corrections", nil)
	runner.AssertEqual(t, "重启后更正历史仍在", len(body["corrections"].([]any)), 1)
	t.Log("  -> 重启复现成功")
}
