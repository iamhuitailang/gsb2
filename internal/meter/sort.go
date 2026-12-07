package meter

import "sort"

// sortPoints 先按时刻、再按同刻顺序（旧读数→换表→新读数）排列。
func sortPoints(pts []Point) {
	sort.SliceStable(pts, func(i, j int) bool {
		if !pts[i].At.Equal(pts[j].At) {
			return pts[i].At.Before(pts[j].At)
		}
		if pts[i].rank != pts[j].rank {
			return pts[i].rank < pts[j].rank
		}
		return pts[i].Serial < pts[j].Serial
	})
}
