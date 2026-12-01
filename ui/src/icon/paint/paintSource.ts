// 描いた絵の元画像（PNG のバイト列）を作る。アイコンエディタ（iconDialog.ts の paintedSource）が、これを通して書く（SPEC §30.4）。
// DOM に触らない。レイヤーの照合（書く側の備え）は、ここに 1 か所だけ置く：レイヤーの合成が絵と 1 バイトも違わないときだけ、チャンクを書く。

import type { CanvasSize } from './doc';
import { chunkForPicture, type ChunkLayers } from './layerChunk';
import type { Pixels } from './pixels';
import { encodePng } from './png';
import { sourceScale, upscaleNearest } from './transform';

export interface PaintSourceBytes {
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
  /** チャンクを書いたレイヤー（書かなかったときは null）。 */
  layers: ChunkLayers | null;
}

/**
 * 描いた絵（キャンバスの大きさ）から、出力の大きさに合わせた整数倍の元画像を作る。
 * layers があり、その合成が絵と 1 バイトも違わなければ、補助チャンク saSh を書く（違えば書かずに、1 枚の絵として書く。例外にはしない）。
 */
export function paintSourceBytes(pixels: Pixels, canvas: CanvasSize, outputSize: number, layers: ChunkLayers | null): PaintSourceBytes {
  const big = upscaleNearest(pixels, sourceScale(canvas, outputSize));
  const payload = chunkForPicture(layers, canvas, pixels);
  return { bytes: encodePng(big, { saSh: payload }), width: big.width, height: big.height, layers: payload ? layers : null };
}
