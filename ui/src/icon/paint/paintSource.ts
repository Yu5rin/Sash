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

/** レイヤー付きの絵を、いまのペイント画面（レイヤーを扱えない）で開くときの知らせ。 */
export function layersLostNotice(): string {
  return t('この絵にはレイヤーがありますが、いまのペイント画面では扱えません。［完了］で絵が変わると、1 枚の絵になります（変えなければ、レイヤーは残ります）');
}

/** ［完了］で絵が変わったため、レイヤーを残せなかったときの知らせ。 */
export function layersDroppedNotice(): string {
  return t('絵を変えたため、レイヤーの情報は残りませんでした（1 枚の絵になりました）');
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
