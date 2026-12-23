// Package coordinates 沿用 BOTWmap 的坐标校验和地图投影。Y 是海拔，Z 向南。
package coordinates

func abs32(v float32) float32 {
	if v < 0 {
		return -v
	}
	return v
}

const (
	MinX, MaxX     = -7000.0, 7000.0
	MinZ, MaxZ     = -7000.0, 7000.0
	MinAlt, MaxAlt = -600.0, 5000.0
)

// ValidTriple 校验内存序三元组 (X, alt, Z) 是否为合法玩家坐标。
// 判据：
//   - NaN 单独判（与任何数比较都是 false，范围检查抓不住）
//   - 全零 = 标题/加载画面槽未初始化
//   - 近零簇（原点残留）
//   - 单轴近零且高度贴地（<5）= 失效偏移常读到的按钮/未初始化槽
//   - 单轴 denormal 垃圾
//   - 地图范围
func ValidTriple(x, alt, z float32) bool {
	if x != x || alt != alt || z != z {
		return false // NaN
	}
	if x == 0 && alt == 0 && z == 0 {
		return false
	}
	if abs32(x) < 5 && abs32(z) < 5 {
		return false // 近零簇（原点残留）
	}
	if (abs32(x) < 5 && alt < 5) || (abs32(z) < 5 && alt < 5) {
		return false // 未初始化/按钮槽
	}
	if abs32(x) < 1e-20 || abs32(z) < 1e-20 {
		return false // 单轴 denormal
	}
	if x <= MinX || x >= MaxX || z <= MinZ || z >= MaxZ ||
		alt <= MinAlt || alt >= MaxAlt {
		return false
	}
	// BOTW 地图坐标在千位级，排除 (30,80,100) 这种引擎内部小向量。
	// Q20 修正：原为 |x|<100 || |z|<100（单轴即拒），导致传送/行走到地图中心带
	// （|x|<100，如 x=-28）的合法玩家坐标被当垃圾拒绝——固定偏移永远锁不上、
	// 解码循环死转。改为三轴都小才拒（引擎小向量三轴皆小，玩家位置 z 或 alt 必大）。
	if abs32(x) < 100 && abs32(z) < 100 && alt < 100 {
		return false
	}
	return true
}

// ToMap 将世界平面坐标投影到 BOTWmap 的原始像素坐标。
func ToMap(x, z float32) (mx, my float32) {
	return 2*x + 12000, 2*z + 10000
}
