// Package httpapi 暴露见本关系服务的 HTTP 接口。
//
// 所有写操作都是事件：成功后返回固定事件编号（E000001…）。
// 409 响应会带上失败部件当前已在的组装路径，便于调用方排查冲突。
package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"relics/internal/domain"
	"relics/internal/store"
)

type Server struct {
	st      *store.Store
	onFatal func(error) // 事件日志致命错误回调（通常触发进程退出）
}

func NewServer(st *store.Store) *Server {
	return &Server{st: st, onFatal: func(error) {}}
}

// WithFatalHook 注册事件日志致命错误回调。回调在返回 500 后被调用，
// 典型用法是触发进程优雅退出，避免在磁盘状态不确定时继续提供写入。
func (s *Server) WithFatalHook(h func(error)) *Server {
	s.onFatal = h
	return s
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/v1/nodes", s.register)
	mux.HandleFunc("GET /api/v1/nodes", s.listNodes)
	mux.HandleFunc("GET /api/v1/nums/{num}", s.findByNum)
	mux.HandleFunc("GET /api/v1/nodes/{id}/path", s.path)
	mux.HandleFunc("GET /api/v1/nodes/{id}/bitemporal", s.bitemporal)
	mux.HandleFunc("POST /api/v1/attach", s.attach)
	mux.HandleFunc("POST /api/v1/detach", s.detach)
	mux.HandleFunc("POST /api/v1/merge", s.merge)
	mux.HandleFunc("POST /api/v1/backfill-detach", s.backfillDetach)
	mux.HandleFunc("GET /api/v1/tree", s.tree)
	mux.HandleFunc("GET /api/v1/timeline", s.timeline)
	mux.HandleFunc("GET /api/v1/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	return mux
}

// ---- 请求/响应结构 ----

type registerReq struct {
	Num        string      `json:"num"`
	Name       string      `json:"name"`
	Kind       domain.Kind `json:"kind"`
	Sample     bool        `json:"sample"`
	RecordedAt *time.Time  `json:"recorded_at"`
}

type attachReq struct {
	ChildID    string     `json:"child_id"`
	ParentID   string     `json:"parent_id"`
	Pos        string     `json:"pos"`
	PairWith   string     `json:"pair_with"`
	RecordedAt *time.Time `json:"recorded_at"`
	Note       string     `json:"note"`
}

type detachReq struct {
	ChildID    string     `json:"child_id"`
	Reason     string     `json:"reason"`
	AsSample   bool       `json:"as_sample"`
	RecordedAt *time.Time `json:"recorded_at"`
	Note       string     `json:"note"`
}

type mergeReq struct {
	ParentID   string             `json:"parent_id"`
	Items      []domain.MergeItem `json:"items"`
	RecordedAt *time.Time         `json:"recorded_at"`
	Note       string             `json:"note"`
}

type backfillReq struct {
	ChildID    string     `json:"child_id"`
	ActualAt   time.Time  `json:"actual_at"`
	AsSample   bool       `json:"as_sample"`
	RecordedAt *time.Time `json:"recorded_at"`
	Note       string     `json:"note"`
}

type eventResp struct {
	EventID    string         `json:"event_id"`
	Type       string         `json:"type"`
	RecordedAt time.Time      `json:"recorded_at"`
	ValidAt    *time.Time     `json:"valid_at,omitempty"`
	Note       string         `json:"note,omitempty"`
	Payload    map[string]any `json:"payload"`
}

func eventToResp(ev *domain.StoredEvent) eventResp {
	var p map[string]any
	if len(ev.Payload) > 0 {
		_ = json.Unmarshal(ev.Payload, &p)
	}
	return eventResp{
		EventID: ev.ID, Type: ev.Type, RecordedAt: ev.RecordedAt,
		ValidAt: ev.ValidAt, Note: ev.Note, Payload: p,
	}
}

// ---- handler ----

func (s *Server) register(w http.ResponseWriter, r *http.Request) {
	var req registerReq
	if !decode(w, r, &req) {
		return
	}
	if req.Kind == "" || req.Num == "" {
		writeError(w, http.StatusBadRequest, "kind 和 num 为必填")
		return
	}
	rec := resolveRecordedAt(req.RecordedAt)
	nodeID, evID, err := s.st.Register(req.Num, req.Name, req.Kind, req.Sample, rec, "")
	if !s.handleStoreErr(w, err) {
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"event_id":    evID,
		"type":        domain.EventRegister,
		"recorded_at": rec,
		"payload":     map[string]any{"node_id": nodeID, "num": req.Num, "name": req.Name, "kind": req.Kind, "sample": req.Sample},
	})
}

func (s *Server) attach(w http.ResponseWriter, r *http.Request) {
	var req attachReq
	if !decode(w, r, &req) {
		return
	}
	if req.ChildID == "" || req.ParentID == "" {
		writeError(w, http.StatusBadRequest, "child_id 和 parent_id 为必填")
		return
	}
	rec := resolveRecordedAt(req.RecordedAt)
	ev, err := s.st.Submit(domain.EventAttach, rec, &rec, req.Note, domain.AttachPayload{
		ChildID: req.ChildID, ParentID: req.ParentID, Pos: req.Pos, PairWith: req.PairWith,
	})
	if !s.handleStoreErr(w, err) {
		return
	}
	writeJSON(w, http.StatusCreated, eventToResp(ev))
}

func (s *Server) detach(w http.ResponseWriter, r *http.Request) {
	var req detachReq
	if !decode(w, r, &req) {
		return
	}
	if req.ChildID == "" {
		writeError(w, http.StatusBadRequest, "child_id 为必填")
		return
	}
	rec := resolveRecordedAt(req.RecordedAt)
	note := req.Note
	if req.Reason != "" {
		if note != "" {
			note = req.Reason + "；" + note
		} else {
			note = req.Reason
		}
	}
	ev, err := s.st.Submit(domain.EventDetach, rec, &rec, note, domain.DetachPayload{
		ChildID: req.ChildID, Reason: req.Reason, AsSample: req.AsSample,
	})
	if !s.handleStoreErr(w, err) {
		return
	}
	writeJSON(w, http.StatusCreated, eventToResp(ev))
}

func (s *Server) merge(w http.ResponseWriter, r *http.Request) {
	var req mergeReq
	if !decode(w, r, &req) {
		return
	}
	if req.ParentID == "" || len(req.Items) == 0 {
		writeError(w, http.StatusBadRequest, "parent_id 和 items 为必填")
		return
	}
	rec := resolveRecordedAt(req.RecordedAt)
	ev, err := s.st.Submit(domain.EventMerge, rec, &rec, req.Note, domain.MergePayload{
		ParentID: req.ParentID, Items: req.Items,
	})
	if !s.handleStoreErr(w, err) {
		return
	}
	writeJSON(w, http.StatusCreated, eventToResp(ev))
}

func (s *Server) backfillDetach(w http.ResponseWriter, r *http.Request) {
	var req backfillReq
	if !decode(w, r, &req) {
		return
	}
	if req.ChildID == "" {
		writeError(w, http.StatusBadRequest, "child_id 为必填")
		return
	}
	rec := resolveRecordedAt(req.RecordedAt)
	ev, err := s.st.Submit(domain.EventBackfillDetach, rec, &req.ActualAt, req.Note, domain.BackfillDetachPayload{
		ChildID: req.ChildID, ActualAt: req.ActualAt, AsSample: req.AsSample,
	})
	if !s.handleStoreErr(w, err) {
		return
	}
	writeJSON(w, http.StatusCreated, eventToResp(ev))
}

func (s *Server) listNodes(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.st.SnapshotNodes())
}

func (s *Server) findByNum(w http.ResponseWriter, r *http.Request) {
	num := r.PathValue("num")
	nodes := s.st.FindByNum(num)
	writeJSON(w, http.StatusOK, map[string]any{"num": num, "nodes": nodes})
}

func (s *Server) path(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	at, ok := parseTimeQuery(w, r, "at", true)
	if !ok {
		return
	}
	knownAt, ok := parseTimeQuery(w, r, "known_at", false)
	if !ok {
		return
	}
	p, err := s.st.Path(id, at, knownAt)
	if !s.handleStoreErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"node_id": id, "at": at, "known_at": knownAtOrNil(knownAt), "path": p,
	})
}

func (s *Server) bitemporal(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	v, err := s.st.Bitemporal(id)
	if !s.handleStoreErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, v)
}

func (s *Server) tree(w http.ResponseWriter, r *http.Request) {
	at, ok := parseTimeQuery(w, r, "at", true)
	if !ok {
		return
	}
	knownAt, ok := parseTimeQuery(w, r, "known_at", false)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"at": at, "known_at": knownAtOrNil(knownAt), "roots": s.st.Tree(at, knownAt),
	})
}

func (s *Server) timeline(w http.ResponseWriter, r *http.Request) {
	nodeID := r.URL.Query().Get("node_id")
	writeJSON(w, http.StatusOK, map[string]any{"events": s.st.Timeline(nodeID)})
}

// ---- 辅助函数 ----

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		writeError(w, http.StatusBadRequest, "请求体不是合法 JSON: "+err.Error())
		return false
	}
	return true
}

func resolveRecordedAt(t *time.Time) time.Time {
	if t != nil {
		return t.UTC()
	}
	return time.Now().UTC()
}

func parseTimeQuery(w http.ResponseWriter, r *http.Request, key string, required bool) (time.Time, bool) {
	raw := r.URL.Query().Get(key)
	if raw == "" {
		if required {
			return time.Now().UTC(), true
		}
		return time.Time{}, true
	}
	t, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		writeError(w, http.StatusBadRequest, key+" 必须是 RFC3339 时间，例如 2026-12-01T10:00:00Z")
		return time.Time{}, false
	}
	return t.UTC(), true
}

func knownAtOrNil(t time.Time) any {
	if t.IsZero() {
		return nil
	}
	return t
}

func (s *Server) handleStoreErr(w http.ResponseWriter, err error) bool {
	if err == nil {
		return true
	}
	var conflict *store.ConflictError
	if errors.As(err, &conflict) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusConflict)
		_ = json.NewEncoder(w).Encode(conflict)
		return false
	}
	var validation *store.ValidationError
	if errors.As(err, &validation) {
		writeError(w, http.StatusBadRequest, validation.Message)
		return false
	}
	var fatal *store.FatalError
	if errors.As(err, &fatal) {
		writeError(w, http.StatusInternalServerError, "存储持久化失败，服务将重启核查："+fatal.Error())
		s.onFatal(fatal)
		return false
	}
	writeError(w, http.StatusInternalServerError, err.Error())
	return false
}

func writeError(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": strings.ReplaceAll(msg, "\n", " ")})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}
