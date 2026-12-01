// レイヤーの構造の操作（追加・複製・削除・並べ替え・結合。SPEC §31.12）。PaintDoc を直接書き換える純粋な関数で、DOM にも t() にも触らない
// （名前・通し番号は呼び出し側が渡す）。どれも、書き換えたあとに link() で pixels を作業中のレイヤーにそろえる。
// 履歴・確定（浮いた選択・置いているもの）・知らせは、呼び出す側（session.ts）の仕事。

import { link, type PaintDoc } from './doc';
import { compositeLayers, MAX_LAYERS, type Layer } from './layers';
import { clonePixels, createPixels, type Pixels } from './pixels';

/** 操作を断る理由。 */
export type LayerRefusal =
  /** 8 枚あって足せない。 */
  | 'max'
  /** 最後の 1 枚は消せない。 */
  | 'last'
  /** 非表示のレイヤーがあって結合できない（黙って捨てないため）。 */
  | 'hidden'
  /** いちばん上・下で、それ以上動かせない／下に結合する先がない。 */
  | 'edge'
  /** 縁取り・影を付ける中身がない（空のレイヤーを作らない）。 */
  | 'empty';

export function layerCount(doc: PaintDoc): number {
  return doc.layers?.length ?? 1;
}

/** 新しい空のレイヤー（完全に透明）。 */
export function blankLayer(id: number, name: string, size: number): Layer {
  return { id, name, pixels: createPixels(size, size), visible: true, opacity: 100, recipe: null };
}

/** 1 枚の絵を、レイヤー 1 枚（名前 name）に作り替える（すでにレイヤーがあれば何もしない）。絵の画素は、そのレイヤーの画素になる（同じ参照）。 */
export function ensureLayers(doc: PaintDoc, id: number, name: string): Layer[] {
  if (!doc.layers) {
    doc.layers = [{ id, name, pixels: doc.pixels, visible: true, opacity: 100, recipe: null }];
    doc.active = 0;
  }
  return doc.layers;
}

/**
 * レイヤーを index の位置（0 が最背面）に差し込む。makeActive なら、それを作業中にする。そうでなければ、作業中のレイヤーはそのまま（番号だけ追う）。
 * 8 枚あれば何もせず 'max'。
 */
export function insertLayer(doc: PaintDoc, index: number, layer: Layer, makeActive: boolean): LayerRefusal | null {
  const layers = doc.layers!;
  if (layers.length >= MAX_LAYERS) return 'max';
  const at = Math.min(Math.max(index, 0), layers.length);
  const wasActive = doc.active ?? 0;
  layers.splice(at, 0, layer);
  doc.active = makeActive ? at : at <= wasActive ? wasActive + 1 : wasActive;
  link(doc);
  return null;
}

/** index のレイヤーを複製して、その上に差し込み、作業中にする。 */
export function duplicateLayer(doc: PaintDoc, index: number, id: number, name: string): LayerRefusal | null {
  const layers = doc.layers!;
  if (layers.length >= MAX_LAYERS) return 'max';
  const src = layers[index]!;
  const copy: Layer = { ...src, id, name, pixels: clonePixels(src.pixels), recipe: src.recipe ? (JSON.parse(JSON.stringify(src.recipe)) as Layer['recipe']) : null };
  return insertLayer(doc, index + 1, copy, true);
}

/** index のレイヤーを消す。最後の 1 枚は消せない（'last'）。作業中のレイヤーを消したら、その下のレイヤー（なければ新しい最背面）が作業中になる。 */
export function removeLayer(doc: PaintDoc, index: number): LayerRefusal | null {
  const layers = doc.layers!;
  if (layers.length <= 1) return 'last';
  const wasActive = doc.active ?? 0;
  layers.splice(index, 1);
  if (index < wasActive) doc.active = wasActive - 1;
  else if (index === wasActive) doc.active = Math.max(0, index - 1);
  link(doc);
  return null;
}

/** index のレイヤーを、dir（+1 で上へ・−1 で下へ）動かす。作業中のレイヤーは、動かしたレイヤーに付いていく。端では 'edge'。 */
export function moveLayer(doc: PaintDoc, index: number, dir: -1 | 1): LayerRefusal | null {
  const layers = doc.layers!;
  const to = index + dir;
  if (to < 0 || to >= layers.length) return 'edge';
  const wasActive = doc.active ?? 0;
  const [l] = layers.splice(index, 1);
  layers.splice(to, 0, l!);
  doc.active = wasActive === index ? to : wasActive === to ? index : wasActive;
  link(doc);
  return null;
}

/**
 * index のレイヤーを、すぐ下のレイヤーに結合する（見た目は、丸めの範囲を除いて変わらない：2 枚を整数の合成で重ねた絵を、下のレイヤー
 * 〔名前と並びはそのまま。不透明度 100・表示〕の絵にする）。どちらかが非表示なら 'hidden'（非表示のレイヤーの中身を黙って捨てないため）。いちばん下なら 'edge'。
 */
export function mergeDown(doc: PaintDoc, index: number): LayerRefusal | null {
  const layers = doc.layers!;
  if (index <= 0 || index >= layers.length) return 'edge';
  const lower = layers[index - 1]!;
  const upper = layers[index]!;
  if (!lower.visible || !upper.visible) return 'hidden';
  const merged: Pixels = compositeLayers([lower, upper], doc.size, doc.size);
  layers.splice(index - 1, 2, { ...lower, pixels: merged, visible: true, opacity: 100, recipe: null });
  doc.active = index - 1;
  link(doc);
  return null;
}

/** すべてのレイヤーを 1 枚にする（合成した絵が、そのまま 1 枚のレイヤー〔いちばん下の名前〕になる）。非表示のレイヤーがあれば 'hidden'。 */
export function mergeAll(doc: PaintDoc): LayerRefusal | null {
  const layers = doc.layers!;
  if (layers.length <= 1) return 'edge';
  if (layers.some((l) => !l.visible)) return 'hidden';
  const merged = compositeLayers(layers, doc.size, doc.size);
  doc.layers = [{ ...layers[0]!, pixels: merged, visible: true, opacity: 100, recipe: null }];
  doc.active = 0;
  link(doc);
  return null;
}

/** 「レイヤー N」の形の、いまの名前と重ならない名前（N は 1 から数えて最初の空き）。make が名前を作る（t() を持ち込まないため、呼び出し側が渡す）。 */
export function freeLayerName(names: readonly string[], make: (n: number) => string): string {
  const used = new Set(names);
  for (let n = 1; ; n++) if (!used.has(make(n))) return make(n);
}

/** 完全に透明か（中身がないレイヤーか）。 */
export function isBlank(px: Pixels): boolean {
  for (let i = 3; i < px.data.length; i += 4) if (px.data[i] !== 0) return false;
  return true;
}
