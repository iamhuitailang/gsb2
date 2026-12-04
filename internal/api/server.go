// Package api 提供凭条版本关系服务的 HTTP/JSON 接口。
//
// 所有写接口支持 Idempotency-Key 请求头（或请求体 idempotency_key 字段）：
// 同一 key + 同一请求指纹的重发直接返回首次缓存的状态码与响应体（字节级一致）；
// 同 key 不同请求体返回 409 IDEMPOTENCY_KEY_REUSED。
package api

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"runtime/debug"
	"sync"
	"time"

	"receiptver/internal/service"
)

// Handler 持有服务用例与幂等缓存。
type Handler struct {
	svc  *service.Service
	idem *idemStore
}

// NewHandler 构造路由处理器（含 panic 恢复）。
func NewHandler(svc *service.Service) http.Handler {
	h := &Handler{svc: svc, idem: newIdemStore()}
	mux := http.NewServeMux()

	mux.HandleFunc("GET /healthz", h.health)

	mux.HandleFunc("POST /api/v1/boxes", h.createBox)
	mux.HandleFunc("GET /api/v1/boxes", h.listBoxes)
	mux.HandleFunc("GET /api/v1/boxes/{boxID}", h.getBox)
	mux.HandleFunc("GET /api/v1/boxes/{boxID}/visible", h.visibleAt)
	mux.HandleFunc("GET /api/v1/boxes/{boxID}/versions", h.listVersions)
	mux.HandleFunc("GET /api/v1/boxes/{boxID}/outstanding", h.outstanding)
	mux.HandleFunc("GET /api/v1/boxes/{boxID}/chain", h.boxChain)
	mux.HandleFunc("POST /api/v1/boxes/{boxID}/manifests", h.publishManifest)
	mux.HandleFunc("GET /api/v1/boxes/{boxID}/manifests/{revision}", h.getManifest)
	mux.HandleFunc("POST /api/v1/boxes/{boxID}/returns", h.boxReturn)

	mux.HandleFunc("POST /api/v1/receipts", h.issueReceipt)
	mux.HandleFunc("GET /api/v1/receipts", h.listReceipts)
	mux.HandleFunc("GET /api/v1/receipts/{id}", h.getReceipt)
	mux.HandleFunc("POST /api/v1/receipts/{id}/returns", h.receiptReturn)
	mux.HandleFunc("POST /api/v1/receipts/{id}/confirm", h.confirmReceipt)

	mux.HandleFunc("GET /api/v1/chain", h.chain)
	mux.HandleFunc("GET /api/v1/chain/verify", h.verifyChain)

	return Recover(mux)
}

// ---------- 响应工具 ----------

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	_ = enc.Encode(v)
}

func writeServiceError(w http.ResponseWriter, e *service.Error) {
	writeJSON(w, e.Status, map[string]any{"error": e})
}

// recorder 同时把响应写入底层 ResponseWriter 与缓冲区，缓冲区用于幂等缓存。
type recorder struct {
	http.ResponseWriter
	status        int
	buf           bytes.Buffer
	headerWritten bool
}

func (r *recorder) WriteHeader(code int) {
	if !r.headerWritten {
		r.status = code
		r.headerWritten = true
	}
	r.ResponseWriter.WriteHeader(code)
}

func (r *recorder) Write(p []byte) (int, error) {
	if !r.headerWritten {
		r.WriteHeader(http.StatusOK)
	}
	r.buf.Write(p)
	return r.ResponseWriter.Write(p)
}

// idemEntry 是首次请求的缓存响应。
type idemEntry struct {
	fp          string
	status      int
	body        []byte
	contentType string
}

type idemStore struct {
	mu sync.Mutex
	m  map[string]*idemEntry
}

func newIdemStore() *idemStore { return &idemStore{m: map[string]*idemEntry{}} }

func (s *idemStore) get(key string) *idemEntry {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.m[key]
}

func (s *idemStore) put(key, fp string, status int, body []byte, contentType string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.m[key] = &idemEntry{fp: fp, status: status, body: append([]byte(nil), body...), contentType: contentType}
}

// idemCarrier 由携带 idempotency_key 字段的请求结构实现。
type idemCarrier interface {
	GetIdempotencyKey() string
	SetIdempotencyKey(string)
}

// runJSON 读取并解码 JSON 请求体，处理幂等重放，然后执行 fn 并写出响应。
func (h *Handler) runJSON(w http.ResponseWriter, r *http.Request, req any, okStatus int, fn func() (any, *service.Error)) {
	raw, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
	if err != nil {
		writeServiceError(w, service.NewError(400, "BAD_REQUEST", "读取请求体失败: "+err.Error(), nil))
		return
	}
	if len(bytes.TrimSpace(raw)) > 0 {
		if err := json.Unmarshal(raw, req); err != nil {
			writeServiceError(w, service.NewError(400, "INVALID_JSON", "请求体不是合法 JSON: "+err.Error(), nil))
			return
		}
	}

	key := r.Header.Get("Idempotency-Key")
	if key == "" {
		if c, ok := req.(idemCarrier); ok {
			key = c.GetIdempotencyKey()
		}
	}
	fpSum := sha256.Sum256([]byte(r.Method + "\x00" + r.URL.Path + "\x00" + string(raw)))
	fp := hex.EncodeToString(fpSum[:])

	if key != "" {
		if entry := h.idem.get(key); entry != nil {
			if entry.fp != fp {
				writeServiceError(w, service.NewError(409, "IDEMPOTENCY_KEY_REUSED",
					"同一个 Idempotency-Key 被用于不同的请求内容；请为新请求生成新的 key", nil))
				return
			}
			w.Header().Set("Content-Type", entry.contentType)
			w.WriteHeader(entry.status)
			_, _ = w.Write(entry.body)
			return
		}
		if c, ok := req.(idemCarrier); ok {
			c.SetIdempotencyKey(key)
		}
	}

	rec := &recorder{ResponseWriter: w, status: http.StatusOK}
	payload, appErr := fn()
	if appErr != nil {
		writeServiceError(rec, appErr)
	} else {
		writeJSON(rec, okStatus, payload)
	}
	if key != "" {
		h.idem.put(key, fp, rec.status, rec.buf.Bytes(), rec.Header().Get("Content-Type"))
	}
}

func parseAt(w http.ResponseWriter, r *http.Request) (*time.Time, bool) {
	q := r.URL.Query().Get("at")
	if q == "" {
		return nil, true
	}
	t, err := time.Parse(time.RFC3339, q)
	if err != nil {
		writeServiceError(w, service.NewError(400, "INVALID_AT",
			"at 查询参数需为 RFC3339 时间，例如 2026-03-02T12:00:00+08:00", nil))
		return nil, false
	}
	return &t, true
}

func parseIntQuery(r *http.Request, key string, def int) int {
	v := r.URL.Query().Get(key)
	if v == "" {
		return def
	}
	n := 0
	for _, c := range v {
		if c < '0' || c > '9' {
			return def
		}
		n = n*10 + int(c-'0')
	}
	return n
}

// ---------- 基础设施 ----------

func (h *Handler) health(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":  "ok",
		"service": "receiptver",
		"time":    time.Now().Format(time.RFC3339),
	})
}

// ---------- 测量箱 ----------

func (h *Handler) createBox(w http.ResponseWriter, r *http.Request) {
	var req service.CreateBoxRequest
	h.runJSON(w, r, &req, http.StatusCreated, func() (any, *service.Error) {
		b, err := h.svc.CreateBox(req)
		if err != nil {
			return nil, err
		}
		return b, nil
	})
}

func (h *Handler) listBoxes(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"boxes": h.svc.ListBoxes()})
}

func (h *Handler) getBox(w http.ResponseWriter, r *http.Request) {
	b, err := h.svc.GetBox(r.PathValue("boxID"))
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, b)
}

func (h *Handler) visibleAt(w http.ResponseWriter, r *http.Request) {
	at, ok := parseAt(w, r)
	if !ok {
		return
	}
	res, err := h.svc.VisibleAt(r.PathValue("boxID"), at)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) listVersions(w http.ResponseWriter, r *http.Request) {
	list, err := h.svc.ListVersions(r.PathValue("boxID"))
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"box_id": r.PathValue("boxID"), "versions": list})
}

func (h *Handler) outstanding(w http.ResponseWriter, r *http.Request) {
	res, err := h.svc.Outstanding(r.PathValue("boxID"))
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) boxChain(w http.ResponseWriter, r *http.Request) {
	limit := parseIntQuery(r, "limit", 0)
	events := h.svc.Chain(r.PathValue("boxID"), "", limit)
	writeJSON(w, http.StatusOK, map[string]any{"box_id": r.PathValue("boxID"), "count": len(events), "events": events})
}

// ---------- 清单版本 ----------

func (h *Handler) publishManifest(w http.ResponseWriter, r *http.Request) {
	var req service.PublishManifestRequest
	h.runJSON(w, r, &req, http.StatusCreated, func() (any, *service.Error) {
		m, err := h.svc.PublishManifest(r.PathValue("boxID"), req)
		if err != nil {
			return nil, err
		}
		return m, nil
	})
}

func (h *Handler) getManifest(w http.ResponseWriter, r *http.Request) {
	m, err := h.svc.GetManifest(r.PathValue("boxID"), r.PathValue("revision"))
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, m)
}

// ---------- 归还 ----------

func (h *Handler) receiptReturn(w http.ResponseWriter, r *http.Request) {
	var req service.ReturnItemsRequest
	h.runJSON(w, r, &req, http.StatusOK, func() (any, *service.Error) {
		res, err := h.svc.ReceiptReturn(r.PathValue("id"), req)
		if err != nil {
			return nil, err
		}
		return res, nil
	})
}

func (h *Handler) boxReturn(w http.ResponseWriter, r *http.Request) {
	var req service.BoxReturnRequest
	h.runJSON(w, r, &req, http.StatusOK, func() (any, *service.Error) {
		res, err := h.svc.BoxReturn(r.PathValue("boxID"), req)
		if err != nil {
			return nil, err
		}
		return res, nil
	})
}

// ---------- 凭条 ----------

func (h *Handler) issueReceipt(w http.ResponseWriter, r *http.Request) {
	var req service.IssueReceiptRequest
	h.runJSON(w, r, &req, http.StatusCreated, func() (any, *service.Error) {
		rcp, err := h.svc.IssueReceipt(req)
		if err != nil {
			return nil, err
		}
		return rcp, nil
	})
}

func (h *Handler) listReceipts(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	list := h.svc.ListReceipts(q.Get("box_id"), q.Get("course_id"), q.Get("root_id"))
	writeJSON(w, http.StatusOK, map[string]any{"receipts": list, "count": len(list)})
}

func (h *Handler) getReceipt(w http.ResponseWriter, r *http.Request) {
	rcp, err := h.svc.GetReceipt(r.PathValue("id"))
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, rcp)
}

func (h *Handler) confirmReceipt(w http.ResponseWriter, r *http.Request) {
	var req service.ConfirmRequest
	h.runJSON(w, r, &req, http.StatusOK, func() (any, *service.Error) {
		rcp, err := h.svc.ConfirmReceipt(r.PathValue("id"), req)
		if err != nil {
			return nil, err
		}
		return rcp, nil
	})
}

// ---------- 变更链 ----------

func (h *Handler) chain(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit := parseIntQuery(r, "limit", 0)
	events := h.svc.Chain(q.Get("box_id"), q.Get("receipt_id"), limit)
	writeJSON(w, http.StatusOK, map[string]any{"count": len(events), "events": events})
}

func (h *Handler) verifyChain(w http.ResponseWriter, r *http.Request) {
	valid, count, brokenSeq, reason := h.svc.VerifyChain()
	writeJSON(w, http.StatusOK, map[string]any{
		"valid":       valid,
		"event_count": count,
		"broken_seq":  brokenSeq,
		"reason":      reason,
	})
}

// ---------- 中间件 ----------

// Logging 记录每个请求的方法、路径、状态码与耗时。
func Logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		lr := &loggingRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(lr, r)
		log.Printf("%s %s -> %d (%s)", r.Method, r.URL.RequestURI(), lr.status, time.Since(start))
	})
}

type loggingRecorder struct {
	http.ResponseWriter
	status int
}

func (l *loggingRecorder) WriteHeader(code int) {
	l.status = code
	l.ResponseWriter.WriteHeader(code)
}

// Recover 兜底 panic，返回 500 JSON，避免单个请求拖垮进程。
func Recover(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				log.Printf("panic recovered: %v\n%s", rec, debug.Stack())
				writeServiceError(w, service.NewError(500, "INTERNAL", "服务内部错误（panic 已恢复）", nil))
			}
		}()
		next.ServeHTTP(w, r)
	})
}
