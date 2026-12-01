// レイヤー（SPEC §31）の試験で使う部品。乱数は種を固定して、同じ入力を何度でも作れるようにする。

import { buildChunkPayload, type ChunkLayer, type ChunkLayers } from '../../src/icon/paint/layerChunk';
import { compositeLayers } from '../../src/icon/paint/layers';
import type { CanvasSize } from '../../src/icon/paint/doc';
import { createPixels, type Pixels } from '../../src/icon/paint/pixels';
import { encodePng } from '../../src/icon/paint/png';
import { upscaleNearest } from '../../src/icon/paint/transform';

export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 0x100000000;
  };
}

/** 半透明・完全に透明（色の成分が 0 でないものを含む）・不透明が混ざった絵。 */
export function randomPixels(size: number, rnd: () => number, opts: { opaque?: boolean; sparse?: number } = {}): Pixels {
  const px = createPixels(size, size);
  for (let i = 0; i < size * size; i++) {
    const r = rnd();
    const a = opts.opaque ? 255 : r < (opts.sparse ?? 0.3) ? 0 : r < 0.5 ? Math.floor(rnd() * 255) + 1 : 255;
    px.data[i * 4] = Math.floor(rnd() * 256);
    px.data[i * 4 + 1] = Math.floor(rnd() * 256);
    px.data[i * 4 + 2] = Math.floor(rnd() * 256);
    px.data[i * 4 + 3] = a; // a が 0 でも、色の成分はそのまま（旧版の絵に残りうる形）
  }
  return px;
}

export const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M3 3h18v18H3z" fill="#0f6cbd"/></svg>';

export function layer(pixels: Pixels, over: Partial<ChunkLayer> = {}): ChunkLayer {
  return { name: 'レイヤー', visible: true, opacity: 100, pixels, recipe: null, ...over };
}

/** n 枚のレイヤー（半透明の絵・不透明度・非表示・レシピを混ぜる）。 */
export function sampleLayers(canvas: CanvasSize, n: number, seed = 1): ChunkLayers {
  const rnd = rng(seed);
  const layers: ChunkLayer[] = [];
  for (let i = 0; i < n; i++) {
    layers.push(
      layer(randomPixels(canvas, rnd, { sparse: 0.6 }), {
        name: i === 0 ? '下絵' : `レイヤー ${i + 1}`,
        opacity: i % 3 === 1 ? 50 + i : 100,
        visible: i !== 2,
        recipe:
          i === 1
            ? { kind: 'stamp', ref: { svg: SVG }, x: 2, y: 3, size: 10, angle: 0, tint: '#0f6cbd', smooth: 0, gap: 1 }
            : i === 3
              ? { kind: 'text', text: '済', font: 'Yu Gothic UI', px: 14, bold: true, color: '#c42b1c', outline: { width: 1, color: '#ffffff' }, smooth: 0, gap: 0, x: 2, y: 1 }
              : null,
      }),
    );
  }
  return { active: n - 1, layers };
}

/** 合成した絵（表示中のレイヤーを重ねたもの）。 */
export function flatOf(l: ChunkLayers, canvas: number): Pixels {
  return compositeLayers(l.layers, canvas, canvas);
}

/** レイヤー付きの元画像（PNG）。scale 倍の最近傍で拡大した絵に、saSH を入れる。 */
export function sourceWithLayers(l: ChunkLayers, canvas: CanvasSize, scale = 2): { bytes: Uint8Array; flat: Pixels } {
  const flat = flatOf(l, canvas);
  const payload = buildChunkPayload(l, canvas);
  if (!payload) throw new Error('payload を作れない');
  return { bytes: encodePng(upscaleNearest(flat, scale), { saSH: payload }), flat };
}

/** チャンクを持たない同じ絵の PNG。 */
export function plainSource(flat: Pixels, scale = 2): Uint8Array {
  return encodePng(upscaleNearest(flat, scale));
}

/** PNG のチャンクの種類を、先頭から順に。 */
export function chunkTypes(bytes: Uint8Array): string[] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: string[] = [];
  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const len = v.getUint32(pos);
    out.push(String.fromCharCode(bytes[pos + 4]!, bytes[pos + 5]!, bytes[pos + 6]!, bytes[pos + 7]!));
    pos += 12 + len;
  }
  return out;
}

/** 種類のチャンクの位置（先頭の長さの欄）。なければ -1。 */
export function chunkAt(bytes: Uint8Array, type: string): number {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const len = v.getUint32(pos);
    if (String.fromCharCode(bytes[pos + 4]!, bytes[pos + 5]!, bytes[pos + 6]!, bytes[pos + 7]!) === type) return pos;
    pos += 12 + len;
  }
  return -1;
}

let crcTable: Uint32Array | null = null;
export function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** saSH チャンクの中身を差し替えた PNG（長さと CRC は正しく付け直す）。壊れた中身を、CRC に邪魔されずに検査へ通すための部品。 */
export function withPayload(bytes: Uint8Array, payload: Uint8Array): Uint8Array {
  const at = chunkAt(bytes, 'saSH');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const oldLen = v.getUint32(at);
  const chunk = new Uint8Array(12 + payload.length);
  new DataView(chunk.buffer).setUint32(0, payload.length);
  chunk.set([0x73, 0x61, 0x53, 0x48], 4);
  chunk.set(payload, 8);
  new DataView(chunk.buffer).setUint32(8 + payload.length, crc32(chunk.subarray(4, 8 + payload.length)));
  const out = new Uint8Array(bytes.length - (12 + oldLen) + chunk.length);
  out.set(bytes.subarray(0, at), 0);
  out.set(chunk, at);
  out.set(bytes.subarray(at + 12 + oldLen), at + chunk.length);
  return out;
}

/** チャンクの JSON を作り替えた payload（画素はそのまま）。 */
export function rewriteJson(payload: Uint8Array, edit: (meta: Record<string, unknown>) => void): Uint8Array {
  const jsonLen = ((payload[1]! << 24) | (payload[2]! << 16) | (payload[3]! << 8) | payload[4]!) >>> 0;
  const meta = JSON.parse(new TextDecoder().decode(payload.subarray(5, 5 + jsonLen))) as Record<string, unknown>;
  edit(meta);
  const json = new TextEncoder().encode(JSON.stringify(meta));
  const rest = payload.subarray(5 + jsonLen);
  const out = new Uint8Array(5 + json.length + rest.length);
  out[0] = payload[0]!;
  new DataView(out.buffer).setUint32(1, json.length);
  out.set(json, 5);
  out.set(rest, 5 + json.length);
  return out;
}

export function payloadOf(bytes: Uint8Array): Uint8Array {
  const at = chunkAt(bytes, 'saSH');
  const len = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(at);
  return bytes.slice(at + 8, at + 8 + len);
}

/** チャンクの種類名を書き換えた PNG（CRC は付け直す）。旧名 saSh を持つ PNG を作る。 */
export function renameChunk(bytes: Uint8Array, from: string, to: string): Uint8Array {
  const at = chunkAt(bytes, from);
  const out = new Uint8Array(bytes);
  const len = new DataView(out.buffer).getUint32(at);
  for (let i = 0; i < 4; i++) out[at + 4 + i] = to.charCodeAt(i);
  new DataView(out.buffer).setUint32(at + 8 + len, crc32(out.subarray(at + 4, at + 8 + len)));
  return out;
}

/** payload の版の 1 バイト目だけを書き換えたもの。 */
export function withVersion(payload: Uint8Array, version: number): Uint8Array {
  const out = new Uint8Array(payload);
  out[0] = version;
  return out;
}
