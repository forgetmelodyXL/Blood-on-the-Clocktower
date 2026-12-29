import type { SetupRatio } from './script';

/**
 * 官方 5~15 人配比表（D26）。内置剧本自带 `setupRatios`；导入剧本的官方格式不含配比表，
 * 发牌与投影都从这里派生，保证两种来源对同一人数给出同一套基础配比。
 */
const OFFICIAL_COMPOSITION: ReadonlyArray<
  [players: number, townsfolk: number, outsider: number, minion: number, demon: number]
> = [
  [5, 3, 0, 1, 1],
  [6, 3, 1, 1, 1],
  [7, 5, 0, 1, 1],
  [8, 5, 1, 1, 1],
  [9, 5, 2, 1, 1],
  [10, 7, 0, 2, 1],
  [11, 7, 1, 2, 1],
  [12, 7, 2, 2, 1],
  [13, 9, 0, 3, 1],
  [14, 9, 1, 3, 1],
  [15, 9, 2, 3, 1],
];

/** 官方公式派生的基础配比；超出 5~15 人返回 null。 */
export function officialRatio(players: number): SetupRatio | null {
  const row = OFFICIAL_COMPOSITION.find(([count]) => count === players);
  if (!row) return null;
  return {
    players,
    townsfolk: row[1],
    outsider: row[2],
    minion: row[3],
    demon: row[4],
    travelers: 0,
  };
}
