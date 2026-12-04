package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
)

type Server struct {
	store *Store
	mux   *http.ServeMux
}

func NewServer(store *Store) *Server {
	s := &Server{store: store, mux: http.NewServeMux()}
	s.mux.HandleFunc("POST /experiments", s.createExperiment)
	s.mux.HandleFunc("POST /experiments/{id}/observations", s.uploadObservations)
	s.mux.HandleFunc("GET /experiments/{id}/total", s.total)
	s.mux.HandleFunc("POST /experiments/{id}/reports", s.issueReport)
	s.mux.HandleFunc("GET /experiments/{id}/conflicts", s.listConflicts)
	s.mux.HandleFunc("GET /reports/{id}", s.getReport)
	s.mux.HandleFunc("POST /conflicts/{id}/resolve", s.resolveConflict)
	return s
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) { s.mux.ServeHTTP(w, r) }

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, err error) {
	code := http.StatusBadRequest
	if errors.Is(err, errNotFound) {
		code = http.StatusNotFound
	}
	writeJSON(w, code, map[string]string{"error": err.Error()})
}

type createExperimentReq struct {
	ID           string   `json:"id"`
	Unit         string   `json:"unit"`
	DefaultLower *float64 `json:"default_lower"`
}

func (s *Server) createExperiment(w http.ResponseWriter, r *http.Request) {
	var req createExperimentReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, err)
		return
	}
	exp, err := s.store.CreateExperiment(req.ID, req.Unit, req.DefaultLower)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"id": exp.ID, "unit": exp.Unit, "default_lower": exp.DefaultLower,
	})
}

type uploadReq struct {
	Entries []Entry `json:"entries"`
}

func (s *Server) uploadObservations(w http.ResponseWriter, r *http.Request) {
	var req uploadReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, err)
		return
	}
	results, err := s.store.Upload(r.PathValue("id"), req.Entries)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}

func parseTotalQuery(r *http.Request) (TotalQuery, error) {
	q := r.URL.Query()
	var tq TotalQuery
	for _, part := range strings.Split(q.Get("points"), ",") {
		if p := strings.TrimSpace(part); p != "" {
			tq.Points = append(tq.Points, p)
		}
	}
	if len(tq.Points) == 0 {
		return tq, errors.New("points parameter is required")
	}
	tq.ExcludeUnknown = q.Get("exclude_unknown") == "true"
	tq.Series = q.Get("series")
	tq.Unit = q.Get("unit")
	if v := q.Get("as_of"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil {
			return tq, err
		}
		tq.AsOf = n
	}
	return tq, nil
}

func (s *Server) total(w http.ResponseWriter, r *http.Request) {
	tq, err := parseTotalQuery(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	res, err := s.store.Total(r.PathValue("id"), tq)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

type issueReportReq struct {
	Points         []string `json:"points"`
	ExcludeUnknown bool     `json:"exclude_unknown"`
	Series         string   `json:"series"`
	Unit           string   `json:"unit"`
}

func (s *Server) issueReport(w http.ResponseWriter, r *http.Request) {
	var req issueReportReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, err)
		return
	}
	if len(req.Points) == 0 {
		writeErr(w, errors.New("points is required"))
		return
	}
	rep, err := s.store.IssueReport(r.PathValue("id"), TotalQuery{
		Points:         req.Points,
		ExcludeUnknown: req.ExcludeUnknown,
		Series:         req.Series,
		Unit:           req.Unit,
	})
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, rep)
}

func (s *Server) getReport(w http.ResponseWriter, r *http.Request) {
	rep, recomputed, err := s.store.GetReport(r.PathValue("id"))
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"report":     rep,
		"recomputed": recomputed,
		"matches":    totalResultsEqual(rep.Result, recomputed),
	})
}

func (s *Server) listConflicts(w http.ResponseWriter, r *http.Request) {
	cs, err := s.store.ListConflicts(r.PathValue("id"))
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"conflicts": cs})
}

type resolveReq struct {
	Action        string `json:"action"` // retract | separate
	ObservationID string `json:"observation_id"`
	Series        string `json:"series"`
}

func (s *Server) resolveConflict(w http.ResponseWriter, r *http.Request) {
	var req resolveReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, err)
		return
	}
	c, err := s.store.ResolveConflict(r.PathValue("id"), req.Action, req.ObservationID, req.Series)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func totalResultsEqual(a, b TotalResult) bool {
	ja, _ := json.Marshal(a)
	jb, _ := json.Marshal(b)
	return string(ja) == string(jb)
}
