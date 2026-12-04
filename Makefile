# receiptver —— 教学量具凭条版本关系本机服务

.PHONY: help fmt vet build test race demo server seed-demo clean

help:
	@echo "make fmt       格式化代码"
	@echo "make vet       go vet"
	@echo "make build     编译全部包"
	@echo "make test      运行全部测试"
	@echo "make race      带竞态检测运行测试（并发确认重点）"
	@echo "make demo      运行需求1-5固定验收样例（带断言，非零退出表示失败）"
	@echo "make server    启动 HTTP 服务（空库，:8080）"
	@echo "make seed-demo 启动 HTTP 服务并写入需求5样例 BOX-DEMO"

fmt:
	gofmt -w .

vet:
	go vet ./...

build:
	go build ./...

test:
	go test ./...

race:
	go test -race ./...

demo:
	go run ./cmd/demo

server:
	go run ./cmd/server -addr 127.0.0.1:8080

seed-demo:
	go run ./cmd/server -addr 127.0.0.1:8080 -seed

clean:
	rm -rf bin/
