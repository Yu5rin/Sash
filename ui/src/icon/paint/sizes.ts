// ペンの太さの選びやすさ：キャンバスの大きさごとの、よく使う太さ（プリセット）と上限、Shift+[ ] の刻み。DOM に触らない。
// 太さの組は 3 つ（鉛筆・消しゴムで共通／ブラシ／図形の線）。ツールごとに覚えるが、鉛筆と消しゴム、直線・四角形・楕円はそれぞれ共通（SPEC §25.18）。

import type { CanvasSize } from './doc';

export type SizeKind = 'pen' | 'brush' | 'shape';

const PRESETS: Record<SizeKind, Record<CanvasSize, readonly number[]>> = {
  pen: { 16: [1, 2, 3, 4, 6, 8], 32: [1, 2, 3, 4, 6, 8, 12, 16], 64: [1, 2, 4, 8, 12, 16, 24] },
  brush: { 16: [1, 2, 3, 4, 6, 8, 12, 16], 32: [1, 2, 3, 4, 6, 8, 12, 16, 24], 64: [1, 2, 4, 8, 12, 16, 24, 32] },
  shape: { 16: [1, 2, 3, 4, 6, 8], 32: [1, 2, 3, 4, 6, 8, 12, 16], 64: [1, 2, 4, 8, 12, 16, 24] },
};

/** よく使う太さのボタン。 */
export function sizePresets(kind: SizeKind, canvas: CanvasSize): readonly number[] {
  return PRESETS[kind][canvas];
}

/** 太さの上限（プリセットの最大）。 */
export function maxSize(kind: SizeKind, canvas: CanvasSize): number {
  const list = PRESETS[kind][canvas];
  return list[list.length - 1]!;
}

/** Shift+[ ] の大きな刻み：現在より小さい（大きい）プリセットのうち、いちばん近いもの。端では動かない。 */
export function stepPreset(kind: SizeKind, canvas: CanvasSize, current: number, dir: -1 | 1): number {
  const list = PRESETS[kind][canvas];
  if (dir > 0) return list.find((v) => v > current) ?? Math.max(current, list[list.length - 1]!);
  return [...list].reverse().find((v) => v < current) ?? Math.min(current, list[0]!);
}
