// 左右対称・上下対称（ミラー）。ストロークの「カバレッジ」（stroke.ts）を軸で折り返して、反対側にも同じ形を作る。DOM に触らない。
// 1 回のストロークは 1 つの履歴のまま：反対側は、同じストロークのカバレッジの写しなので、別の操作にはならない（SPEC §26.2）。
//
// 軸の持ち方：画素の縁の座標（画素 x の中心は x + 0.5）で、0.5 刻み。浮動小数の誤差を避けるため、2 倍した整数（x2・y2）で持つ。
//   x2 = 2 × 軸の位置。画素 x の写しは  x' = x2 − 1 − x（中心どうしの折り返し 2·a − (x + 0.5) を、画素の番号に直したもの）。
//   x2 が偶数（軸が画素と画素の間）のときは、どの画素も別の画素に写る。奇数（軸が画素の真ん中）のときは、軸の上の画素は自分自身に写る。
//   キャンバスの大きさは 16・32・64 で、どれも偶数なので、既定（中央＝x2 が size）は、いつも画素の間になる（奇数の幅なら、中央は画素の上になる）。

import type { Coverage } from './stroke';

/** 対称の向き。h＝左右対称（縦の軸）、v＝上下対称（横の軸）、both＝両方（4 方向）。 */
export type MirrorMode = 'off' | 'h' | 'v' | 'both';
export const MIRROR_MODES: readonly MirrorMode[] = ['off', 'h', 'v', 'both'];

export interface MirrorAxis {
  /** 縦の軸（左右対称）の位置の 2 倍。 */
  x2: number;
  /** 横の軸（上下対称）の位置の 2 倍。 */
  y2: number;
}

/** 中央の軸。size が偶数なら画素の間、奇数なら画素の上になる。 */
export function centerAxis(size: number): MirrorAxis {
  return { x2: size, y2: size };
}

/** 軸を絵の中（0.5〜size−0.5。端の画素の中心まで）に収め、0.5 刻みにそろえる。 */
export function clampAxis(axis: MirrorAxis, size: number): MirrorAxis {
  const c = (v: number) => Math.min(2 * size - 1, Math.max(1, Math.round(v)));
  return { x2: c(axis.x2), y2: c(axis.y2) };
}

/** 軸が画素の真ん中を通るか（そのとき、軸の上の画素は自分自身に写る）。 */
export function axisOnPixel(x2: number): boolean {
  return x2 % 2 !== 0;
}

export const mirrorX = (x: number, axis: MirrorAxis): number => axis.x2 - 1 - x;
export const mirrorY = (y: number, axis: MirrorAxis): number => axis.y2 - 1 - y;

/** 対称の向きを、なし → 左右 → 上下 → 両方 → なし の順に進める（Y キー）。 */
export function nextMirrorMode(mode: MirrorMode): MirrorMode {
  return MIRROR_MODES[(MIRROR_MODES.indexOf(mode) + 1) % MIRROR_MODES.length]!;
}

/** (x, y) と、その写し（重なる点は 1 つにする）。off のときは元の 1 点だけ。 */
export function mirrorPoints(x: number, y: number, axis: MirrorAxis, mode: MirrorMode): [number, number][] {
  const xs = mode === 'h' || mode === 'both' ? [x, mirrorX(x, axis)] : [x];
  const ys = mode === 'v' || mode === 'both' ? [y, mirrorY(y, axis)] : [y];
  const out: [number, number][] = [];
  for (const yy of ys) for (const xx of xs) if (!out.some(([a, b]) => a === xx && b === yy)) out.push([xx, yy]);
  return out;
}

/** 1 方向に折り返して、最大値で重ねた新しい配列を返す（外へ出る分は捨てる）。 */
function fold(src: Uint8Array, size: number, horizontal: boolean, axis: MirrorAxis): Uint8Array {
  const out = new Uint8Array(src);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = src[y * size + x]!;
      if (v === 0) continue;
      const xx = horizontal ? mirrorX(x, axis) : x;
      const yy = horizontal ? y : mirrorY(y, axis);
      if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
      const q = yy * size + xx;
      if (v > out[q]!) out[q] = v;
    }
  }
  return out;
}

/**
 * ストロークのカバレッジを、軸で折り返して反対側にも作る（新しい配列を返す。元は変えない）。
 * 反対側との合成は最大値なので、軸の上の画素が二重に塗られても濃くならない（1 回のストロークの中で、重ね塗りで濃くならない、既存の
 * カバレッジ方式と同じ）。向きが both のときは、左右に折り返した結果を、さらに上下に折り返す（4 方向）。
 * off のときは、元の配列をそのまま返す（コピーしない）。
 */
export function mirrorCoverage(cov: Coverage, size: number, axis: MirrorAxis, mode: MirrorMode): Coverage {
  if (mode === 'off') return cov;
  let out: Uint8Array = cov;
  if (mode === 'h' || mode === 'both') out = fold(out, size, true, axis);
  if (mode === 'v' || mode === 'both') out = fold(out, size, false, axis);
  return out;
}

/** 範囲のマスク（0 / 255）の折り返し。元のマスクとの和（どちらかが 255 なら 255）。塗りつぶしの範囲に使う。 */
export function mirrorMask(mask: Uint8Array, size: number, axis: MirrorAxis, mode: MirrorMode): Uint8Array {
  return mirrorCoverage(mask, size, axis, mode);
}
