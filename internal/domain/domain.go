// Package domain 定义文物见本关系服务的核心领域类型。
//
// 服务追踪三类节点（基座 base / 组 group / 片 piece）之间的组装关系。
// 节点的原编号（Num）在登记后不可变：出现重号时靠固定节点 ID 区分，
// 合并不改写任何一方的原编号。
package domain

import (
	"encoding/json"
	"time"
)

type Kind string

const (
	KindBase  Kind = "base"
	KindGroup Kind = "group"
	KindPiece Kind = "piece"
)

// Node 是组装树上的一个节点。ID 为服务内固定标识，Num 为文物原编号。
type Node struct {
	ID     string `json:"id"`
	Num    string `json:"num"`
	Name   string `json:"name"`
	Kind   Kind   `json:"kind"`
	Sample bool   `json:"sample"` // 是否被临时分出做样品
}

// Edge 是一条父子组装关系的一个双时间轴版本。
//
// 有效时间（ValidStart/ValidEnd）：这条关系在文物真实历史上成立的区间，半开 [start, end)。
// 记录时间（RecordedStart/RecordedEnd）：系统在哪个时间区间内「相信」这个版本，半开 [start, end)。
// 补记会把旧版本关闭（RecordedEnd）并写入新版本，旧版本仍然保留可查。
type Edge struct {
	ID            string     `json:"id"`
	ChildID       string     `json:"child_id"`
	ParentID      string     `json:"parent_id"`
	Pos           string     `json:"pos"`       // 编号位置
	PairWith      string     `json:"pair_with"` // 成对组装的对方节点 ID
	ValidStart    time.Time  `json:"valid_start"`
	ValidEnd      *time.Time `json:"valid_end"` // nil 表示至今
	RecordedStart time.Time  `json:"recorded_start"`
	RecordedEnd   *time.Time `json:"recorded_end"` // nil 表示当前最新认知
	EventID       string     `json:"event_id"`     // 产生该版本的固定事件编号
}

// StoredEvent 是事件日志中的一条记录。所有状态变化（登记、拆、合、补记）
// 都先序列化为事件追加到日志，再应用到内存状态；重放日志即可完整重建。
type StoredEvent struct {
	ID         string          `json:"id"`
	Type       string          `json:"type"`
	RecordedAt time.Time       `json:"recorded_at"`
	ValidAt    *time.Time      `json:"valid_at,omitempty"`
	Note       string          `json:"note,omitempty"`
	Payload    json.RawMessage `json:"payload"`
}

// 事件类型。
const (
	EventRegister       = "register"
	EventAttach         = "attach"
	EventDetach         = "detach"
	EventMerge          = "merge"
	EventBackfillDetach = "backfill_detach"
)

// RegisterPayload 登记一个节点。
type RegisterPayload struct {
	NodeID string `json:"node_id"`
	Num    string `json:"num"`
	Name   string `json:"name"`
	Kind   Kind   `json:"kind"`
	Sample bool   `json:"sample"`
}

// AttachPayload 把一个节点装到父节点下的指定位置。
// EdgeID 在提交前分配并写入事件，保证重放产生的边编号与首次提交一致。
type AttachPayload struct {
	EdgeID   string `json:"edge_id"`
	ChildID  string `json:"child_id"`
	ParentID string `json:"parent_id"`
	Pos      string `json:"pos"`
	PairWith string `json:"pair_with"`
}

// DetachPayload 从当前组装路径上拆下一个节点。
type DetachPayload struct {
	ChildID  string `json:"child_id"`
	Reason   string `json:"reason"`
	AsSample bool   `json:"as_sample"`
}

// MergeItem 是一次合并中的一个子项。
type MergeItem struct {
	EdgeID   string `json:"edge_id"`
	ChildID  string `json:"child_id"`
	Pos      string `json:"pos"`
	PairWith string `json:"pair_with"`
}

// MergePayload 一次合并：把多个子项装到同一父节点下，整体成功或整体失败。
type MergePayload struct {
	ParentID string      `json:"parent_id"`
	Items    []MergeItem `json:"items"`
}

// BackfillDetachPayload 补记：某节点其实在 ActualAt 就已经拆下。
// EdgeID 是补记产生的修正版本边的固定编号。
// AsSample 表示这次提前拆下是为了分样送检。
type BackfillDetachPayload struct {
	EdgeID   string    `json:"edge_id"`
	ChildID  string    `json:"child_id"`
	ActualAt time.Time `json:"actual_at"`
	AsSample bool      `json:"as_sample"`
}
