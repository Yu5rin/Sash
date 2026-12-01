// ペイントの絵（PaintDoc）と、保存形式（options.paint の読み書きと検査）。DOM に触らない。
// レイヤーは任意（layers があるときだけ。SPEC §31.6・§31.12）。ないときは、これまでどおり 1 枚の絵（SPEC §28）。

import { applyPlaced, clonePlaced, placedBytes, samePlaced, type Placed } from './placed';
import { compositeLayers, type Layer } from './layers';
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
   * レイヤー（下から上の順。SPEC §31.12）。undefined は「1 枚の絵」（これまでと同じ動き。レイヤーの操作を初めて使ったときに作る）。
   * **layers があるとき、pixels は layers[active].pixels と同じ物（同じ参照）**。ツールは target(doc) だけを通して書くので、
   * 作業中のレイヤーに効く。この同じ参照は、link()（戻す・差し替える・並べ替えるたび）が保つ。
   */
  layers?: Layer[];
  /** 作業中のレイヤー（layers があるときだけ）。 */
  active?: number;
}

export function createDoc(size: CanvasSize, pixels?: Pixels): PaintDoc {
  return { size, pixels: pixels ? clonePixels(pixels) : createPixels(size, size), selection: null, floating: null, placed: null };
}

/**
 * 編集の対象の絵（書き換える先）＝作業中のレイヤーの絵（レイヤーがなければ絵そのもの）。
 * 書き換える所はすべてここを通すので、ツールはどれも作業中のレイヤーに効く（SPEC §31.13）。
 * 見たままの絵を読むとき（スポイト・この絵の色）は target ではなく flatten・sampleDoc を使う。
 */
export function target(doc: PaintDoc): Pixels {
  return doc.pixels;
}

/**
 * pixels を、作業中のレイヤーの絵と同じ参照にそろえる（layers があるときだけ。active は範囲に収める）。
 * layers・active・レイヤーの絵を差し替えたら、必ず呼ぶ（呼ぶのを忘れると、描いた絵が合成に入らない）。
 */
export function link(doc: PaintDoc): void {
  if (!doc.layers || doc.layers.length === 0) return;
  doc.active = Math.min(Math.max(doc.active ?? 0, 0), doc.layers.length - 1);
  doc.pixels = doc.layers[doc.active]!.pixels;
}

/** 編集の対象の絵を丸ごと差し替える（作業中のレイヤーだけが別の絵になる操作で使う）。 */
export function setTarget(doc: PaintDoc, px: Pixels): void {
  doc.pixels = px;
  if (doc.layers) doc.layers[doc.active ?? 0]!.pixels = px;
}

/**
 * **すべてのレイヤー**の絵に同じ変形をかけて差し替える（反転・回転〔選択なし〕・キャンバスの大きさの変更・余白のカット）。
 * レイヤーがなければ、絵 1 枚だけ。全レイヤーが同じ大きさにそろうので、fn は同じ大きさの絵を返すこと。
 */
export function mapAllPixels(doc: PaintDoc, fn: (px: Pixels, index: number) => Pixels): void {
  if (doc.layers) {
    doc.layers.forEach((l, i) => { l.pixels = fn(l.pixels, i); });
    link(doc);
  } else doc.pixels = fn(doc.pixels, 0);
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
  // レイヤーがあるときは、pixels は複製したレイヤーの作業中のもの（同じ参照。二重に複製・計上しない）
  const layers = doc.layers ? doc.layers.map(cloneLayer) : undefined;
  const active = layers ? Math.min(Math.max(doc.active ?? 0, 0), layers.length - 1) : 0;
  return {
    ...(layers ? { layers, active } : {}),
    size: doc.size,
    pixels: layers ? layers[active]!.pixels : clonePixels(doc.pixels),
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
  // 全レイヤーの分を数える（1 枚ずつ足す。pixels は作業中のレイヤーと同じ物なので、レイヤーがあるときは足さない）
  const picture = s.layers ? s.layers.reduce((n, l) => n + pixelBytes(l.pixels), 0) : pixelBytes(s.pixels);
  return picture + (s.selection?.byteLength ?? 0) + (s.floating ? pixelBytes(s.floating.pixels) + s.floating.mask.byteLength : 0) + placedBytes(s.placed);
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
  // レイヤーがあるときは、pixels は作業中のレイヤーなので、上で比べ済み
  if (a.size !== b.size || (!a.layers && !equalPixels(a.pixels, b.pixels)) || !sameMask(a.selection, b.selection) || !samePlaced(a.placed, b.placed)) return false;
  if (a.floating === null || b.floating === null) return a.floating === b.floating;
  return a.floating.x === b.floating.x && a.floating.y === b.floating.y && equalPixels(a.floating.pixels, b.floating.pixels) && sameMask(a.floating.mask, b.floating.mask);
}

/**
 * 浮いた選択と、置いているもの（スタンプ・文字）を重ねた、見たままの絵（doc は変えない）。出力・プレビュー・画面の表示に使う。
 * レイヤーがあるときは、浮いた選択・置いているものを**作業中のレイヤーに重ねてから**、整数の合成（layers.ts）で重ねる（SPEC §31.5・§31.13）。
 * レイヤーが 1 枚（不透明度 100・表示）なら、合成はその絵をそのまま写すので、レイヤーがないときと 1 バイトも違わない。
 */
export function flatten(doc: PaintDoc): Pixels {
  return compose(doc, true);
}

/** flatten と同じで、置いているものを重ねない（スポイトが読む「見たままの色」。浮いた選択は含む）。 */
export function flattenWithoutPlaced(doc: PaintDoc): Pixels {
  return compose(doc, false);
}

function compose(doc: PaintDoc, withPlaced: boolean): Pixels {
  const placed = withPlaced ? doc.placed : null;
  if (!doc.layers) {
    const out = clonePixels(doc.pixels);
    if (doc.floating) blendOver(out, doc.floating.pixels, doc.floating.x, doc.floating.y);
    if (placed) applyPlaced(out, placed);
    return out;
  }
  const active = doc.active ?? 0;
  const list = doc.layers.map((l, i) => {
    if (i !== active || (!doc.floating && !placed)) return l;
    const px = clonePixels(l.pixels);
    if (doc.floating) blendOver(px, doc.floating.pixels, doc.floating.x, doc.floating.y);
    if (placed) applyPlaced(px, placed);
    return { ...l, pixels: px };
  });
  return compositeLayers(list, doc.size, doc.size);
}

/** doc が持つレイヤーの一覧（なければ、絵そのものを 1 枚のレイヤーとして見たもの。画素は同じ参照）。 */
export function layerList(doc: PaintDoc, implicitName: string): Layer[] {
  return doc.layers ?? [{ id: 0, name: implicitName, pixels: doc.pixels, visible: true, opacity: 100, recipe: null }];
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
