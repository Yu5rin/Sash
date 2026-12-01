import { describe, expect, it } from 'vitest';
import { createPixels, setPixel, type Pixels } from './fixtures/old-v041/pixels';
import { decodePng, encodePng } from './fixtures/old-v041/png';
import { recoverFromSource, upscaleNearest } from './fixtures/old-v041/transform';

// 旧版（v0.4.1。0.5.3 の同じファイルと内容が同じ）の実物が、PNG の補助チャンクを無視して同じ画素を読むことの確かめ。
// この試験は、新しい書き出し・読み取りのコードに頼らない：チャンクは、試験の中で組み立てる（旧版の読み方だけを見る）。

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i]!;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** IHDR の直後に、種類 type・中身 data の補助チャンクを入れた PNG。 */
function withChunk(png: Uint8Array, type: string, data: Uint8Array, crcOk = true): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  new DataView(chunk.buffer).setUint32(0, data.length);
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data, 8);
  new DataView(chunk.buffer).setUint32(8 + data.length, crcOk ? crc32(chunk.subarray(4, 8 + data.length)) : 0x12345678);
  const at = 8 + 12 + 13; // 署名 + IHDR（長さ 4・種類 4・中身 13・CRC 4）
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, at));
  out.set(chunk, at);
  out.set(png.subarray(at), at + chunk.length);
  return out;
}

function picture(): Pixels {
  const px = createPixels(16, 16);
  for (let y = 2; y < 9; y++) for (let x = 3; x < 12; x++) setPixel(px, x, y, { r: 200, g: 40, b: 40, a: 255 });
  for (let y = 9; y < 14; y++) for (let x = 6; x < 14; x++) setPixel(px, x, y, { r: 20, g: 120, b: 220, a: 90 });
  return px;
}

const same = (a: Pixels, b: Pixels) => a.width === b.width && a.height === b.height && a.data.every((v, i) => v === b.data[i]);

describe('旧版の decodePng・recoverFromSource は、補助チャンク saSh を無視する', () => {
  const pic = picture();
  for (const scale of [1, 2, 4]) {
    const plain = encodePng(upscaleNearest(pic, scale));
    const cases: [string, Uint8Array][] = [
      ['中身の入った saSh', withChunk(plain, 'saSh', new Uint8Array(5000).map((_, i) => i % 251))],
      ['空の saSh', withChunk(plain, 'saSh', new Uint8Array(0))],
      ['CRC の違う saSh', withChunk(plain, 'saSh', new Uint8Array(100).fill(9), false)],
      ['1MB の saSh', withChunk(plain, 'saSh', new Uint8Array(1024 * 1024).fill(3))],
      ['saSh が 2 つ', withChunk(withChunk(plain, 'saSh', new Uint8Array(10)), 'saSh', new Uint8Array(20))],
    ];
    for (const [name, bytes] of cases) {
      it(`${scale} 倍・${name}：チャンクなしと同じ画素を読み、同じ絵に戻る`, () => {
        const a = decodePng(bytes);
        const b = decodePng(plain);
        expect(a).not.toBeNull();
        expect(same(a!, b!)).toBe(true);
        expect(same(recoverFromSource(a!, 16)!, pic)).toBe(true);
      });
    }
  }
});
