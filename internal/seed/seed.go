// Package seed 向服务写入需求 5 的固定样例：
// 同一测量箱更换两件量具，旧凭条在新清单生效后先归回一件，
// 用于 `go run ./cmd/server -seed` 后配合 scripts/demo.sh 手工验证。
package seed

import (
	"time"

	"receiptver/internal/domain"
	"receiptver/internal/service"
)

// Load 写入固定时间线的样例数据（重复调用同一进程内的新服务即可；不做去重）。
func Load(svc *service.Service) error {
	tz := time.FixedZone("CST", 8*60*60)
	t0 := time.Date(2026, 3, 1, 9, 0, 0, 0, tz) // V1 生效
	t1 := t0.Add(2 * time.Hour)                 // 旧课程签发 R1
	t2 := t0.Add(24 * time.Hour)                // 换两件后 V2 生效
	t3 := t2.Add(3 * time.Hour)                 // 旧单先归回一件

	if _, err := svc.CreateBox(service.CreateBoxRequest{
		ID:   "BOX-DEMO",
		Name: "力学测量箱（虚构测量单元）",
		Note: "需求5样例：同箱换两件，旧凭条先归回一件",
	}); err != nil {
		return err
	}

	if _, err := svc.PublishManifest("BOX-DEMO", service.PublishManifestRequest{
		Revision:      "LIST-V1",
		FormatVersion: domain.DefaultFormatVersion,
		EffectiveAt:   &t0,
		Actor:         "seed",
		Note:          "课程首轮清单（旧件：卡尺、千分尺）",
		Items: []domain.Item{
			{Key: "GL-RULER-01", Name: "钢直尺", Spec: "300mm"},
			{Key: "GL-CALIPER-OLD", Name: "游标卡尺（损坏旧件）", Spec: "0-150mm"},
			{Key: "GL-MIC-OLD", Name: "外径千分尺（损坏旧件）", Spec: "0-25mm"},
		},
	}); err != nil {
		return err
	}

	r1, err := svc.IssueReceipt(service.IssueReceiptRequest{
		BoxID:            "BOX-DEMO",
		CourseID:         "COURSE-2026-SPRING-A",
		ManifestRevision: "LIST-V1",
		IssuedAt:         &t1,
		IssuedBy:         "课程办",
	})
	if err != nil {
		return err
	}

	if _, err := svc.PublishManifest("BOX-DEMO", service.PublishManifestRequest{
		Revision:      "LIST-V2",
		FormatVersion: domain.DefaultFormatVersion,
		EffectiveAt:   &t2,
		Actor:         "设备管理员",
		Note:          "两件损坏件换新：旧卡尺/旧千分尺 -> 新卡尺/新千分尺",
		Items: []domain.Item{
			{Key: "GL-RULER-01", Name: "钢直尺", Spec: "300mm"},
			{Key: "GL-CALIPER-NEW", Name: "游标卡尺（换新）", Spec: "0-150mm"},
			{Key: "GL-MIC-NEW", Name: "外径千分尺（换新）", Spec: "0-25mm"},
		},
	}); err != nil {
		return err
	}

	// 旧课程做完，旧凭条先归回第一件（被换掉的旧卡尺）。
	if _, err := svc.ReceiptReturn(r1.ID, service.ReturnItemsRequest{
		CheckerID: "核对员-林",
		At:        &t3,
		Items:     []service.ReturnItemRequest{{Key: "GL-CALIPER-OLD"}},
	}); err != nil {
		return err
	}
	return nil
}
