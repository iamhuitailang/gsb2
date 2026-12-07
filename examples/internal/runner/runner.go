// Package runner 为可运行样例提供：拉起服务子进程、HTTP 调用、断言与重启控制。
package runner

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Server 是一个运行在子进程里的 waterroll 服务。
type Server struct {
	t        *testing.T
	baseURL  string
	dataPath string
	cmd      *exec.Cmd
	binPath  string
	addr     string
}

// freePort 向系统要一个当前空闲的本地端口。
func freePort(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("获取空闲端口失败: %v", err)
	}
	defer l.Close()
	return l.Addr().String()
}

// repoRoot 从测试工作目录向上找 go.mod，定位仓库根。
func repoRoot(t *testing.T) string {
	t.Helper()
	dir, err := os.Getwd()
	if err != nil {
		t.Fatalf("取工作目录失败: %v", err)
	}
	for {
		if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatal("未找到仓库根（go.mod）")
		}
		dir = parent
	}
}

// Start 在临时目录里编译并启动一个服务子进程。
func Start(t *testing.T) *Server {
	t.Helper()
	root := repoRoot(t)
	binPath := filepath.Join(t.TempDir(), "waterroll")
	build := exec.Command("go", "build", "-o", binPath, "./cmd/waterroll")
	build.Dir = root
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("编译服务失败: %v\n%s", err, out)
	}

	addr := freePort(t)
	dataPath := filepath.Join(t.TempDir(), "data.json")
	s := &Server{t: t, addr: addr, dataPath: dataPath, binPath: binPath}
	s.start()
	s.waitReady()
	return s
}

func (s *Server) start() {
	s.cmd = exec.Command(s.binPath, "-addr", s.addr, "-data", s.dataPath)
	s.cmd.Stdout = os.Stdout
	s.cmd.Stderr = os.Stderr
	if err := s.cmd.Start(); err != nil {
		s.t.Fatalf("启动服务失败: %v", err)
	}
	s.baseURL = "http://" + s.addr
	s.t.Cleanup(func() { _ = s.Stop() })
}

func (s *Server) waitReady() {
	deadline := time.Now().Add(10 * time.Second)
	client := &http.Client{Timeout: time.Second}
	for time.Now().Before(deadline) {
		resp, err := client.Get(s.baseURL + "/healthz")
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return
			}
		}
		time.Sleep(50 * time.Millisecond)
	}
	s.t.Fatal("服务在 10s 内未就绪")
}

// Stop 终止服务子进程。
func (s *Server) Stop() error {
	if s.cmd == nil || s.cmd.Process == nil {
		return nil
	}
	_ = s.cmd.Process.Signal(os.Interrupt)
	done := make(chan error, 1)
	go func() { done <- s.cmd.Wait() }()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		_ = s.cmd.Process.Kill()
		<-done
	}
	s.cmd = nil
	return nil
}

// Restart 用同一份数据文件重启服务，验证持久化复现。
func (s *Server) Restart() {
	s.t.Helper()
	if err := s.Stop(); err != nil {
		s.t.Fatalf("停止服务失败: %v", err)
	}
	s.start()
	s.waitReady()
}

// Post 发 POST JSON，返回状态码与解析后的响应体。
func (s *Server) Post(path string, body any) (int, map[string]any) {
	s.t.Helper()
	buf, err := json.Marshal(body)
	if err != nil {
		s.t.Fatalf("编码请求失败: %v", err)
	}
	resp, err := http.Post(s.baseURL+path, "application/json", bytes.NewReader(buf))
	if err != nil {
		s.t.Fatalf("POST %s 失败: %v", path, err)
	}
	defer resp.Body.Close()
	return resp.StatusCode, decode(s.t, resp.Body)
}

// Get 发 GET 请求，query 可为 nil。
func (s *Server) Get(path string, query url.Values) (int, map[string]any) {
	s.t.Helper()
	full := s.baseURL + path
	if len(query) > 0 {
		full += "?" + query.Encode()
	}
	resp, err := http.Get(full)
	if err != nil {
		s.t.Fatalf("GET %s 失败: %v", full, err)
	}
	defer resp.Body.Close()
	return resp.StatusCode, decode(s.t, resp.Body)
}

func decode(t *testing.T, r io.Reader) map[string]any {
	t.Helper()
	raw, err := io.ReadAll(r)
	if err != nil {
		t.Fatalf("读取响应失败: %v", err)
	}
	var out map[string]any
	if len(bytes.TrimSpace(raw)) == 0 {
		return map[string]any{}
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("响应不是 JSON: %v\n%s", err, raw)
	}
	return out
}

// AssertEqual 失败即终止样例，并给出可读的中文说明。
func AssertEqual(t *testing.T, label string, got, want any) {
	t.Helper()
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("断言失败 [%s]：期望 %v，实际 %v", label, want, got)
	}
}

// Log 打印带标题的步骤说明。
func Log(t *testing.T, format string, args ...any) {
	t.Helper()
	t.Logf("\n=== %s ===", strings.TrimSpace(fmt.Sprintf(format, args...)))
}
