// Command demo 在进程内启动服务并运行需求 1-5 的固定验收样例，
// 打印中文走查记录与 PASS/FAIL 断言；任何检查失败时以非零码退出。
//
//	go run ./cmd/demo
package main

import (
	"fmt"
	"net/http/httptest"
	"os"

	"receiptver/internal/api"
	"receiptver/internal/scenario"
	"receiptver/internal/service"
)

func main() {
	srv := httptest.NewServer(api.NewHandler(service.New()))
	defer srv.Close()

	fmt.Println("=== receiptver 教学量具凭条版本关系 · 本机验收样例 ===")
	fmt.Println("（进程内 HTTP 服务，无需额外依赖；等价于 `go test ./internal/scenario`）")
	rep := scenario.Run(srv.URL, os.Stdout)
	if rep.Failed > 0 {
		os.Exit(1)
	}
}
