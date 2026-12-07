// 样例二：首尾两个读数同样是 990 和 8，但中间发生换表。
// 旧表 990->995 涨 5，新表 3->8 涨 5，合计 10 而不是滚圈意义上的 18。
// 同时演示：换表同刻读数必须声明归属、一笔更正失败不影响其他表、重启后复现。
//
// 运行：go test -v ./examples/replacement/
package replacement_test

import (
	"net/url"
	"testing"

	"waterroll/examples/internal/runner"
)

func TestReplacementBetweenSameReadings(t *testing.T) {
	srv := runner.Start(t)

	runner.Log(t, "建表 M-TWO：每日最大用量 100，初值 0")
	status, body := srv.Post("/v1/meters", map[string]any{
		"meter_no":        "M-TWO",
		"start_value":     0,
		"max_daily_usage": 100,
		"at":              "2026-01-01",
	})
	runner.AssertEqual(t, "建表状态码", status, 201)

	runner.Log(t, "旧表读数 990（2026-01-02）")
	status, body = srv.Post("/v1/readings", map[string]any{
		"meter_no": "M-TWO", "reading_id": "old-990", "dial": 990, "at": "2026-01-02",
	})
	runner.AssertEqual(t, "旧表首读录入", body["outcome"], "inserted")
	oldSerial := body["serial"].(string)

	runner.Log(t, "2026-01-05 换表：旧表终值 995，新表起值 3，序列号自动生成")
	status, body = srv.Post("/v1/replacements", map[string]any{
		"meter_no": "M-TWO", "at": "2026-01-05", "old_final": 995, "new_start": 3,
	})
	runner.AssertEqual(t, "换表状态码", status, 201)
	newSerial := body["new_serial"].(string)

	runner.Log(t, "换表同刻传读数却不指定序列号：必须报错，要求说明属于旧表还是新表")
	status, body = srv.Post("/v1/readings", map[string]any{
		"meter_no": "M-TWO", "reading_id": "amb", "dial": 995, "at": "2026-01-05",
	})
	runner.AssertEqual(t, "同刻缺序列号被拒", status, 400)
	t.Logf("  -> 服务返回：%s", body["error"])

	runner.Log(t, "同刻分别显式指定旧表/新表序列号：两条读数都接受，并带归属标记")
	status, body = srv.Post("/v1/readings", map[string]any{
		"meter_no": "M-TWO", "reading_id": "same-old", "serial": oldSerial,
		"dial": 995, "at": "2026-01-05",
	})
	runner.AssertEqual(t, "旧表同刻读数", body["outcome"], "inserted")
	status, body = srv.Post("/v1/readings", map[string]any{
		"meter_no": "M-TWO", "reading_id": "same-new", "serial": newSerial,
		"dial": 3, "at": "2026-01-05",
	})
	runner.AssertEqual(t, "新表同刻读数", body["outcome"], "inserted")

	status, body = srv.Get("/v1/meters/M-TWO/timeline", nil)
	phases := map[string]bool{}
	for _, p := range body["points"].([]any) {
		pt := p.(map[string]any)
		if pt["phase"] != nil {
			phases[pt["phase"].(string)] = true
		}
	}
	runner.AssertEqual(t, "时间线含旧表归属标记", phases["old_meter"], true)
	runner.AssertEqual(t, "时间线含新表归属标记", phases["new_meter"], true)

	runner.Log(t, "新表读数 8（2026-01-08）：首尾两个刻度仍是 990 和 8，但中间换过表")
	status, body = srv.Post("/v1/readings", map[string]any{
		"meter_no": "M-TWO", "reading_id": "new-8", "dial": 8, "at": "2026-01-08",
	})
	runner.AssertEqual(t, "新表读数录入", body["outcome"], "inserted")

	runner.Log(t, "查询全程消耗：旧表 990->995=5，新表 3->8=5，合计 10（不是 18）")
	q := url.Values{"from": {"2026-01-02"}, "to": {"2026-01-08"}}
	status, body = srv.Get("/v1/meters/M-TWO/consumption", q)
	runner.AssertEqual(t, "查询状态码", status, 200)
	runner.AssertEqual(t, "全部段可确定", body["all_certain"], true)
	runner.AssertEqual(t, "换表后总消耗", body["total_min"], float64(10))
	segments := body["segments"].([]any)
	runner.AssertEqual(t, "换表把时间线切成两段", len(segments), 2)
	t.Logf("  -> 段1 旧表序列号 %s 涨 5；段2 新表序列号 %s 涨 5", oldSerial, newSerial)

	runner.Log(t, "批量录入：一笔非法更正失败，另一张表 M-OK 的结果不受影响")
	status, body = srv.Post("/v1/readings/batch", []map[string]any{
		// 同编号改成越界刻度 1000：这一笔失败。
		{"meter_no": "M-TWO", "reading_id": "new-8", "dial": 1000, "at": "2026-01-08"},
		// 另一张表的正常录入：独立成功。
		{"meter_no": "M-OK", "reading_id": "ok-1", "dial": 42, "at": "2026-01-08"},
	})
	runner.AssertEqual(t, "批量整体状态码", status, 200)
	runner.AssertEqual(t, "失败项数量", len(body["errors"].([]any)), 1)
	runner.AssertEqual(t, "成功项数量", len(body["results"].([]any)), 1)
	status, body = srv.Get("/v1/meters/M-TWO/consumption", q)
	runner.AssertEqual(t, "失败更正不影响 M-TWO 结果", body["total_min"], float64(10))
	status, body = srv.Get("/v1/meters/M-OK/consumption",
		url.Values{"from": {"2026-01-08"}, "to": {"2026-01-09"}})
	runner.AssertEqual(t, "M-OK 独立录入可查询", body["end_anchor"].(map[string]any)["dial"], float64(42))

	runner.Log(t, "重启服务进程：换表事件、归属标记与 10 的结论必须原样复现")
	srv.Restart()
	status, body = srv.Get("/v1/meters/M-TWO/consumption", q)
	runner.AssertEqual(t, "重启后结论一致", body["total_min"], float64(10))
	runner.AssertEqual(t, "重启后仍全部确定", body["all_certain"], true)
	runner.AssertEqual(t, "重启后仍是两段", len(body["segments"].([]any)), 2)
	status, body = srv.Get("/v1/meters/M-TWO/timeline", nil)
	phases = map[string]bool{}
	for _, p := range body["points"].([]any) {
		pt := p.(map[string]any)
		if pt["phase"] != nil {
			phases[pt["phase"].(string)] = true
		}
	}
	runner.AssertEqual(t, "重启后归属标记仍在", phases["old_meter"] && phases["new_meter"], true)
	t.Log("  -> 重启复现成功")
}
