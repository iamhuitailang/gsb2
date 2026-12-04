package scenario_test

import (
	"bytes"
	"net/http/httptest"
	"testing"

	"receiptver/internal/api"
	"receiptver/internal/scenario"
	"receiptver/internal/service"
)

// TestAcceptanceScenario 以真实 HTTP 栈（含路由、JSON、幂等缓存、并发处理）
// 执行需求 1-5 的完整固定样例，任何一条断言失败都会输出完整走查记录。
func TestAcceptanceScenario(t *testing.T) {
	srv := httptest.NewServer(api.NewHandler(service.New()))
	defer srv.Close()

	var buf bytes.Buffer
	rep := scenario.Run(srv.URL, &buf)
	if rep.Failed > 0 {
		t.Logf("验收走查输出:\n%s", buf.String())
		t.Fatalf("验收场景存在 %d 项失败（共 %d 项检查）", rep.Failed, rep.Checks)
	}
	t.Logf("验收场景全部通过：%d 项检查", rep.Checks)
}
