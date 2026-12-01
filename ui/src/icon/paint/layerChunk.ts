// レイヤーの保存形式（元画像の PNG の補助チャンク `saSH`。SPEC §31.1〜§31.2）：中身の組み立てと、信用しない入力としての検査。DOM に触らない。
//
// 守ること（一度公開すると取り返しがつかない）：
//   1. どの経路で開いても、見える絵は recoverFromSource(元画像) と同じ。レイヤーが戻るのは、表示中のレイヤーを合成した結果がそれと
//      **1 バイトも違わない**ときだけ。合わなければチャンクを無視して、1 枚の絵として開く。
//   2. 中身と合わない古いチャンクが残っていても、有効としては読まない（上の照合で必ず弾く）。
//   3. 出力の PNG（ブックの画像）には入れない。options には何も足さない。
//   4. 読み込みは、例外を投げずに、失敗なら「レイヤーなし」にする。

import type { CanvasSize } from './doc';
import { codePointLength, isCleanText, sanitizeRecipe, type Recipe } from './layerRecipe';
import { compositeLayers, LAYER_NAME_MAX, MAX_LAYERS, samePixelBytes, type Compositable } from './layers';
import type { Pixels } from './pixels';
import { decodePng, readSaShChunk, SASH_CHUNK_MAX } from './png';
import { recoverFromSource } from './transform';

/** チャンクの形式の版。 */
export const CHUNK_VERSION = 1;
/** JSON のバイト数の上限。 */
export const CHUNK_JSON_MAX = 256 * 1024;

/** チャンクに入る 1 枚のレイヤー（id は保存しない）。 */
export interface ChunkLayer extends Compositable {
  name: string;
  recipe: Recipe | null;
}

export interface ChunkLayers {
  /** 作業中のレイヤーの番号（下から数えて 0 始まり）。 */
  active: number;
  /** 下から上の順。 */
  layers: ChunkLayer[];
}

/** 名前を保存できる形にする（制御文字は空白に、長すぎるものはコードポイントで 64 に切る）。 */
export function cleanLayerName(name: string): string {
  const spaced = name.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd');
  return Array.from(spaced).slice(0, LAYER_NAME_MAX).join('');
}

const u32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/**
 * チャンクの中身を組み立てる（版 1 バイト・JSON の長さ 4 バイト〔ビッグエンディアン〕・JSON〔UTF-8〕・各レイヤーの RGBA を下から順に）。
 * 書く側の備え：作ったあと、**読む側と同じ検査にかけ**、通らなければ null を返す（読めないものは書かない）。
 * 枚数・大きさ・サイズの上限を超えるときも null。レシピが検査に通らないレイヤーは、レシピだけを null にして書く。
 */
export function buildChunkPayload(src: ChunkLayers, canvas: CanvasSize): Uint8Array | null {
  try {
    const n = src.layers.length;
    if (n < 1 || n > MAX_LAYERS || !Number.isInteger(src.active) || src.active < 0 || src.active >= n) return null;
    const layers: ChunkLayer[] = src.layers.map((l) => ({
      name: cleanLayerName(l.name),
      visible: l.visible,
      opacity: l.opacity,
      pixels: l.pixels,
      recipe: l.recipe ? sanitizeRecipe(l.recipe, canvas) : null,
    }));
    const encode = () => new TextEncoder().encode(
      JSON.stringify({ canvas, active: src.active, layers: layers.map((l) => ({ name: l.name, visible: l.visible, opacity: l.opacity, recipe: l.recipe })) }),
    );
    let json = encode();
    // JSON が 256KB を超えるときは、いちばん大きいレシピから null にして、画素は残す（レシピ 1 つの上限が 64KB なので、8 枚で超えうる。
    // チャンクごと書かずに、レイヤーを黙って失うよりよい）。SPEC §31.3
    while (json.length > CHUNK_JSON_MAX) {
      let big = -1;
      let bigSize = 0;
      layers.forEach((l, i) => {
        const size = l.recipe ? JSON.stringify(l.recipe).length : 0;
        if (size > bigSize) {
          big = i;
          bigSize = size;
        }
      });
      if (big < 0) return null;
      layers[big]!.recipe = null;
      json = encode();
    }
    const per = canvas * canvas * 4;
    if (json.length > CHUNK_JSON_MAX || 5 + json.length + n * per > SASH_CHUNK_MAX) return null;
    if (layers.some((l) => l.pixels.width !== canvas || l.pixels.height !== canvas || l.pixels.data.length !== per)) return null;
    const out = new Uint8Array(5 + json.length + n * per);
    out[0] = CHUNK_VERSION;
    out.set(u32(json.length), 1);
    out.set(json, 5);
    layers.forEach((l, i) => out.set(l.pixels.data, 5 + json.length + i * per));
    // 読む側と同じ検査に通らないものは書かない
    return parseChunkPayload(out, canvas) ? out : null;
  } catch {
    return null;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * チャンクの中身を検査して読む（共有フォルダの値は信用しない）。通らなければ null。例外は投げない。
 * 検査：データ 1MB 以下・版 1・JSON 256KB 以下（UTF-8 として正しい）・canvas が引数と同じ・レイヤー 1〜8 枚・active が範囲の中・
 * 名前 64 文字以下（制御文字なし）・不透明度 0〜100 の整数・表示の真偽・画素のバイト数がちょうど。
 * レシピは 1 枚ずつ検査して、通らなければそのレイヤーのレシピだけを null にする。未知の鍵は無視する（捨てる）。
 */
export function parseChunkPayload(data: Uint8Array, canvas: CanvasSize): ChunkLayers | null {
  try {
    if (canvas !== 16 && canvas !== 32 && canvas !== 64) return null;
    if (data.length < 5 || data.length > SASH_CHUNK_MAX || data[0] !== CHUNK_VERSION) return null;
    const jsonLen = ((data[1]! << 24) | (data[2]! << 16) | (data[3]! << 8) | data[4]!) >>> 0;
    if (jsonLen > CHUNK_JSON_MAX || 5 + jsonLen > data.length) return null;
    const meta: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(5, 5 + jsonLen)));
    if (!isRecord(meta) || meta['canvas'] !== canvas) return null;
    const rawLayers = meta['layers'];
    if (!Array.isArray(rawLayers) || rawLayers.length < 1 || rawLayers.length > MAX_LAYERS) return null;
    const n = rawLayers.length;
    const active = meta['active'];
    if (typeof active !== 'number' || !Number.isInteger(active) || active < 0 || active >= n) return null;
    const per = canvas * canvas * 4;
    if (data.length !== 5 + jsonLen + n * per) return null;
    const layers: ChunkLayer[] = [];
    for (let i = 0; i < n; i++) {
      const r: unknown = rawLayers[i];
      if (!isRecord(r)) return null;
      const name = r['name'];
      const opacity = r['opacity'];
      if (typeof name !== 'string' || codePointLength(name) > LAYER_NAME_MAX || !isCleanText(name)) return null;
      if (typeof r['visible'] !== 'boolean') return null;
      if (typeof opacity !== 'number' || !Number.isInteger(opacity) || opacity < 0 || opacity > 100) return null;
      const at = 5 + jsonLen + i * per;
      const pixels: Pixels = { data: new Uint8ClampedArray(data.subarray(at, at + per)), width: canvas, height: canvas };
      layers.push({ name, visible: r['visible'], opacity, pixels, recipe: r['recipe'] == null ? null : sanitizeRecipe(r['recipe'], canvas) });
    }
    return { active, layers };
  } catch {
    return null;
  }
}

/**
 * 元画像に付いていたレイヤーのチャンク。**絵が変わらない書き直しでは、raw（チャンクのデータのバイト列）を、そのまま書き写す**
 * （知らない鍵・知らない種類のレシピ・新しい版のチャンクも、解析して書き直さないので、消えない。SPEC §31.2 の拡張の規則）。
 * flat は、そのチャンクが付いていた元画像の絵（書き直す絵がこれと 1 バイトも違わないときだけ、raw を写す）。
 * layers は、版 1 を解析した値（版が新しいときは null。使わない）。
 */
export interface CarriedLayers {
  raw: Uint8Array;
  flat: Pixels;
  layers: ChunkLayers | null;
  /** チャンクの版（1 が、この版が読める形式）。 */
  version: number;
}

/** 元画像の PNG からレイヤーを読む結果。none＝チャンクなし、newer＝新しい版のチャンク（使わないが、残す）、rejected＝あるが使わない。 */
export type LayerRead =
  | { kind: 'layers'; value: ChunkLayers; raw: Uint8Array; flat: Pixels }
  | { kind: 'newer'; version: number; raw: Uint8Array; flat: Pixels }
  | { kind: 'none' }
  | { kind: 'rejected'; reason: 'broken' | 'mismatch' };

/** 読んだ結果から、書き直しで持ち運ぶものを作る（レイヤーなし・使わないものは null）。 */
export function carriedFromRead(r: LayerRead): CarriedLayers | null {
  if (r.kind === 'layers') return { raw: r.raw, flat: r.flat, layers: r.value, version: CHUNK_VERSION };
  if (r.kind === 'newer') return { raw: r.raw, flat: r.flat, layers: null, version: r.version };
  return null;
}

/**
 * 元画像のバイト列（PNG）から、レイヤーを読む。canvas は options.paint.canvas の値。
 * 通るのは、①画素をそのまま読める PNG（decodePng が成功する。canvas で読む経路は、半透明の画素が丸められるので照合に使わない）
 * ②saSH が 1 つだけ・IDAT の前・CRC が合う ③中身の検査に通る ④表示中のレイヤーの合成が recoverFromSource(元画像) と 1 バイトも違わない、の全部のとき。
 * **版が 1 より大きいチャンクは、newer**（解析しない。壊れているとも、絵と合わないとも言わない。使わずに、バイト列を残す）。
 * 例外は投げない（壊れたデータは、必ず none・newer・rejected のどれかになる）。
 */
export function readLayers(bytes: Uint8Array, canvas: CanvasSize): LayerRead {
  try {
    const found = readSaShChunk(bytes);
    if (found.kind === 'none') return { kind: 'none' };
    if (found.kind === 'bad') return { kind: 'rejected', reason: 'broken' };
    const decoded = decodePng(bytes);
    const flat = decoded ? recoverFromSource(decoded, canvas) : null;
    const version = found.data[0] ?? 0;
    if (version > CHUNK_VERSION) return flat ? { kind: 'newer', version, raw: found.data.slice(), flat } : { kind: 'rejected', reason: 'mismatch' };
    const value = parseChunkPayload(found.data, canvas);
    if (!value) return { kind: 'rejected', reason: 'broken' };
    if (!flat) return { kind: 'rejected', reason: 'mismatch' };
    return samePixelBytes(compositeLayers(value.layers, canvas, canvas), flat) ? { kind: 'layers', value, raw: found.data.slice(), flat } : { kind: 'rejected', reason: 'mismatch' };
  } catch {
    return { kind: 'rejected', reason: 'broken' };
  }
}

/**
 * 元画像に入れるチャンクの中身を作る。flat は元画像に書く絵（キャンバスの大きさ）。
 * **書く側の照合**：レイヤーの合成が flat と 1 バイトも違わないときだけ作る（合わないチャンクを書く経路を作らない）。作れなければ null。
 */
export function chunkForPicture(src: ChunkLayers | null, canvas: CanvasSize, flat: Pixels): Uint8Array | null {
  if (!src) return null;
  try {
    if (flat.width !== canvas || flat.height !== canvas) return null;
    const payload = buildChunkPayload(src, canvas);
    if (!payload) return null;
    // 書いたものを読み直した形（検査後の値）で合成する：書く前の値ではなく、読む側が見る値で照合する
    const back = parseChunkPayload(payload, canvas);
    if (!back || !samePixelBytes(compositeLayers(back.layers, canvas, canvas), flat)) return null;
    return payload;
  } catch {
    return null;
  }
}
