// 描いた絵の元画像（PNG のバイト列）を作る。アイコンエディタ（iconDialog.ts の paintedSource）が、これを通して書く（SPEC §31.4）。
// DOM に触らない。レイヤーの照合（書く側の備え）は、ここに 1 か所だけ置く：レイヤーの合成が絵と 1 バイトも違わないときだけ、チャンクを書く。

import { addDictionary, t } from '../../i18n';
import { en } from '../../i18n/en/layers';
import type { CanvasSize } from './doc';
import { carriedFromRead, CHUNK_VERSION, chunkForPicture, parseChunkPayload, readLayers, type CarriedLayers, type ChunkLayers } from './layerChunk';
import { compositeLayers, samePixelBytes } from './layers';
import type { Pixels } from './pixels';
import { encodePng, SASH_CHUNK_MAX } from './png';
import { sourceScale, upscaleNearest } from './transform';

addDictionary(en);

/** 元画像のレイヤーを読んだ結果。検査に通らなかったとき（壊れている・絵と合わない・新しい版）だけ、利用者に知らせる文を添える（チャンクがないときは何も言わない）。 */
export interface LoadedLayers {
  carried: CarriedLayers | null;
  notice: string | null;
}

/** 元画像（PNG のバイト列）のレイヤーを読む。canvas は options.paint.canvas の値。例外は投げない。 */
export function loadSourceLayers(bytes: Uint8Array, canvas: CanvasSize): LoadedLayers {
  const r = readLayers(bytes, canvas);
  const carried = carriedFromRead(r);
  if (r.kind === 'newer') return { carried, notice: t('このレイヤー情報は新しい版の Sash で作られたため、この版では使えません。1 枚の絵として開きます（元の情報は残します）') };
  if (r.kind === 'rejected') return { carried: null, notice: t('レイヤーの情報が絵と合わないため、1 枚の絵として開きます') };
  return { carried, notice: null };
}

/** 新しい版のレイヤー情報（この版では使えない）を持つ絵を、ペイント画面で開くときの知らせ。 */
export function layersLostNotice(): string {
  return t('この絵のレイヤー情報は新しい版の Sash で作られたため、この版では扱えません。1 枚の絵として開き、［完了］で絵が変わると、レイヤー情報は残りません（変えなければ残ります）');
}

/** ［完了］で絵が変わったため、使えなかった（新しい版の）レイヤー情報を残せなかったときの知らせ。 */
export function layersDroppedNotice(): string {
  return t('絵を変えたため、レイヤーの情報は残りませんでした（1 枚の絵になりました）');
}

/** レイヤーを書き込めなかったとき（チャンクの大きさの上限など）の知らせ。見える絵は変わらない。 */
export function layersNotWrittenNotice(): string {
  return t('レイヤーの情報を書き込めなかったため、1 枚の絵として保存しました（見た目は同じです）');
}

/**
 * ［完了］で元画像に書くレイヤーの元を選ぶ（純粋な関数。iconDialog の installPainted が使う）。
 * 見える絵もレイヤーの構成も開いたときのまま（untouched）なら、持ち運んでいる元のチャンク（バイト列のまま書き写す）。
 * そうでなければ、画面のレイヤー（2 枚以上のときだけ。1 枚なら null＝チャンクを書かない）。
 * **変わっているのに古いチャンクを写すと、非表示のレイヤーだけを直した編集が、黙って元に戻る**ので、untouched でないときは写さない。
 */
export function layerSourceFor(prev: CarriedLayers | undefined, untouched: boolean, layers: ChunkLayers | null): CarriedLayers | ChunkLayers | undefined {
  return untouched && prev ? prev : (layers ?? undefined);
}

/** ［完了］のあとに出す知らせ（なければ null）。written は、チャンクを書けたか。 */
export type LayerDoneNotice = 'replaced' | 'dropped' | 'notWritten' | null;

/**
 * 使えなかった（新しい版の）レイヤー情報は、絵を変えて［完了］すると、書けた（版 1 に置き換わる）ときも書かなかったときも、残らないので知らせる。
 * レイヤーを書こうとして書けなかったときも知らせる。利用者が 1 枚に結合したときは知らせない。
 */
export function layerDoneNotice(prev: CarriedLayers | undefined, untouched: boolean, layers: ChunkLayers | null, written: boolean): LayerDoneNotice {
  const lostNewer = !!prev && prev.layers === null && !untouched;
  if (layers && !written) return 'notWritten';
  if (lostNewer) return written ? 'replaced' : 'dropped';
  return null;
}

/** 新しい版のレイヤー情報を、この版で作ったレイヤーに置き換えて保存したときの知らせ。 */
export function layersReplacedNotice(): string {
  return t('新しい版の Sash で作られたレイヤー情報は、この版で作ったレイヤーに置き換わりました（元の情報は残りません）');
}

export interface PaintSourceBytes {
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
  /** チャンクを書いたレイヤー（書かなかったときは null）。 */
  carried: CarriedLayers | null;
}

/**
 * 描いた絵（キャンバスの大きさ）から、出力の大きさに合わせた整数倍の元画像を作る。
 * src がレイヤー（ChunkLayers）なら、その合成が絵と 1 バイトも違わないときだけ、チャンクを組み立てて書く。
 * src が元画像から読んだもの（CarriedLayers）なら、**絵が元画像の絵と 1 バイトも違わないときだけ、そのチャンクのバイト列をそのまま書き写す**
 * （版 1 は、解析した値の合成でも照合する）。違えば書かずに、1 枚の絵として書く（例外にはしない）。
 */
export function paintSourceBytes(pixels: Pixels, canvas: CanvasSize, outputSize: number, src: ChunkLayers | CarriedLayers | null): PaintSourceBytes {
  const big = upscaleNearest(pixels, sourceScale(canvas, outputSize));
  let payload: Uint8Array | null = null;
  let carried: CarriedLayers | null = null;
  if (src && 'raw' in src) {
    const sameAsSource = samePixelBytes(pixels, src.flat) && (src.layers === null || samePixelBytes(compositeLayers(src.layers.layers, canvas, canvas), pixels));
    if (sameAsSource && src.raw.length <= SASH_CHUNK_MAX) {
      payload = src.raw;
      carried = { ...src, flat: pixels };
    }
  } else if (src) {
    payload = chunkForPicture(src, canvas, pixels);
    const back = payload ? parseChunkPayload(payload, canvas) : null;
    if (payload && back) carried = { raw: payload, flat: pixels, layers: back, version: CHUNK_VERSION };
    else payload = null;
  }
  return { bytes: encodePng(big, { saSH: payload }), width: big.width, height: big.height, carried };
}
