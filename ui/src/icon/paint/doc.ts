// ペイントの絵（PaintDoc）と、保存形式（options.paint の読み書きと検査）。DOM に触らない。
// 1 枚の絵だけ（レイヤーは第 5 回。SPEC §28）。

import { applyPlaced, clonePlaced, placedBytes, samePlaced, type Placed } from './placed';
import type { Layer } from './layers';
import { blendOver, clonePixels, createPixels, equalPixels, pixelBytes, type Pixels } from './pixels';

export type CanvasSize = 16 | 32 | 64;
export const CANVAS_SIZES: readonly CanvasSize[] = [16, 32, 64];

/** 動かしている途中の選択（持ち上げた画素）。pixels と mask は同じ大きさで、(x, y) が絵の上の左上。 */
export interface Floating {
  pixels: Pixels;
  /** 持ち上げた形（0 / 255）。四角形なら全部 255。 */
  mask: Uint8Array;
  x: number;
  y: number;
  /** 回転の中心（小数）。回すたびに位置を丸めて少しずつずれないよう、回している間だけ持つ。動かしたら捨てる。 */
  center?: { x: number; y: number };
}

export interface PaintDoc {
  size: CanvasSize;
  pixels: Pixels;
  /** 絵と同じ大きさのマスク（0 / 255）。null は選択なし（全体が対象）。 */
  selection: Uint8Array | null;
  floating: Floating | null;
  /** 置いているもの（スタンプ・文字。確定するまでは画素にならない）。浮いた選択と同じく、1 つだけ持てる（SPEC §28.1）。 */
  placed: Placed | null;
  /**
   * レイヤー（第 5 回。SPEC §31.5）。**この段階では、画面もツールも使わない**（いつも undefined で、表示・出力・編集は pixels だけを見る）。
   * 履歴が全レイヤーの分を数え・複製し・比べ・戻せる形だけを先に決めておく。次の段階で pixels を layers[active].pixels に置き換える。
   * undefined のときの動きは、これまでと同じ。
   */
  layers?: Layer[];
  /** 作業中のレイヤー（layers があるときだけ）。 */
  active?: number;
}

export function createDoc(size: CanvasSize, pixels?: Pixels): PaintDoc {
  return { size, pixels: pixels ? clonePixels(pixels) : createPixels(size, size), selection: null, floating: null, placed: null };
}

/**
 * 編集の対象の絵（書き換える先）。今は 1 枚だけなので doc.pixels そのもの。
 * 書き換える所はすべてここを通すことで、レイヤーを足すとき（第 5 回）に呼び出し側を変えずに済む。
 * 見たままの絵を読むとき（スポイト・この絵の色）は target ではなく flatten を使う。
 */
export function target(doc: PaintDoc): Pixels {
  return doc.pixels;
}

/** 編集の対象の絵を丸ごと差し替える（変形・キャンバスの大きさの変更など、別の大きさの絵になる操作で使う）。 */
export function setTarget(doc: PaintDoc, px: Pixels): void {
  doc.pixels = px;
}

/** 履歴に積む複製。 */
export interface DocSnapshot {
  /** キャンバスの大きさ（大きさを変える操作も、1 手として戻せるように持つ）。 */
  size: CanvasSize;
  pixels: Pixels;
  selection: Uint8Array | null;
  floating: Floating | null;
  /** 置いているもの。元になる絵（art・glyph）は書き換えないので、複製せずに参照を共有する。 */
  placed: Placed | null;
  /** レイヤー（あるときだけ。全レイヤーの画素を複製して持つ）。 */
  layers?: Layer[];
  active?: number;
}

function cloneLayer(l: Layer): Layer {
  return { ...l, pixels: clonePixels(l.pixels), recipe: l.recipe ? (JSON.parse(JSON.stringify(l.recipe)) as Layer['recipe']) : null };
}

export function snapshotDoc(doc: PaintDoc): DocSnapshot {
  return {
    ...(doc.layers ? { layers: doc.layers.map(cloneLayer), active: doc.active ?? 0 } : {}),
    size: doc.size,
    pixels: clonePixels(doc.pixels),
    selection: doc.selection ? new Uint8Array(doc.selection) : null,
    floating: doc.floating ? { pixels: clonePixels(doc.floating.pixels), mask: new Uint8Array(doc.floating.mask), x: doc.floating.x, y: doc.floating.y, ...(doc.floating.center ? { center: { ...doc.floating.center } } : {}) } : null,
    placed: clonePlaced(doc.placed),
  };
}

/** 複製を絵に戻す（履歴の中の複製を壊さないよう、もう一度複製して入れる）。 */
export function restoreDoc(doc: PaintDoc, snap: DocSnapshot): void {
  const copy = snapshotDoc({ ...snap });
  doc.size = copy.size;
  doc.pixels = copy.pixels;
  doc.selection = copy.selection;
  doc.floating = copy.floating;
  doc.placed = copy.placed;
  if (copy.layers) {
    doc.layers = copy.layers;
    doc.active = copy.active ?? 0;
  } else {
    delete doc.layers;
    delete doc.active;
  }
}

export function snapshotBytes(s: DocSnapshot): number {
  // 全レイヤーの分を数える（共有はしていない複製なので、1 枚ずつ足す。多めに数える側に倒して、上限を超えないようにする）
  const layerBytes = s.layers ? s.layers.reduce((n, l) => n + pixelBytes(l.pixels), 0) : 0;
  return layerBytes + pixelBytes(s.pixels) + (s.selection?.byteLength ?? 0) + (s.floating ? pixelBytes(s.floating.pixels) + s.floating.mask.byteLength : 0) + placedBytes(s.placed);
}

function sameMask(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameLayers(a: Layer[] | undefined, b: Layer[] | undefined, activeA: number | undefined, activeB: number | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.length !== b.length || (activeA ?? 0) !== (activeB ?? 0)) return false;
  return a.every((l, i) => {
    const m = b[i]!;
    return l.id === m.id && l.name === m.name && l.visible === m.visible && l.opacity === m.opacity && JSON.stringify(l.recipe) === JSON.stringify(m.recipe) && equalPixels(l.pixels, m.pixels);
  });
}

export function sameSnapshot(a: DocSnapshot, b: DocSnapshot): boolean {
  if (!sameLayers(a.layers, b.layers, a.active, b.active)) return false;
  if (a.size !== b.size || !equalPixels(a.pixels, b.pixels) || !sameMask(a.selection, b.selection) || !samePlaced(a.placed, b.placed)) return false;
  if (a.floating === null || b.floating === null) return a.floating === b.floating;
  return a.floating.x === b.floating.x && a.floating.y === b.floating.y && equalPixels(a.floating.pixels, b.floating.pixels) && sameMask(a.floating.mask, b.floating.mask);
}

/** 浮いた選択と、置いているもの（スタンプ・文字）を重ねた、見たままの絵（doc は変えない）。出力・プレビュー・画面の表示に使う。 */
export function flatten(doc: PaintDoc): Pixels {
  const out = clonePixels(doc.pixels);
  if (doc.floating) blendOver(out, doc.floating.pixels, doc.floating.x, doc.floating.y);
  if (doc.placed) applyPlaced(out, doc.placed);
  return out;
}

// ---- 保存形式（options.paint） ----

export interface PaintMeta {
  v: 1;
  canvas: CanvasSize;
}

function optionsPaint(options: unknown): Record<string, unknown> | null {
  if (typeof options !== 'object' || options === null) return null;
  const p = (options as Record<string, unknown>)['paint'];
  return typeof p === 'object' && p !== null && !Array.isArray(p) ? (p as Record<string, unknown>) : null;
}

/**
 * options.paint を読む。共有フォルダの値は信用しないので、形（v・canvas の値）と、元画像の大きさ（正方形で、
 * キャンバスの 1・2・4 倍）が合うときだけ返す。通らなければ null（普通の画像として扱う）。
 * 元画像のブロックがそろっているかは、画素を見る recoverFromSource が確かめる。
 */
export function readPaintMeta(options: unknown, sourceWidth: number, sourceHeight: number): PaintMeta | null {
  const p = optionsPaint(options);
  if (!p || p['v'] !== 1) return null;
  const canvas = p['canvas'];
  if (canvas !== 16 && canvas !== 32 && canvas !== 64) return null;
  if (sourceWidth !== sourceHeight || sourceWidth % canvas !== 0) return null;
  const k = sourceWidth / canvas;
  if (k !== 1 && k !== 2 && k !== 4) return null;
  return { v: 1, canvas };
}

/** もっと新しい版の形式（v が 2 以上）か。描き直しはできないと知らせて、普通の画像として扱う。 */
export function isNewerPaintMeta(options: unknown): boolean {
  const v = optionsPaint(options)?.['v'];
  return typeof v === 'number' && v > 1;
}

/** options に paint を足した新しいオブジェクト。 */
export function withPaintMeta<T extends object>(options: T, canvas: CanvasSize): T & { paint: PaintMeta } {
  return { ...options, paint: { v: 1, canvas } };
}

/** options から paint を外した新しいオブジェクト（一括取り込みと、新しい画像を読み込んだときに使う）。 */
export function withoutPaintMeta<T extends object>(options: T): Omit<T, 'paint'> {
  const copy = { ...options } as T & { paint?: unknown };
  delete copy.paint;
  return copy;
}
