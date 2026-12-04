// Package service 实现凭条版本关系的全部业务规则：
//
//   - 清单版（Manifest）带格式版号与生效时间，换件即发布新版本，旧版永久保留；
//   - 凭条签发时冻结引用某一清单版，归还核对只认自己的快照（版本冻结）；
//   - 更正版凭条带 CorrectionSeq，挂在同一 RootID 更正链下，归还记录留在原单不迁移；
//   - 箱级归还在“同一量具编号存在于多份待还凭条”时返回精确坐标（哪一份中的哪一件）；
//   - 确认操作使用凭条 Rev 做乐观并发控制（CAS），并发确认只有一个能提交；
//   - 所有状态变更写入哈希变更链，并支持按时刻查询当时可见的清单版与凭条。
//
// 幂等重试的 HTTP 响应缓存位于 internal/api 层；本层同时在归还记录上保留幂等键，
// 并且对“同一件量具的重复归还”做自然去重（完成件数只增一次）。
package service

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"sort"
	"strings"
	"time"

	"receiptver/internal/domain"
	"receiptver/internal/store"
)

// Error 是带 HTTP 状态码与机器可读 code 的业务错误。
type Error struct {
	Status  int    `json:"-"`
	Code    string `json:"code"`
	Message string `json:"message"`
	Details any    `json:"details,omitempty"`
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

// NewError 构造业务错误。
func NewError(status int, code, message string, details any) *Error {
	return &Error{Status: status, Code: code, Message: message, Details: details}
}

func badRequest(code, msg string, details ...any) *Error {
	var d any
	if len(details) > 0 {
		d = details[0]
	}
	return NewError(400, code, msg, d)
}

func notFound(code, msg string, details ...any) *Error {
	var d any
	if len(details) > 0 {
		d = details[0]
	}
	return NewError(404, code, msg, d)
}

func conflict(code, msg string, details ...any) *Error {
	var d any
	if len(details) > 0 {
		d = details[0]
	}
	return NewError(409, code, msg, d)
}

// Service 是无状态用例门面，状态全部在 Store。
type Service struct {
	store *store.Store
}

// New 创建服务。
func New() *Service { return &Service{store: store.New()} }

// NewWithStore 使用自定义存储创建服务（测试可注入时钟）。
func NewWithStore(st *store.Store) *Service { return &Service{store: st} }

// Store 暴露底层存储（供链校验等基础设施用途）。
func (s *Service) Store() *store.Store { return s.store }

func asServiceError(err error) *Error {
	if e, ok := err.(*Error); ok {
		return e
	}
	return NewError(500, "INTERNAL", fmt.Sprintf("内部错误: %v", err), nil)
}

func nowOr(tx *store.Tx, t *time.Time) time.Time {
	if t != nil {
		return *t
	}
	return tx.Now()
}

// ---------- 请求 / 响应类型 ----------

type CreateBoxRequest struct {
	ID   string `json:"box_id"`
	Name string `json:"name"`
	Note string `json:"note"`
}

type PublishManifestRequest struct {
	Revision      string        `json:"revision"`
	FormatVersion string        `json:"format_version"`
	EffectiveAt   *time.Time    `json:"effective_at"`
	Note          string        `json:"note"`
	Actor         string        `json:"actor"`
	Items         []domain.Item `json:"items"`
}

type IssueReceiptRequest struct {
	BoxID            string     `json:"box_id"`
	CourseID         string     `json:"course_id"`
	ManifestRevision string     `json:"manifest_revision"` // 留空 => 签发时刻当前生效版
	CorrectionOf     string     `json:"correction_of"`     // 被更正的凭条 ID；留空 => 原版新链
	CorrectionSeq    *int       `json:"correction_seq"`    // 可选显式序号；留空自动递增
	IssuedAt         *time.Time `json:"issued_at"`
	IssuedBy         string     `json:"issued_by"`
}

type ReturnItemRequest struct {
	Key string `json:"key"`
}

type ReturnItemsRequest struct {
	CheckerID      string              `json:"checker_id"`
	At             *time.Time          `json:"at"`
	Items          []ReturnItemRequest `json:"items"`
	IdempotencyKey string              `json:"idempotency_key,omitempty"` // 由 HTTP 层从 Idempotency-Key 注入
}

// GetIdempotencyKey / SetIdempotencyKey 实现 api 层的幂等载体接口。
func (r *ReturnItemsRequest) GetIdempotencyKey() string { return r.IdempotencyKey }
func (r *ReturnItemsRequest) SetIdempotencyKey(k string) {
	if r.IdempotencyKey == "" {
		r.IdempotencyKey = k
	}
}

type BoxReturnRequest struct {
	ItemKey        string     `json:"item_key"`
	CheckerID      string     `json:"checker_id"`
	At             *time.Time `json:"at"`
	IdempotencyKey string     `json:"idempotency_key,omitempty"`
}

func (r *BoxReturnRequest) GetIdempotencyKey() string { return r.IdempotencyKey }
func (r *BoxReturnRequest) SetIdempotencyKey(k string) {
	if r.IdempotencyKey == "" {
		r.IdempotencyKey = k
	}
}

type ConfirmRequest struct {
	CheckerID       string     `json:"checker_id"`
	CheckedRevision string     `json:"checked_manifest_revision"` // 核对员实际依据的清单版号
	ExpectedRev     *int       `json:"expected_rev"`              // 读取凭条时的 rev，CAS 用；留空跳过 CAS
	At              *time.Time `json:"at"`
}

// ReturnResult 是凭条级归还登记的结果。
type ReturnResult struct {
	Receipt       *domain.Receipt `json:"receipt"`
	Accepted      []string        `json:"accepted"`   // 本次新登记归还的件
	Duplicated    []string        `json:"duplicated"` // 此前已归还、本次重复确认的件
	ReturnedCount int             `json:"returned_count"`
	TotalCount    int             `json:"total_count"`
}

// Disposition 精确指明“哪一份凭条中的哪一件”可处置。
type Disposition struct {
	ReceiptID        string `json:"receipt_id"`
	RootID           string `json:"root_id"`
	CorrectionSeq    int    `json:"correction_seq"`
	CorrectionOf     string `json:"correction_of,omitempty"`
	ManifestRevision string `json:"manifest_revision"`
	ItemKey          string `json:"item_key"`
	ItemName         string `json:"item_name"`
}

// Candidate 是歧义归还时的一个候选坐标。
type Candidate struct {
	Disposition
	ReturnedCount int         `json:"returned_count"`
	TotalCount    int         `json:"total_count"`
	Item          domain.Item `json:"item"`
}

// BoxReturnResult 是箱级按编号归还的结果。
type BoxReturnResult struct {
	Disposition     *Disposition  `json:"disposition,omitempty"` // 唯一命中并已登记时的处置坐标
	Result          *ReturnResult `json:"result,omitempty"`
	AlreadyReturned []Disposition `json:"already_returned,omitempty"` // 编号在所有凭条中均已交回
}

// VisibleAtResult 是“按时刻查当时看得见什么”的结果。
type VisibleAtResult struct {
	At       time.Time        `json:"at"`
	Box      *domain.Box      `json:"box"`
	Manifest *domain.Manifest `json:"manifest"` // 该时刻生效的清单版；此前无生效版则为 null
	Receipts []domain.Receipt `json:"receipts"` // 该时刻之前（含）已签发的凭条
}

// OutstandingReceipt 是一份凭条的待补交投影。
type OutstandingReceipt struct {
	ReceiptID        string        `json:"receipt_id"`
	RootID           string        `json:"root_id"`
	CorrectionSeq    int           `json:"correction_seq"`
	CorrectionOf     string        `json:"correction_of,omitempty"`
	CourseID         string        `json:"course_id,omitempty"`
	Status           string        `json:"status"`
	ManifestRevision string        `json:"manifest_revision"`
	FormatVersion    string        `json:"format_version"`
	IssuedAt         time.Time     `json:"issued_at"`
	ReturnedCount    int           `json:"returned_count"`
	TotalCount       int           `json:"total_count"`
	Outstanding      []domain.Item `json:"outstanding"`
}

// OutstandingResult 是一个箱下所有凭条的待处置清单（新旧单并列，坐标精确）。
type OutstandingResult struct {
	BoxID    string               `json:"box_id"`
	Receipts []OutstandingReceipt `json:"receipts"`
}

// ---------- 基础校验 / 辅助 ----------

func normalizeItems(in []domain.Item) ([]domain.Item, *Error) {
	if len(in) == 0 {
		return nil, badRequest("ITEMS_REQUIRED", "清单至少包含一件量具")
	}
	out := make([]domain.Item, 0, len(in))
	seen := map[string]bool{}
	for i, it := range in {
		key := strings.TrimSpace(it.Key)
		name := strings.TrimSpace(it.Name)
		if key == "" {
			return nil, badRequest("ITEM_KEY_REQUIRED", fmt.Sprintf("第 %d 件量具缺少 key（稳定编号）", i+1))
		}
		if seen[key] {
			return nil, badRequest("DUPLICATE_ITEM_KEY", "清单内量具编号重复: "+key)
		}
		seen[key] = true
		if name == "" {
			name = key
		}
		out = append(out, domain.Item{Key: key, Name: name, Spec: strings.TrimSpace(it.Spec)})
	}
	return out, nil
}

// latestEffective 返回 at 时刻已生效（effective_at <= at）的最新清单版；
// 同一生效时刻取发布序号更大的版本。
func latestEffective(st *store.State, boxID string, at time.Time) *domain.Manifest {
	var best *domain.Manifest
	for _, m := range st.Manifests {
		if m.BoxID != boxID {
			continue
		}
		if m.EffectiveAt.After(at) {
			continue
		}
		if best == nil || m.EffectiveAt.After(best.EffectiveAt) ||
			(m.EffectiveAt.Equal(best.EffectiveAt) && m.Seq > best.Seq) {
			best = m
		}
	}
	return best
}

func revisionsOfBox(st *store.State, boxID string) []string {
	var revs []string
	for _, m := range st.Manifests {
		if m.BoxID == boxID {
			revs = append(revs, m.Revision)
		}
	}
	sort.Strings(revs)
	return revs
}

func itemsHash(items []domain.Item) string {
	h := sha256.New()
	for _, it := range items {
		fmt.Fprintf(h, "%s|%s|%s\n", it.Key, it.Name, it.Spec)
	}
	return hex.EncodeToString(h.Sum(nil))
}

func refreshStatus(r *domain.Receipt) {
	n := r.CountReturned()
	r.ReturnedCount = n
	r.TotalCount = len(r.Items)
	switch {
	case n == 0:
		r.Status = domain.ReceiptStatusOpen
	case n == r.TotalCount:
		r.Status = domain.ReceiptStatusComplete
	default:
		r.Status = domain.ReceiptStatusPartial
	}
}

func dispositionOf(r *domain.Receipt, item *domain.ReceiptItem) Disposition {
	return Disposition{
		ReceiptID:        r.ID,
		RootID:           r.RootID,
		CorrectionSeq:    r.CorrectionSeq,
		CorrectionOf:     r.CorrectionOf,
		ManifestRevision: r.ManifestRevision,
		ItemKey:          item.Key,
		ItemName:         item.Name,
	}
}

// applyReturnLocked 在写事务内对指定凭条登记归还。
// 调用方负责已持有 Update 写锁。返回本次新接受/重复的编号；业务错误以 *Error 返回。
func applyReturnLocked(tx *store.Tx, r *domain.Receipt, req ReturnItemsRequest) ([]string, []string, *Error) {
	if r.Confirmation != nil {
		return nil, nil, conflict("RECEIPT_CONFIRMED",
			fmt.Sprintf("凭条 %s 已由核对员 %s 确认，不能再登记归还", r.ID, r.Confirmation.CheckerID))
	}
	checker := strings.TrimSpace(req.CheckerID)
	if checker == "" {
		return nil, nil, badRequest("CHECKER_REQUIRED", "必须提供 checker_id（核对/归还经办人）")
	}
	if len(req.Items) == 0 {
		return nil, nil, badRequest("ITEMS_REQUIRED", "归还请求必须包含至少一件量具")
	}

	// 先整批校验：所有编号都必须在本凭条冻结快照内，避免半批写入。
	type target struct {
		key  string
		item *domain.ReceiptItem
	}
	targets := make([]target, 0, len(req.Items))
	seenReq := map[string]bool{}
	for _, ri := range req.Items {
		key := strings.TrimSpace(ri.Key)
		if key == "" {
			return nil, nil, badRequest("ITEM_KEY_REQUIRED", "归还条目缺少 key")
		}
		if seenReq[key] {
			continue // 同一请求内重复编号按一件处理
		}
		seenReq[key] = true
		item := r.FindItem(key)
		if item == nil {
			available := make([]string, 0, len(r.Items))
			for _, it := range r.Items {
				available = append(available, it.Key)
			}
			return nil, nil, notFound("ITEM_NOT_IN_RECEIPT",
				fmt.Sprintf("量具 %s 不在凭条 %s 引用的清单版 %s 中：旧凭条的归还核对只看签发时原清单",
					key, r.ID, r.ManifestRevision),
				map[string]any{
					"receipt_id":        r.ID,
					"manifest_revision": r.ManifestRevision,
					"requested_key":     key,
					"available_keys":    available,
					"box_revisions":     revisionsOfBox(tx.State(), r.BoxID),
				})
		}
		targets = append(targets, target{key: key, item: item})
	}

	at := nowOr(tx, req.At)
	accepted := make([]string, 0)
	duplicated := make([]string, 0)

	// 区分新归还与重复确认；重复件不产生记录、不增加计数。
	for _, tg := range targets {
		if tg.item.Returned {
			duplicated = append(duplicated, tg.key)
			continue
		}
		accepted = append(accepted, tg.key)
	}

	if len(accepted) > 0 {
		ev := tx.Emit(domain.EventItemsReturned, r.BoxID, "receipt", r.ID, checker, map[string]any{
			"checker_id":      checker,
			"accepted":        accepted,
			"duplicated":      duplicated,
			"idempotency_key": req.IdempotencyKey,
		})
		returnEventSeq := ev.Seq
		returnTime := at
		for _, tg := range targets {
			if !contains(accepted, tg.key) {
				continue
			}
			tg.item.Returned = true
			tg.item.ReturnedAt = &returnTime
			tg.item.ReturnedBy = checker
			tg.item.ReturnEventSeq = returnEventSeq
			r.Records = append(r.Records, domain.ReturnRecord{
				ItemKey:        tg.key,
				CheckerID:      checker,
				At:             at,
				EventSeq:       returnEventSeq,
				IdempotencyKey: req.IdempotencyKey,
			})
		}
		r.Rev++
		r.UpdatedAt = tx.Now()
		refreshStatus(r)
	}
	return accepted, duplicated, nil
}

func contains(list []string, key string) bool {
	for _, k := range list {
		if k == key {
			return true
		}
	}
	return false
}

func buildReturnResult(r *domain.Receipt, accepted, duplicated []string) *ReturnResult {
	return &ReturnResult{
		Receipt:       store.Clone(r),
		Accepted:      accepted,
		Duplicated:    duplicated,
		ReturnedCount: r.CountReturned(),
		TotalCount:    len(r.Items),
	}
}

// ---------- 用例：测量箱 ----------

// CreateBox 新建虚构测量箱。ID 留空则自动分配 BOX-0001 形式编号。
func (s *Service) CreateBox(req CreateBoxRequest) (*domain.Box, *Error) {
	id := strings.TrimSpace(req.ID)
	name := strings.TrimSpace(req.Name)
	var out *domain.Box
	err := s.store.Update(func(tx *store.Tx) error {
		st := tx.State()
		if id == "" {
			id = fmt.Sprintf("BOX-%04d", st.NextBoxSeq())
		}
		if _, exists := st.Boxes[id]; exists {
			return conflict("BOX_EXISTS", "测量箱已存在: "+id)
		}
		if name == "" {
			name = id
		}
		b := &domain.Box{ID: id, Name: name, Note: strings.TrimSpace(req.Note), CreatedAt: tx.Now()}
		st.Boxes[id] = b
		tx.Emit(domain.EventBoxCreated, id, "box", id, "", map[string]any{"name": name, "note": b.Note})
		out = store.Clone(b)
		return nil
	})
	if err != nil {
		return nil, asServiceError(err)
	}
	return out, nil
}

// ListBoxes 返回全部测量箱（按 ID 排序）。
func (s *Service) ListBoxes() []domain.Box {
	return store.View(s.store, func(st *store.State) []domain.Box {
		out := make([]domain.Box, 0, len(st.Boxes))
		for _, b := range st.Boxes {
			out = append(out, store.Clone(*b))
		}
		sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
		return out
	})
}

// GetBox 读取单个测量箱。
func (s *Service) GetBox(boxID string) (*domain.Box, *Error) {
	out := store.View(s.store, func(st *store.State) *domain.Box {
		if b, ok := st.Boxes[boxID]; ok {
			return store.Clone(b)
		}
		return nil
	})
	if out == nil {
		return nil, notFound("BOX_NOT_FOUND", "测量箱不存在: "+boxID)
	}
	return out, nil
}

// ---------- 用例：清单版本 ----------

// PublishManifest 为箱发布新的清单版（换件后调用）。revision 留空自动分配 V1/V2...
func (s *Service) PublishManifest(boxID string, req PublishManifestRequest) (*domain.Manifest, *Error) {
	boxID = strings.TrimSpace(boxID)
	items, verr := normalizeItems(req.Items)
	if verr != nil {
		return nil, verr
	}
	var out *domain.Manifest
	err := s.store.Update(func(tx *store.Tx) error {
		st := tx.State()
		if _, ok := st.Boxes[boxID]; !ok {
			return notFound("BOX_NOT_FOUND", "测量箱不存在: "+boxID)
		}
		rev := strings.TrimSpace(req.Revision)
		if rev == "" {
			for n := 1; ; n++ {
				candidate := fmt.Sprintf("V%d", n)
				if _, exists := st.Manifests[store.ManifestKey(boxID, candidate)]; !exists {
					rev = candidate
					break
				}
			}
		}
		key := store.ManifestKey(boxID, rev)
		if _, exists := st.Manifests[key]; exists {
			return conflict("MANIFEST_REVISION_EXISTS",
				fmt.Sprintf("清单版号 %s 在箱 %s 下已存在", rev, boxID))
		}
		formatVersion := strings.TrimSpace(req.FormatVersion)
		if formatVersion == "" {
			formatVersion = domain.DefaultFormatVersion
		}
		eff := tx.Now()
		if req.EffectiveAt != nil {
			eff = *req.EffectiveAt
		}
		seq := 0
		for _, m := range st.Manifests {
			if m.BoxID == boxID && m.Seq > seq {
				seq = m.Seq
			}
		}
		seq++
		m := &domain.Manifest{
			BoxID:         boxID,
			Revision:      rev,
			FormatVersion: formatVersion,
			Seq:           seq,
			EffectiveAt:   eff,
			PublishedAt:   tx.Now(),
			Note:          strings.TrimSpace(req.Note),
			Items:         items,
		}
		st.Manifests[key] = m
		tx.Emit(domain.EventManifestPublished, boxID, "manifest", rev, strings.TrimSpace(req.Actor), map[string]any{
			"revision":       rev,
			"format_version": formatVersion,
			"seq":            seq,
			"effective_at":   eff,
			"note":           m.Note,
			"item_count":     len(items),
			"items_hash":     itemsHash(items),
			"items":          items,
		})
		out = store.Clone(m)
		return nil
	})
	if err != nil {
		return nil, asServiceError(err)
	}
	return out, nil
}

// GetManifest 读取指定清单版。
func (s *Service) GetManifest(boxID, revision string) (*domain.Manifest, *Error) {
	out := store.View(s.store, func(st *store.State) *domain.Manifest {
		if m, ok := st.Manifests[store.ManifestKey(boxID, revision)]; ok {
			return store.Clone(m)
		}
		return nil
	})
	if out == nil {
		return nil, notFound("MANIFEST_NOT_FOUND",
			fmt.Sprintf("清单版 %s 不属于箱 %s 或不存在", revision, boxID))
	}
	return out, nil
}

// ListVersions 按发布序号返回箱的全部清单版（旧版全部保留）。
func (s *Service) ListVersions(boxID string) ([]domain.Manifest, *Error) {
	if _, err := s.GetBox(boxID); err != nil {
		return nil, err
	}
	out := store.View(s.store, func(st *store.State) []domain.Manifest {
		list := make([]domain.Manifest, 0)
		for _, m := range st.Manifests {
			if m.BoxID == boxID {
				list = append(list, store.Clone(*m))
			}
		}
		sort.Slice(list, func(i, j int) bool { return list[i].Seq < list[j].Seq })
		return list
	})
	return out, nil
}

// ---------- 用例：凭条签发 ----------

// IssueReceipt 签发使用凭条。
// 不带 CorrectionOf 时签发原版（CorrectionSeq=0，RootID=凭条自身）；
// 带 CorrectionOf 时签发更正版，自动取下一序号并挂到同一 RootID。
func (s *Service) IssueReceipt(req IssueReceiptRequest) (*domain.Receipt, *Error) {
	boxID := strings.TrimSpace(req.BoxID)
	if boxID == "" {
		return nil, badRequest("BOX_ID_REQUIRED", "签发凭条必须提供 box_id")
	}
	if req.CorrectionSeq != nil && strings.TrimSpace(req.CorrectionOf) == "" {
		return nil, badRequest("CORRECTION_SEQ_WITHOUT_PARENT", "correction_seq 只能用于更正版凭条（需同时提供 correction_of）")
	}
	var out *domain.Receipt
	err := s.store.Update(func(tx *store.Tx) error {
		st := tx.State()
		if _, ok := st.Boxes[boxID]; !ok {
			return notFound("BOX_NOT_FOUND", "测量箱不存在: "+boxID)
		}
		issuedAt := tx.Now()
		if req.IssuedAt != nil {
			issuedAt = *req.IssuedAt
		}

		// 解析要冻结引用的清单版：显式指定或取签发时刻当前生效版。
		var m *domain.Manifest
		if rev := strings.TrimSpace(req.ManifestRevision); rev != "" {
			m = st.Manifests[store.ManifestKey(boxID, rev)]
			if m == nil {
				return notFound("MANIFEST_NOT_FOUND",
					fmt.Sprintf("凭条引用的清单版 %s 在箱 %s 下不存在", rev, boxID))
			}
		} else {
			m = latestEffective(st, boxID, issuedAt)
			if m == nil {
				return conflict("NO_EFFECTIVE_MANIFEST",
					fmt.Sprintf("箱 %s 在 %s 之前没有已生效清单，无法签发凭条", boxID, issuedAt.Format(time.RFC3339)))
			}
		}

		// 解析更正链与序号。
		rootID := ""
		correctionOf := strings.TrimSpace(req.CorrectionOf)
		corrSeq := 0
		if correctionOf != "" {
			parent := st.Receipts[correctionOf]
			if parent == nil || parent.BoxID != boxID {
				return notFound("PARENT_RECEIPT_NOT_FOUND",
					"被更正的凭条不存在或不属于该测量箱: "+correctionOf)
			}
			rootID = parent.RootID
			if rootID == "" {
				rootID = parent.ID
			}
			maxSeq := 0
			for _, r := range st.Receipts {
				if r.RootID == rootID && r.CorrectionSeq > maxSeq {
					maxSeq = r.CorrectionSeq
				}
			}
			corrSeq = maxSeq + 1
			if req.CorrectionSeq != nil {
				corrSeq = *req.CorrectionSeq
				if corrSeq <= 0 {
					return badRequest("INVALID_CORRECTION_SEQ", "更正序号必须为正整数（原版为 0）")
				}
				for _, r := range st.Receipts {
					if r.RootID == rootID && r.CorrectionSeq == corrSeq {
						return conflict("CORRECTION_SEQ_EXISTS",
							fmt.Sprintf("更正序号 %d 在更正链 %s 上已被凭条 %s 占用", corrSeq, rootID, r.ID))
					}
				}
			}
		}

		id := fmt.Sprintf("RCP-%04d", st.NextReceiptSeq())
		if correctionOf == "" {
			rootID = id
			corrSeq = 0
		}

		// 冻结快照：深拷贝清单条目，此后清单换版与本凭条无关。
		items := make([]domain.ReceiptItem, 0, len(m.Items))
		keys := make([]string, 0, len(m.Items))
		for _, it := range m.Items {
			items = append(items, domain.ReceiptItem{Key: it.Key, Name: it.Name, Spec: it.Spec})
			keys = append(keys, it.Key)
		}
		r := &domain.Receipt{
			ID:                  id,
			BoxID:               boxID,
			CourseID:            strings.TrimSpace(req.CourseID),
			RootID:              rootID,
			CorrectionSeq:       corrSeq,
			CorrectionOf:        correctionOf,
			ManifestRevision:    m.Revision,
			FormatVersion:       m.FormatVersion,
			ManifestEffectiveAt: m.EffectiveAt,
			IssuedAt:            issuedAt,
			IssuedBy:            strings.TrimSpace(req.IssuedBy),
			Items:               items,
			Records:             []domain.ReturnRecord{},
			Rev:                 1,
			Status:              domain.ReceiptStatusOpen,
			UpdatedAt:           tx.Now(),
		}
		refreshStatus(r) // 初始化 returned_count/total_count 与状态
		ev := tx.Emit(domain.EventReceiptIssued, boxID, "receipt", id, r.IssuedBy, map[string]any{
			"receipt_id":            id,
			"course_id":             r.CourseID,
			"root_id":               rootID,
			"correction_seq":        corrSeq,
			"correction_of":         correctionOf,
			"manifest_revision":     m.Revision,
			"format_version":        m.FormatVersion,
			"manifest_effective_at": m.EffectiveAt,
			"issued_at":             issuedAt,
			"snapshot_keys":         keys,
			"snapshot_items_hash":   itemsHash(m.Items),
		})
		r.CreatedEventSeq = ev.Seq
		st.Receipts[id] = r
		out = store.Clone(r)
		return nil
	})
	if err != nil {
		return nil, asServiceError(err)
	}
	return out, nil
}

// GetReceipt 读取凭条完整状态（含冻结快照、归还记录、确认信息、rev）。
func (s *Service) GetReceipt(id string) (*domain.Receipt, *Error) {
	out := store.View(s.store, func(st *store.State) *domain.Receipt {
		if r, ok := st.Receipts[id]; ok {
			return store.Clone(r)
		}
		return nil
	})
	if out == nil {
		return nil, notFound("RECEIPT_NOT_FOUND", "凭条不存在: "+id)
	}
	return out, nil
}

// ListReceipts 按条件列出凭条（boxID/courseID/rootID 均可空），按签发链序号排序。
func (s *Service) ListReceipts(boxID, courseID, rootID string) []domain.Receipt {
	return store.View(s.store, func(st *store.State) []domain.Receipt {
		out := make([]domain.Receipt, 0)
		for _, r := range st.Receipts {
			if boxID != "" && r.BoxID != boxID {
				continue
			}
			if courseID != "" && r.CourseID != courseID {
				continue
			}
			if rootID != "" && r.RootID != rootID {
				continue
			}
			out = append(out, store.Clone(*r))
		}
		sort.Slice(out, func(i, j int) bool { return out[i].CreatedEventSeq < out[j].CreatedEventSeq })
		return out
	})
}

// ---------- 用例：归还 ----------

// ReceiptReturn 在指定凭条下登记归还。编号必须在该凭条冻结快照内；重复件自然去重。
func (s *Service) ReceiptReturn(receiptID string, req ReturnItemsRequest) (*ReturnResult, *Error) {
	var res *ReturnResult
	err := s.store.Update(func(tx *store.Tx) error {
		r := tx.State().Receipts[receiptID]
		if r == nil {
			return notFound("RECEIPT_NOT_FOUND", "凭条不存在: "+receiptID)
		}
		accepted, duplicated, se := applyReturnLocked(tx, r, req)
		if se != nil {
			return se
		}
		res = buildReturnResult(r, accepted, duplicated)
		return nil
	})
	if err != nil {
		return nil, asServiceError(err)
	}
	return res, nil
}

// BoxReturn 是箱级“只给量具编号”的归还入口：
//   - 唯一一份待还凭条包含该件 => 精确路由到该凭条；
//   - 多份待还凭条都包含该件（新旧单都需补交）=> 409 + 全部候选坐标，要求显式指定 receipt_id；
//   - 所有凭条中该件均已交回 => 返回已归还位置；
//   - 任何凭条快照都没有该编号 => 404（说明它不属于任何已签发清单）。
func (s *Service) BoxReturn(boxID string, req BoxReturnRequest) (*BoxReturnResult, *Error) {
	boxID = strings.TrimSpace(boxID)
	key := strings.TrimSpace(req.ItemKey)
	checker := strings.TrimSpace(req.CheckerID)
	if key == "" {
		return nil, badRequest("ITEM_KEY_REQUIRED", "必须提供 item_key")
	}
	if checker == "" {
		return nil, badRequest("CHECKER_REQUIRED", "必须提供 checker_id")
	}
	var out *BoxReturnResult
	err := s.store.Update(func(tx *store.Tx) error {
		st := tx.State()
		if _, ok := st.Boxes[boxID]; !ok {
			return notFound("BOX_NOT_FOUND", "测量箱不存在: "+boxID)
		}

		type located struct {
			r    *domain.Receipt
			item *domain.ReceiptItem
		}
		var all []located
		var outstanding []located
		for _, r := range st.Receipts {
			if r.BoxID != boxID {
				continue
			}
			it := r.FindItem(key)
			if it == nil {
				continue
			}
			all = append(all, located{r: r, item: it})
			if !it.Returned {
				outstanding = append(outstanding, located{r: r, item: it})
			}
		}
		// 确定性排序：按签发事件序号。
		sort.Slice(all, func(i, j int) bool { return all[i].r.CreatedEventSeq < all[j].r.CreatedEventSeq })
		sort.Slice(outstanding, func(i, j int) bool { return outstanding[i].r.CreatedEventSeq < outstanding[j].r.CreatedEventSeq })

		if len(outstanding) == 0 {
			if len(all) == 0 {
				return notFound("ITEM_NOT_ON_ANY_RECEIPT",
					fmt.Sprintf("量具 %s 不在箱 %s 的任何已签发凭条清单中", key, boxID),
					map[string]any{"box_id": boxID, "requested_key": key, "box_revisions": revisionsOfBox(st, boxID)})
			}
			locs := make([]Disposition, 0, len(all))
			for _, l := range all {
				locs = append(locs, dispositionOf(l.r, l.item))
			}
			out = &BoxReturnResult{AlreadyReturned: locs}
			return nil
		}

		if len(outstanding) > 1 {
			candidates := make([]Candidate, 0, len(outstanding))
			for _, l := range outstanding {
				candidates = append(candidates, Candidate{
					Disposition:   dispositionOf(l.r, l.item),
					ReturnedCount: l.r.CountReturned(),
					TotalCount:    len(l.r.Items),
					Item:          domain.Item{Key: l.item.Key, Name: l.item.Name, Spec: l.item.Spec},
				})
			}
			return conflict("AMBIGUOUS_RETURN_TARGET",
				fmt.Sprintf("量具 %s 同时出现在 %d 份待归还凭条中（新旧单都需补交）；请在请求中指定 receipt_id，指明处置哪一份中的哪一件",
					key, len(outstanding)),
				map[string]any{"item_key": key, "candidates": candidates})
		}

		// 唯一命中：路由到对应凭条。
		choice := outstanding[0]
		disp := dispositionOf(choice.r, choice.item)
		rr := ReturnItemsRequest{
			CheckerID:      checker,
			At:             req.At,
			Items:          []ReturnItemRequest{{Key: key}},
			IdempotencyKey: req.IdempotencyKey,
		}
		accepted, duplicated, se := applyReturnLocked(tx, choice.r, rr)
		if se != nil {
			return se
		}
		out = &BoxReturnResult{
			Disposition: &disp,
			Result:      buildReturnResult(choice.r, accepted, duplicated),
		}
		return nil
	})
	if err != nil {
		return nil, asServiceError(err)
	}
	return out, nil
}

// ---------- 用例：核对确认（乐观并发） ----------

// ConfirmReceipt 记录核对员对凭条清单的确认。
// 并发语义：所有确认都基于读取到的 Rev 做 CAS；写锁串行化后只有一个能通过 CAS
// （或在清单版校验处被拒），因此两个核对员同时确认不同清单不可能都成功。
func (s *Service) ConfirmReceipt(receiptID string, req ConfirmRequest) (*domain.Receipt, *Error) {
	checker := strings.TrimSpace(req.CheckerID)
	if checker == "" {
		return nil, badRequest("CHECKER_REQUIRED", "必须提供 checker_id")
	}
	checkedRev := strings.TrimSpace(req.CheckedRevision)
	if checkedRev == "" {
		return nil, badRequest("CHECKED_REVISION_REQUIRED", "必须提供 checked_manifest_revision（核对依据的清单版号）")
	}
	var out *domain.Receipt
	err := s.store.Update(func(tx *store.Tx) error {
		st := tx.State()
		r := st.Receipts[receiptID]
		if r == nil {
			return notFound("RECEIPT_NOT_FOUND", "凭条不存在: "+receiptID)
		}

		// 1) 乐观锁 CAS：基于的版本过期则直接冲突。
		if req.ExpectedRev != nil && *req.ExpectedRev != r.Rev {
			return conflict("STALE_REVISION",
				fmt.Sprintf("凭条 %s 已被其他操作推进：期望 rev=%d，当前 rev=%d；请重新读取后再确认",
					r.ID, *req.ExpectedRev, r.Rev),
				map[string]any{"receipt_id": r.ID, "expected_rev": *req.ExpectedRev, "current_rev": r.Rev})
		}
		// 2) 同一凭条只允许一个生效确认。
		if r.Confirmation != nil {
			return conflict("ALREADY_CONFIRMED",
				fmt.Sprintf("凭条 %s 已由核对员 %s 于 %s 确认（依据清单 %s）",
					r.ID, r.Confirmation.CheckerID, r.Confirmation.At.Format(time.RFC3339), r.Confirmation.CheckedRevision),
				map[string]any{"confirmation": r.Confirmation})
		}
		// 3) 版本关系校验：旧凭条只能按自己冻结的清单版核对。
		if checkedRev != r.ManifestRevision {
			return conflict("LIST_REVISION_MISMATCH",
				fmt.Sprintf("凭条 %s 签发时冻结的是清单版 %s，不能按清单版 %s 完成核对；旧单归还核对只认原清单",
					r.ID, r.ManifestRevision, checkedRev),
				map[string]any{
					"receipt_id":          r.ID,
					"required_revision":   r.ManifestRevision,
					"submitted_revision":  checkedRev,
					"available_revisions": revisionsOfBox(st, r.BoxID),
				})
		}

		at := nowOr(tx, req.At)
		baseRev := r.Rev
		ev := tx.Emit(domain.EventReceiptConfirmed, r.BoxID, "receipt", r.ID, checker, map[string]any{
			"checker_id":                checker,
			"checked_manifest_revision": checkedRev,
			"base_rev":                  baseRev,
		})
		r.Confirmation = &domain.Confirmation{
			CheckerID:       checker,
			CheckedRevision: checkedRev,
			At:              at,
			EventSeq:        ev.Seq,
			BaseRev:         baseRev,
		}
		r.Rev++
		r.UpdatedAt = tx.Now()
		out = store.Clone(r)
		return nil
	})
	if err != nil {
		return nil, asServiceError(err)
	}
	return out, nil
}

// ---------- 查询：时刻可见 / 待处置投影 / 变更链 ----------

// VisibleAt 返回某一时刻“当时看得见什么”：该时刻生效的清单版 + 此前已签发的凭条。
func (s *Service) VisibleAt(boxID string, at *time.Time) (*VisibleAtResult, *Error) {
	box, err := s.GetBox(boxID)
	if err != nil {
		return nil, err
	}
	when := time.Now()
	if at != nil {
		when = *at
	}
	return store.View(s.store, func(st *store.State) *VisibleAtResult {
		vis := &VisibleAtResult{At: when, Box: box, Receipts: []domain.Receipt{}}
		if m := latestEffective(st, boxID, when); m != nil {
			vis.Manifest = store.Clone(m)
		}
		for _, r := range st.Receipts {
			if r.BoxID == boxID && !r.IssuedAt.After(when) {
				vis.Receipts = append(vis.Receipts, store.Clone(*r))
			}
		}
		sort.Slice(vis.Receipts, func(i, j int) bool { return vis.Receipts[i].CreatedEventSeq < vis.Receipts[j].CreatedEventSeq })
		return vis
	}), nil
}

// Outstanding 投影箱下全部凭条的待补交件，坐标精确到 receipt + correction_seq + item key。
func (s *Service) Outstanding(boxID string) (*OutstandingResult, *Error) {
	if _, err := s.GetBox(boxID); err != nil {
		return nil, err
	}
	return store.View(s.store, func(st *store.State) *OutstandingResult {
		res := &OutstandingResult{BoxID: boxID, Receipts: []OutstandingReceipt{}}
		var rs []*domain.Receipt
		for _, r := range st.Receipts {
			if r.BoxID == boxID {
				rs = append(rs, r)
			}
		}
		sort.Slice(rs, func(i, j int) bool { return rs[i].CreatedEventSeq < rs[j].CreatedEventSeq })
		for _, r := range rs {
			or := OutstandingReceipt{
				ReceiptID:        r.ID,
				RootID:           r.RootID,
				CorrectionSeq:    r.CorrectionSeq,
				CorrectionOf:     r.CorrectionOf,
				CourseID:         r.CourseID,
				Status:           r.Status,
				ManifestRevision: r.ManifestRevision,
				FormatVersion:    r.FormatVersion,
				IssuedAt:         r.IssuedAt,
				ReturnedCount:    r.CountReturned(),
				TotalCount:       len(r.Items),
				Outstanding:      []domain.Item{},
			}
			for _, it := range r.Items {
				if !it.Returned {
					or.Outstanding = append(or.Outstanding, domain.Item{Key: it.Key, Name: it.Name, Spec: it.Spec})
				}
			}
			res.Receipts = append(res.Receipts, or)
		}
		return res
	}), nil
}

// Chain 查询变更链，可按 boxID / receiptID 过滤；limit<=0 表示全部。
func (s *Service) Chain(boxID, receiptID string, limit int) []domain.Event {
	events := s.store.SnapshotEvents()
	filtered := make([]domain.Event, 0, len(events))
	for _, e := range events {
		if boxID != "" && e.BoxID != boxID {
			continue
		}
		if receiptID != "" && !(e.AggType == "receipt" && e.AggID == receiptID) {
			continue
		}
		filtered = append(filtered, e)
	}
	if limit > 0 && len(filtered) > limit {
		filtered = filtered[len(filtered)-limit:]
	}
	return filtered
}

// VerifyChain 校验哈希链完整性。
func (s *Service) VerifyChain() (bool, int64, int64, string) {
	return s.store.VerifyChain()
}
