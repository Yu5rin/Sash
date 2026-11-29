// グラデーション（線形・円形）。画素に触らない「t の分布」と、色を混ぜて重ねる処理だけを持つ純粋な関数（SPEC §27.2）。
// 色は乗算済みアルファで混ぜてから、ストレートに戻す。透明へのグラデーションで、縁が黒ずまないようにするため。

import { blendColor, type Pixels } from './pixels';
import { tintKeepAlpha } from './stroke';
import type { Rgba } from './color';

export type GradientKind = 'linear' | 'radial';
export const GRADIENT_KINDS: readonly GradientKind[] = ['linear', 'radial'];

/** 終わりの色：背景色、または前景色のまま透明になる。 */
export type GradientEnd = 'secondary' | 'transparent';

/** ディザの 4×4 の Bayer の表（0〜15）。 */
const BAYER4: readonly number[] = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** ディザのしきい値（0〜1）。(x, y) の画素が、t がこれより大きければ終わりの色になる。 */
export function bayerThreshold(x: number, y: number): number {
  return (BAYER4[(y & 3) * 4 + (x & 3)]! + 0.5) / 16;
}

/**
 * 画素ごとの t（0＝始めの色、1＝終わりの色）。a から b へ引いた線に、各画素の中心を落として求める。
 * 円形は、a を中心に、a から b までの距離を半径とする。a と b が同じ点なら、向きも半径も決まらないので、全部 0（呼び出し側は何もしない）。
 * dither が true なら、4×4 の Bayer の表と比べて 0 か 1 に丸める（段が目立たない 2 色のドット絵向き）。
 */
export function gradientCoverage(size: number, a: { x: number; y: number }, b: { x: number; y: number }, kind: GradientKind, dither: boolean): Float32Array {
  const out = new Float32Array(size * size);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return out;
  const radius = Math.sqrt(len2);
  // 画素の中心（+0.5）どうしで測る。始点と終点も画素の中心にあるので、始点の画素は 0、終点の画素は 1 になる
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x - a.x;
      const py = y - a.y;
      let t = kind === 'linear' ? (px * dx + py * dy) / len2 : Math.sqrt(px * px + py * py) / radius;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      out[y * size + x] = dither ? (t > bayerThreshold(x, y) ? 1 : 0) : t;
    }
  }
  return out;
}

/** 2 色を、乗算済みアルファで t だけ混ぜる（ストレートで返す）。両方が透明なら透明。 */
export function mixColors(c0: Rgba, c1: Rgba, t: number): Rgba {
  const a0 = c0.a / 255;
  const a1 = c1.a / 255;
  const a = a0 * (1 - t) + a1 * t;
  if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  const ch = (k: 'r' | 'g' | 'b') => Math.round((c0[k] * a0 * (1 - t) + c1[k] * a1 * t) / a);
  return { r: ch('r'), g: ch('g'), b: ch('b'), a: Math.round(a * 255) };
}

/**
 * グラデーションを dst に重ねる。選択（mask）があればその中だけ。opacity は 0〜100。
 * 通常は、混ぜた色を下の絵の上に重ねる（透明へのグラデーションは、下の絵が透けて見える）。
 * lockAlpha なら、アルファは変えずに、色だけを混ぜた色へ寄せる（アルファが 0 の画素は変えない）。
 * t が 0 の画素で、始めの色のアルファが 0 のとき（前景色が透明）は、何もしない。
 */
export function renderGradient(dst: Pixels, t: Float32Array, c0: Rgba, c1: Rgba, opacity: number, mask?: Uint8Array | null, lockAlpha = false): void {
  const k = Math.min(100, Math.max(0, opacity)) / 100;
  for (let p = 0; p < t.length; p++) {
    if (mask && mask[p] === 0) continue;
    const g = mixColors(c0, c1, t[p]!);
    if (g.a === 0) continue;
    const i = p * 4;
    if (lockAlpha) {
      // 色のアルファは強さ（ca）として渡すので、色は不透明にして渡す
      tintKeepAlpha(dst, i, { r: g.r, g: g.g, b: g.b, a: 255 }, (g.a / 255) * k);
      continue;
    }
    const out = blendColor({ r: dst.data[i]!, g: dst.data[i + 1]!, b: dst.data[i + 2]!, a: dst.data[i + 3]! }, { r: g.r, g: g.g, b: g.b, a: Math.round(g.a * k) });
    dst.data[i] = out.r;
    dst.data[i + 1] = out.g;
    dst.data[i + 2] = out.b;
    dst.data[i + 3] = out.a;
  }
}
