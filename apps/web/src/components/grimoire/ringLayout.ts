/**
 * 魔典几何（《响应式与缩放策略 v1.0》§4）。
 *
 * 相邻两座中心的弦长 d = 2R·sin(π/N)，不重叠条件 d ≥ S + 8，
 * 于是 R_min = k(N)·(S + 8)，k(N) = 1 / (2 sin(π/N))。
 * 半径取 R_max = min(W, H)/2 − S/2 − 8（把环画满容器），只要 R_max ≥ R_min 就可用。
 */

/** k(N) 查表（5–15 座），避免把 Math.sin 带进渲染路径。 */
const K = [
  0, 0, 0, 0, 0, 0.8507, 1, 1.1524, 1.3066, 1.4619, 1.618, 1.7747, 1.9319, 2.0893, 2.247, 2.4049,
];

/** 相邻座位卡的最小净距（§4.1 的 g）。 */
const GAP = 8;
/** 环四周留白（§4.1 的 8）。 */
const PAD = 8;
/** 从大到小尝试，44 也放不下就退列表。 */
const SIZES = [72, 64, 56, 48, 44];

export type RingDensity = 'compact' | 'normal' | 'full';

export type RingLayout = { mode: 'ring'; seat: number; radius: number } | { mode: 'list' };

/** 座位卡尺寸决定卡内密度：44/48 无角色名，56/64 有，72 完整（§4.3.2）。 */
export function densityOf(seatSize: number): RingDensity {
  if (seatSize <= 48) return 'compact';
  if (seatSize <= 64) return 'normal';
  return 'full';
}

/**
 * 按魔典容器内容宽 `w`、可用高 `h`、座位数 `n` 选型。
 * 环本身是正方形（2R + S + 16 = W），纵向放不下时由外层栏滚动承担，不靠缩卡片硬塞。
 */
export function layoutRing(w: number, h: number, n: number): RingLayout {
  if (n < 5 || n > 15) return { mode: 'list' };
  const box = Math.min(w, h);
  for (const seat of SIZES) {
    const minRadius = K[n]! * (seat + GAP);
    const maxRadius = box / 2 - seat / 2 - PAD;
    if (maxRadius >= minRadius) return { mode: 'ring', seat, radius: maxRadius };
  }
  return { mode: 'list' };
}
