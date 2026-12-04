// Package domain 定义“教学量具整箱借用 / 签发凭条版本关系”的核心领域类型。
//
// 业务背景（本题虚构模型）：
//   - Box（测量箱）是虚构测量单元，量具只能按整箱借给课程；
//   - 箱子内的量具清单以 Manifest（清单版）记录，每个版本带“格式版号”和“生效时间”；
//   - 每份 Receipt（使用凭条）在签发那一刻冻结引用一个 ManifestRevision，
//     之后箱内换件产生新清单版，旧凭条的归还核对始终以自己冻结的快照为准；
//   - 更正版凭条通过 CorrectionSeq（更正序号）挂在同一更正链 RootID 下，
//     归还记录只记在具体凭条上，绝不跨单迁移。
package domain

import (
	"encoding/json"
	"time"
)

// DefaultFormatVersion 是本服务记录清单时使用的格式版号（记录格式版本，区别于业务清单版号 Revision）。
const DefaultFormatVersion = "meas-manifest/1"

// 变更链事件类型。
const (
	EventBoxCreated        = "box_created"        // 测量箱建档
	EventManifestPublished = "manifest_published" // 发布新的箱内清单版（含换件）
	EventReceiptIssued     = "receipt_issued"     // 签发凭条（原版或更正版）
	EventItemsReturned     = "items_returned"     // 凭条下登记量具归还
	EventReceiptConfirmed  = "receipt_confirmed"  // 核对员完成清单核对确认
)

// 凭条归还状态（由归还条目数派生）。
const (
	ReceiptStatusOpen     = "open"     // 尚无归还
	ReceiptStatusPartial  = "partial"  // 部分交回
	ReceiptStatusComplete = "complete" // 冻结清单全部交回
)

// Item 是箱内清单中的一件量具（稳定编号 + 名称 + 规格）。
type Item struct {
	Key  string `json:"key"`            // 量具稳定编号（资产号），如 GL-CALIPER-OLD
	Name string `json:"name"`           // 量具名称
	Spec string `json:"spec,omitempty"` // 规格描述
}

// Manifest 是某一时刻的箱内量具清单版本。
type Manifest struct {
	BoxID         string    `json:"box_id"`         // 所属测量箱
	Revision      string    `json:"revision"`       // 清单版号（箱内唯一，业务版本号）
	FormatVersion string    `json:"format_version"` // 格式版号（记录格式版本）
	Seq           int       `json:"seq"`            // 发布序号：变更链顺序，箱内单调
	EffectiveAt   time.Time `json:"effective_at"`   // 生效时间（时刻查询依据）
	PublishedAt   time.Time `json:"published_at"`   // 服务受理发布的时刻（链上时间）
	Note          string    `json:"note,omitempty"` // 版本说明，如“损坏两件换新”
	Items         []Item    `json:"items"`          // 该版清单的完整量具列表
}

// Box 是虚构测量单元（教学量具箱）。本服务只记录版本与凭条，不做库存/采购/账户。
type Box struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Note      string    `json:"note,omitempty"`
	CreatedAt time.Time `json:"created_at"`
}

// ReceiptItem 是凭条签发时冻结的一条清单快照，附带该凭条维度的归还状态。
// 注意：归还状态属于“这一份凭条”，与新清单版、与更正版凭条无关。
type ReceiptItem struct {
	Key            string     `json:"key"`
	Name           string     `json:"name"`
	Spec           string     `json:"spec,omitempty"`
	Returned       bool       `json:"returned"`
	ReturnedAt     *time.Time `json:"returned_at,omitempty"`
	ReturnedBy     string     `json:"returned_by,omitempty"`
	ReturnEventSeq int64      `json:"return_event_seq,omitempty"` // 对应变更链事件序号
}

// ReturnRecord 是一条追加式归还记录（只增不改）。
type ReturnRecord struct {
	ItemKey        string    `json:"item_key"`
	CheckerID      string    `json:"checker_id"`
	At             time.Time `json:"at"`
	EventSeq       int64     `json:"event_seq"`
	IdempotencyKey string    `json:"idempotency_key,omitempty"`
}

// Confirmation 是核对员对凭条 reconciliation 的一次确认；同一凭条只允许一个生效确认。
type Confirmation struct {
	CheckerID       string    `json:"checker_id"`
	CheckedRevision string    `json:"checked_manifest_revision"` // 核对时依据的清单版号
	At              time.Time `json:"at"`
	EventSeq        int64     `json:"event_seq"`
	BaseRev         int       `json:"base_rev"` // 确认所基于的凭条乐观锁版本
}

// Receipt 是一份使用凭条（原版或更正版）。
type Receipt struct {
	ID                  string         `json:"id"`
	BoxID               string         `json:"box_id"`
	CourseID            string         `json:"course_id,omitempty"`     // 借用课程
	RootID              string         `json:"root_id"`                 // 更正链根凭条（原单）ID；原版等于自身 ID
	CorrectionSeq       int            `json:"correction_seq"`          // 更正序号：原版=0，更正版从 1 递增
	CorrectionOf        string         `json:"correction_of,omitempty"` // 直接更正的上一份凭条 ID
	ManifestRevision    string         `json:"manifest_revision"`       // 签发那一刻引用的清单版号（冻结引用）
	FormatVersion       string         `json:"format_version"`
	ManifestEffectiveAt time.Time      `json:"manifest_effective_at"`
	IssuedAt            time.Time      `json:"issued_at"` // 签发时间（时刻查询依据）
	IssuedBy            string         `json:"issued_by,omitempty"`
	Items               []ReceiptItem  `json:"items"`          // 签发时清单快照 + 本单归还状态
	ReturnedCount       int            `json:"returned_count"` // 已交回件数（按快照条目去重计数，随状态同步）
	TotalCount          int            `json:"total_count"`    // 冻结清单总件数
	Records             []ReturnRecord `json:"return_records"` // 本单追加式归还记录
	Confirmation        *Confirmation  `json:"confirmation,omitempty"`
	Rev                 int            `json:"rev"`               // 乐观锁版本，每次状态变更 +1
	Status              string         `json:"status"`            // open/partial/complete
	CreatedEventSeq     int64          `json:"created_event_seq"` // 签发事件在变更链中的序号
	UpdatedAt           time.Time      `json:"updated_at"`
}

// CountReturned 返回本凭条已交回的不同量具件数（按快照条目计，重复确认不重复计数）。
func (r *Receipt) CountReturned() int {
	n := 0
	for i := range r.Items {
		if r.Items[i].Returned {
			n++
		}
	}
	return n
}

// FindItem 按稳定编号查找快照条目，返回指针；未找到返回 nil。
func (r *Receipt) FindItem(key string) *ReceiptItem {
	for i := range r.Items {
		if r.Items[i].Key == key {
			return &r.Items[i]
		}
	}
	return nil
}

// OutstandingKeys 返回尚未交回的量具编号（保持快照顺序）。
func (r *Receipt) OutstandingKeys() []string {
	out := make([]string, 0, len(r.Items))
	for i := range r.Items {
		if !r.Items[i].Returned {
			out = append(out, r.Items[i].Key)
		}
	}
	return out
}

// Event 是变更链上的一条不可变事件，按 Seq 递增并用 PrevHash/Hash 串成哈希链。
type Event struct {
	Seq      int64           `json:"seq"`
	Time     time.Time       `json:"time"` // 服务受理时刻（链上时间）
	Type     string          `json:"type"`
	BoxID    string          `json:"box_id,omitempty"`
	AggType  string          `json:"agg_type"` // box | manifest | receipt
	AggID    string          `json:"agg_id"`
	Actor    string          `json:"actor,omitempty"`
	Payload  json.RawMessage `json:"payload,omitempty"`
	PrevHash string          `json:"prev_hash"`
	Hash     string          `json:"hash"`
}
