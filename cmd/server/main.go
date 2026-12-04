// Command receiptver-server 启动本机凭条版本关系测试服务。
//
//	go run ./cmd/server                 # 监听 127.0.0.1:8080，空库
//	go run ./cmd/server -seed           # 启动并写入需求5固定样例（BOX-DEMO）
//	go run ./cmd/server -addr :9090
package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"receiptver/internal/api"
	"receiptver/internal/seed"
	"receiptver/internal/service"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "监听地址")
	withSeed := flag.Bool("seed", false, "启动时写入需求5的固定样例数据（BOX-DEMO）")
	flag.Parse()

	svc := service.New()
	if *withSeed {
		if err := seed.Load(svc); err != nil {
			log.Fatalf("写入样例数据失败: %v", err)
		}
		log.Printf("已写入需求5样例：BOX-DEMO（RCP-0001 引用 LIST-V1，已归回 GL-CALIPER-OLD 一件）")
	}

	handler := api.Logging(api.NewHandler(svc))
	srv := &http.Server{
		Addr:              *addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go func() {
		log.Printf("receiptver 凭条版本服务已启动: http://%s", *addr)
		log.Printf("健康检查: curl http://%s/healthz", *addr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("HTTP 服务错误: %v", err)
		}
	}()

	<-ctx.Done()
	log.Println("收到退出信号，开始优雅停机 ...")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("优雅停机失败: %v", err)
	}
	log.Println("已退出")
}
