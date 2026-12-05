// relicsd 是文物见本关系服务的入口。
// 数据保存在 --data 目录下的只追加事件日志 events.log 中，重启后自动重放。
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

	"relics/internal/httpapi"
	"relics/internal/store"
)

func main() {
	addr := flag.String("addr", ":8080", "HTTP 监听地址")
	dataDir := flag.String("data", "./data", "事件日志目录")
	flag.Parse()

	st, err := store.Open(*dataDir)
	if err != nil {
		log.Fatalf("打开存储失败: %v", err)
	}
	defer st.Close()

	// 事件日志持久化失败属于致命错误：先让在途请求收尾，再以非零码退出，
	// 由编排层重启进程并从日志重放恢复，避免在磁盘状态不确定时继续写入。
	fatalCh := make(chan error, 1)
	srv := &http.Server{
		Addr:              *addr,
		Handler:           httpapi.NewServer(st).WithFatalHook(func(e error) { fatalCh <- e }).Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		log.Printf("relicsd 监听 %s，数据目录 %s", *addr, *dataDir)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("HTTP 服务失败: %v", err)
		}
	}()

	select {
	case <-ctx.Done():
		log.Println("收到退出信号，正在关闭…")
	case fatalErr := <-fatalCh:
		log.Printf("存储致命错误，触发优雅退出: %v", fatalErr)
		defer os.Exit(1)
	}
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("优雅关闭失败: %v", err)
	}
	if err := st.Close(); err != nil {
		log.Printf("关闭存储失败: %v", err)
	}
}
