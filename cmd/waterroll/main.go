// waterroll 是滚圈水表的本地 HTTP 服务：数据落 JSON 文件，重启后可复现。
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

	"waterroll/internal/httpapi"
	"waterroll/internal/store"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "监听地址")
	dataPath := flag.String("data", "data.json", "JSON 数据文件路径")
	flag.Parse()

	st, err := store.New(*dataPath)
	if err != nil {
		log.Fatalf("打开数据文件 %s 失败: %v", *dataPath, err)
	}
	srv := &http.Server{
		Addr:              *addr,
		Handler:           httpapi.New(st).Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		log.Printf("waterroll 监听 %s，数据文件 %s", *addr, *dataPath)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("HTTP 服务异常: %v", err)
		}
	}()

	<-ctx.Done()
	log.Printf("收到退出信号，开始优雅关闭")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("优雅关闭失败: %v", err)
		os.Exit(1)
	}
	log.Printf("已关闭")
}
