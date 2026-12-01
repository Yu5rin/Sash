// レイヤー（SPEC §31）：型と、合成の純粋関数。DOM・canvas に触らない。
// 合成は整数だけで行う。書き出し（元画像に入れる前の照合）と読み込み（チャンクの検査）が同じ関数を使うので、
// 「レイヤーを合成した絵」と「元画像の絵」が 1 バイトも違わないかを、どちらの側でも同じ式で確かめられる。

import type { Pixels } from './pixels';
import type { Recipe } from './layerRecipe';

/** レイヤーの枚数の上限（設計書 §1.4）。 */
export const MAX_LAYERS = 8;
/** レイヤーの名前の長さの上限（コードポイントで数える）。 */
export const LAYER_NAME_MAX = 64;

export interface Layer {
  /** セッションの中だけの通し番号（並べ替えても取り違えないため。保存はしない）。 */
  id: number;
  name: string;
  /** キャンバスと同じ大きさ。ストレートアルファ。 */
  pixels: Pixels;
  visible: boolean;
  /** 0〜100 の整数。 */
  opacity: number;
  /** 文字・スタンプのレイヤーをあとで直すときの作り方。画素を直接描き換えたら null に戻す。 */
  recipe: Recipe | null;
}

/** 合成に要る部分だけ（チャンクから読んだものも、Layer も、これに当てはまる）。 */
export interface Compositable {
  pixels: Pixels;
  visible: boolean;
  opacity: number;
}

/** a×b÷d を四捨五入（半分は切り上げ）した整数。a・b は 0 以上の整数、d は正の整数。 */
function mulDivRound(a: number, b: number, d: number): number {
  return Math.floor((2 * a * b + d) / (2 * d));
}

/** 画素のアルファに不透明度（0〜100）をかけた、実効のアルファ（0〜255）。100 のときは元のアルファそのもの。 */
export function effectiveAlpha(alpha: number, opacity: number): number {
  return mulDivRound(alpha, opacity, 100);
}

/**
 * src を dst の上に重ねる（ストレートアルファの source-over。不透明度は実効のアルファに織り込み済みの値 sa）。
 * 0.4.0 の blendColor と同じ式を、整数だけで書いたもの（丸めは「四捨五入。半分は切り上げ」）：
 *   D = 255·sa + da·(255−sa)        （出力のアルファ × 255）
 *   out = round((src·sa·255 + dst·da·(255−sa)) / D)、alpha = round(D / 255)
 * sa = 0 は dst を変えない。sa = 255 か dst が完全に透明なら、src の色をそのまま写す。
 */
function overPixel(dst: Uint8ClampedArray, di: number, src: Uint8ClampedArray, si: number, sa: number): void {
  if (sa === 0) return;
  const da = dst[di + 3]!;
  if (sa === 255 || da === 0) {
    dst[di] = src[si]!;
    dst[di + 1] = src[si + 1]!;
    dst[di + 2] = src[si + 2]!;
    dst[di + 3] = sa;
    return;
  }
  const dw = da * (255 - sa);
  const total = 255 * sa + dw;
  for (let c = 0; c < 3; c++) {
    const n = src[si + c]! * sa * 255 + dst[di + c]! * dw;
    dst[di + c] = Math.floor((2 * n + total) / (2 * total));
  }
  dst[di + 3] = Math.floor((2 * total + 255) / 510);
}

/**
 * **この合成の式（丸め・いちばん下の扱い・不透明度 0 の扱い）は、チャンクの版 1 の一部で、今後変えない**（0.6.0 以降の読み手が、これで照合する。
 * 変えるときは、チャンクの版を上げる）。SPEC §31.5。
 * 表示しているレイヤーを下から順に重ねた絵（レイヤーは変えない）。
 * - 非表示のレイヤー、不透明度 0 のレイヤーは、何も足さない（「いちばん下」にも数えない）。
 * - **いちばん下の表示レイヤーが不透明度 100 なら、その画素をそのまま写して始める**（透明から重ねると、完全に透明な画素の色の成分が
 *   0 にそろい、1 枚だけの絵が元の画素と 1 バイト違ってしまう）。そうでなければ、透明から重ねる。
 * - レイヤーが 0 枚・全部非表示なら、完全に透明な絵。
 */
export function compositeLayers(layers: readonly Compositable[], width: number, height: number): Pixels {
  const out: Pixels = { data: new Uint8ClampedArray(width * height * 4), width, height };
  let bottom = true;
  for (const l of layers) {
    // 非表示・不透明度 0 のレイヤーは、何も足さず、「いちばん下」にも数えない（上のレイヤーが、いちばん下として写される）
    if (!l.visible || l.opacity === 0) continue;
    const src = l.pixels.data;
    if (src.length !== out.data.length) continue; // 大きさが合わないものは足さない（チャンクの検査で、合うものだけが来る）
    if (bottom && l.opacity === 100) {
      out.data.set(src.subarray(0, out.data.length));
    } else {
      for (let i = 0; i < out.data.length; i += 4) {
        const a = src[i + 3]!;
        if (a === 0) continue;
        overPixel(out.data, i, src, i, l.opacity === 100 ? a : effectiveAlpha(a, l.opacity));
      }
    }
    bottom = false;
  }
  return out;
}

/** 2 つの絵が、完全に透明な画素の色の成分も含めて 1 バイトも違わないか。 */
export function samePixelBytes(a: Pixels, b: Pixels): boolean {
  if (a.width !== b.width || a.height !== b.height || a.data.length !== b.data.length) return false;
  for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) return false;
  return true;
}
