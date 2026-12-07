// Package httpapi 把存储用例暴露成本地 HTTP 接口，全部使用 JSON 收发。
package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"waterroll/internal/store"
)

type Server struct {
	st  *store.Store
	mux *http.ServeMux
}

func New(st *store.Store) *Server {
	s := &Server{st: st, mux: http.NewServeMux()}
	s.routes()
	return s
}

func (s *Server) Handler() http.Handler { return s.mux }

func (s *Server) routes() {
	s.mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	s.mux.HandleFunc("POST /v1/meters", s.createMeter)
	s.mux.HandleFunc("GET /v1/meters", s.listMeters)
	s.mux.HandleFunc("GET /v1/meters/{meterNo}", s.getMeter)
	s.mux.HandleFunc("POST /v1/readings", s.addReading)
	s.mux.HandleFunc("POST /v1/readings/batch", s.batchReadings)
	s.mux.HandleFunc("POST /v1/replacements", s.addReplacement)
	s.mux.HandleFunc("GET /v1/meters/{meterNo}/consumption", s.query)
	s.mux.HandleFunc("GET /v1/meters/{meterNo}/timeline", s.timeline)
	s.mux.HandleFunc("GET /v1/meters/{meterNo}/corrections", s.corrections)
}

// createMeterRequest 是建表请求，时间字段允许 RFC3339 或 YYYY-MM-DD（按 UTC 零点）。
type createMeterRequest struct {
	MeterNo       string `json:"meter_no"`
	Serial        string `json:"serial,omitempty"`
	StartValue    int64  `json:"start_value"`
	MaxDailyUsage int64  `json:"max_daily_usage"`
	At            string `json:"at"`
	Note          string `json:"note,omitempty"`
}

type readingRequest struct {
	MeterNo   string `json:"meter_no"`
	ReadingID string `json:"reading_id"`
	Serial    string `json:"serial,omitempty"`
	Dial      int64  `json:"dial"`
	At        string `json:"at"`
	Note      string `json:"note,omitempty"`
}

type replacementRequest struct {
	MeterNo   string `json:"meter_no"`
	At        string `json:"at"`
	OldSerial string `json:"old_serial,omitempty"`
	OldFinal  int64  `json:"old_final"`
	NewSerial string `json:"new_serial,omitempty"`
	NewStart  int64  `json:"new_start"`
	Note      string `json:"note,omitempty"`
}

func (s *Server) createMeter(w http.ResponseWriter, r *http.Request) {
	var req createMeterRequest
	if err := decode(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	at, err := parseTime(req.At)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	m, err := s.st.CreateMeter(store.CreateMeterInput{
		MeterNo:       req.MeterNo,
		Serial:        req.Serial,
		StartValue:    req.StartValue,
		MaxDailyUsage: req.MaxDailyUsage,
		At:            at,
		Note:          req.Note,
	})
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, m)
}

func (s *Server) listMeters(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"meters": s.st.ListMeters()})
}

func (s *Server) getMeter(w http.ResponseWriter, r *http.Request) {
	m, err := s.st.GetMeter(r.PathValue("meterNo"))
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, m)
}

func (s *Server) addReading(w http.ResponseWriter, r *http.Request) {
	var req readingRequest
	if err := decode(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	at, err := parseTime(req.At)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	res, err := s.st.AddReading(store.ReadingInput{
		MeterNo:   req.MeterNo,
		ReadingID: req.ReadingID,
		Serial:    req.Serial,
		Dial:      req.Dial,
		At:        at,
		Note:      req.Note,
	})
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) batchReadings(w http.ResponseWriter, r *http.Request) {
	var reqs []readingRequest
	if err := decode(r, &reqs); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	items := make([]store.ReadingInput, 0, len(reqs))
	for _, req := range reqs {
		at, err := parseTime(req.At)
		if err != nil {
			// 单项时间非法也只影响这一项，其余项照常处理。
			items = append(items, store.ReadingInput{
				MeterNo:   req.MeterNo,
				ReadingID: req.ReadingID,
				Serial:    req.Serial,
				Dial:      req.Dial,
				At:        time.Time{}, // 零值会在存储层校验失败并产生单项错误
				Note:      req.Note,
			})
			continue
		}
		items = append(items, store.ReadingInput{
			MeterNo:   req.MeterNo,
			ReadingID: req.ReadingID,
			Serial:    req.Serial,
			Dial:      req.Dial,
			At:        at,
			Note:      req.Note,
		})
	}
	writeJSON(w, http.StatusOK, s.st.AddReadings(items))
}

func (s *Server) addReplacement(w http.ResponseWriter, r *http.Request) {
	var req replacementRequest
	if err := decode(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	at, err := parseTime(req.At)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	rep, err := s.st.AddReplacement(store.ReplacementInput{
		MeterNo:   req.MeterNo,
		At:        at,
		OldSerial: req.OldSerial,
		OldFinal:  req.OldFinal,
		NewSerial: req.NewSerial,
		NewStart:  req.NewStart,
		Note:      req.Note,
	})
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, rep)
}

func (s *Server) query(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	from, err := parseTime(q.Get("from"))
	if err != nil {
		writeError(w, http.StatusBadRequest, errors.New(`query 参数 from 不能为空，格式 RFC3339 或 YYYY-MM-DD`))
		return
	}
	to, err := parseTime(q.Get("to"))
	if err != nil {
		writeError(w, http.StatusBadRequest, errors.New(`query 参数 to 不能为空，格式 RFC3339 或 YYYY-MM-DD`))
		return
	}
	if to.Before(from) {
		writeError(w, http.StatusBadRequest, errors.New("to 不能早于 from"))
		return
	}
	rep, err := s.st.Query(r.PathValue("meterNo"), from, to)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, rep)
}

func (s *Server) timeline(w http.ResponseWriter, r *http.Request) {
	pts, err := s.st.Timeline(r.PathValue("meterNo"))
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"meter_no": r.PathValue("meterNo"), "points": pts})
}

func (s *Server) corrections(w http.ResponseWriter, r *http.Request) {
	cs, err := s.st.Corrections(r.PathValue("meterNo"))
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"meter_no": r.PathValue("meterNo"), "corrections": cs})
}

// parseTime 接受 RFC3339 时间戳或 YYYY-MM-DD 日期（日期按 UTC 零点解释）。
func parseTime(s string) (time.Time, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return time.Time{}, errors.New("时间不能为空")
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t, nil
	}
	if t, err := time.Parse("2006-01-02", s); err == nil {
		return t, nil
	}
	return time.Time{}, errors.New("时间格式无法识别，支持 RFC3339 与 YYYY-MM-DD: " + s)
}

func decode(r *http.Request, v any) error {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return errors.New("请求体不是合法 JSON: " + err.Error())
	}
	return nil
}

type errorBody struct {
	Error string `json:"error"`
}

func writeError(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, errorBody{Error: err.Error()})
}

func writeStoreError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, err)
	case errors.Is(err, store.ErrValidation):
		writeError(w, http.StatusBadRequest, err)
	case errors.Is(err, store.ErrConflict):
		writeError(w, http.StatusConflict, err)
	default:
		writeError(w, http.StatusInternalServerError, err)
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	_ = enc.Encode(v)
}
