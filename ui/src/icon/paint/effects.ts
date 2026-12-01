// 縁取りと影（SPEC §27.3）。どちらも PixelOp（絵と、「元にする中身の範囲」を受け取って、その場で書き換える関数）。
// 普通の色の変更と違い、**mask は書き込みを切らない**。mask は縁取り・影の元にする中身の範囲で、書くのはその外にもはみ出す
// （影がずれて出るため）。書いたものは、いまの絵の下に重ねる（中身の画素は変わらない）。キャンバスの外へ出た分は捨てる。

import type { PixelOp } from './adjust';
import type { Rgba } from './color';
import { blendColor, createPixels, type Pixels } from './pixels';

/** 縁取りの形：角まで（8 方向。四角く広がる）／丸（4 方向。ひし形に広がる）。1 画素では丸が上下左右の 4 方向にあたる。 */
export type OutlineShape = 'corner' | 'round';
export const OUTLINE_SHAPES: readonly OutlineShape[] = ['corner', 'round'];

export const OUTLINE_WIDTH_MAX = 3;
export const SHADOW_OFFSET_MAX = 4;
export const SHADOW_BLUR_MAX = 2;

/** 元にする中身（アルファが 0 でない画素。mask があればその中だけ）の 0/1 の表。 */
function sourceMap(px: Pixels, mask: Uint8Array | null | undefined): Uint8Array {
  const n = px.width * px.height;
  const src = new Uint8Array(n);
  for (let p = 0; p < n; p++) if (px.data[p * 4 + 3] !== 0 && (!mask || mask[p] !== 0)) src[p] = 1;
  return src;
}

/**
 * 中身のアルファを width 画素ぶん広げた範囲（中身そのものを含む。0 / 255）。
 * corner は 8 方向（四角）、round は 4 方向（ひし形）に、1 画素ずつ width 回広げる。
 * mask があれば、その中の画素だけを中身とみなす。
 */
export function dilateAlpha(px: Pixels, width: number, shape: OutlineShape, mask?: Uint8Array | null): Uint8Array {
  const w = px.width;
  const h = px.height;
  let cur = sourceMap(px, mask);
  const steps = Math.max(0, Math.round(width));
  for (let s = 0; s < steps; s++) {
    const next = new Uint8Array(cur);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (cur[y * w + x] === 0) continue;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (shape === 'round' && dx !== 0 && dy !== 0) continue;
            const nx = x + dx;
            const ny = y + dy;
            if (nx >= 0 && ny >= 0 && nx < w && ny < h) next[ny * w + nx] = 1;
          }
        }
      }
    }
    cur = next;
  }
  const out = new Uint8Array(cur.length);
  for (let i = 0; i < cur.length; i++) out[i] = cur[i] ? 255 : 0;
  return out;
}

/** layer（色と、画素ごとの濃さ 0〜255）を、dst の下に重ねる（dst が上、layer が下）。 */
function underlay(dst: Pixels, color: Rgba, alpha: (p: number) => number): void {
  for (let p = 0; p < dst.width * dst.height; p++) {
    const a = alpha(p);
    if (a <= 0) continue;
    const i = p * 4;
    const out = blendColor({ r: color.r, g: color.g, b: color.b, a }, { r: dst.data[i]!, g: dst.data[i + 1]!, b: dst.data[i + 2]!, a: dst.data[i + 3]! });
    dst.data[i] = out.r;
    dst.data[i + 1] = out.g;
    dst.data[i + 2] = out.b;
    dst.data[i + 3] = out.a;
  }
}

/**
 * 縁取り：中身の外側に color を付け、中身の下に重ねる。mask は元にする中身の範囲で、書き込みは切らない。
 * 中身の内側の半透明の画素（一様に半透明の図形・影・ぼかしの内側）は変えない。縁取りが入るのは、
 * 中身の外（アルファ 0）と、**アルファ 0 の画素に隣り合う半透明の画素**（外に面した半透明の縁。下に入れないと透けた輪が残る）だけ。
 * 不透明な画素は変わらない。
 */
export function outlineOp(width: number, shape: OutlineShape, color: Rgba): PixelOp {
  return (px, mask) => underlay(px, color, outlineAlpha(px, mask, width, shape, color));
}

/** 縁取りの、画素ごとの濃さ（0〜255）を求める関数。絵は読むだけで、書き換えない。 */
function outlineAlpha(px: Pixels, mask: Uint8Array | null | undefined, width: number, shape: OutlineShape, color: Rgba): (p: number) => number {
  const src = sourceMap(px, mask);
  const area = dilateAlpha(px, width, shape, mask);
  // 元の絵のアルファ 0 の画素を、同じ太さ・形で広げた範囲（その中にある半透明の画素が、外に面した縁）
  const holes = createPixels(px.width, px.height);
  for (let p = 0; p < px.width * px.height; p++) if (px.data[p * 4 + 3] === 0) holes.data[p * 4 + 3] = 255;
  // 透けた輪を防ぐのに要るのは、外に面した 1 周だけ。太さに関係なく 1 画素だけ広げる（太さ分だと、内側の半透明まで埋まる）
  const nearHole = dilateAlpha(holes, 1, shape);
  return (p) => (area[p] !== 0 && (src[p] === 0 || (px.data[p * 4 + 3]! < 255 && nearHole[p] !== 0)) ? color.a : 0);
}

/** 箱型のぼかしを横・縦に 1 回ずつ（半径 r。範囲の外は 0 として数える）。 */
function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r <= 0) return src;
  const win = 2 * r + 1;
  const tmp = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) {
        const xx = x + k;
        if (xx >= 0 && xx < w) sum += src[y * w + xx]!;
      }
      tmp[y * w + x] = sum / win;
    }
  }
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) {
        const yy = y + k;
        if (yy >= 0 && yy < h) sum += tmp[yy * w + x]!;
      }
      out[y * w + x] = sum / win;
    }
  }
  return out;
}

/**
 * 影：中身のアルファを (dx, dy) だけずらし、ぼかして（箱型を 2 回。blur は半径 0〜2、0 はドットのまま）、color・不透明度 opacity（0〜100）で
 * 中身の下に重ねる。ずらしたぶんがキャンバスの外へ出たら捨てる。mask は元にする中身の範囲で、書き込みは切らない。
 */
export function shadowOp(dx: number, dy: number, color: Rgba, opacity: number, blur: number): PixelOp {
  return (px, mask) => underlay(px, color, shadowAlpha(px, mask, dx, dy, color, opacity, blur));
}

/** 影の、画素ごとの濃さ（0〜255）を求める関数。絵は読むだけで、書き換えない。 */
function shadowAlpha(px: Pixels, mask: Uint8Array | null | undefined, dx: number, dy: number, color: Rgba, opacity: number, blur: number): (p: number) => number {
  const w = px.width;
  const h = px.height;
  const shifted = new Float32Array(w * h);
  const src = sourceMap(px, mask);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (src[y * w + x] === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < w && ny < h) shifted[ny * w + nx] = px.data[(y * w + x) * 4 + 3]! / 255;
    }
  }
  const r = Math.max(0, Math.round(blur));
  const soft = boxBlur(boxBlur(shifted, w, h, r), w, h, r);
  const k = (Math.min(100, Math.max(0, opacity)) / 100) * (color.a / 255) * 255;
  return (p) => Math.round(soft[p]! * k);
}

/**
 * 縁取り・影を、元の絵に重ねずに、**それだけの絵**（色と濃さだけ。完全に透明な画素は 0）として作る関数（絵と元にする範囲を受け取る。絵は書き換えない）。
 * 「新しいレイヤーに作る（下に）」で、作業中のレイヤーの下に入れる絵になる（SPEC §31.15）。
 */
export type EffectLayerMaker = (px: Pixels, mask: Uint8Array | null) => Pixels;

function layerFromAlpha(w: number, h: number, color: Rgba, alpha: (p: number) => number): Pixels {
  const out = createPixels(w, h);
  for (let p = 0; p < w * h; p++) {
    const a = alpha(p);
    if (a <= 0) continue;
    const i = p * 4;
    out.data[i] = color.r;
    out.data[i + 1] = color.g;
    out.data[i + 2] = color.b;
    out.data[i + 3] = Math.min(255, a);
  }
  return out;
}

export function outlineLayer(width: number, shape: OutlineShape, color: Rgba): EffectLayerMaker {
  return (px, mask) => layerFromAlpha(px.width, px.height, color, outlineAlpha(px, mask, width, shape, color));
}

export function shadowLayer(dx: number, dy: number, color: Rgba, opacity: number, blur: number): EffectLayerMaker {
  return (px, mask) => layerFromAlpha(px.width, px.height, color, shadowAlpha(px, mask, dx, dy, color, opacity, blur));
}
