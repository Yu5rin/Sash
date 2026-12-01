import { describe, expect, it } from 'vitest';
import type { CanvasSize } from '../src/icon/paint/doc';
import { decodePng as newDecodePng, encodePng as newEncodePng } from '../src/icon/paint/png';
import { recoverFromSource as newRecover } from '../src/icon/paint/transform';
import { samePixelBytes } from '../src/icon/paint/layers';
import { decodePng as oldDecodePng, encodePng as oldEncodePng } from './fixtures/old-v041/png';
import { recoverFromSource as oldRecover } from './fixtures/old-v041/transform';
import { chunkAt, crc32, flatOf, payloadOf, plainSource, rng, sampleLayers, sourceWithLayers, withPayload } from './helpers/layerFixtures';

// 旧版（0.4.0・0.4.1。ファイルは 0.5.3 と同じ）の実物の読み方：decodePng で画素を読み、recoverFromSource で絵に戻す。
// チャンク入りの元画像を読んでも、チャンクを無視して、チャンクのない同じ絵と 1 バイトも違わない画素を返すことを確かめる。
// createImageBitmap と <img> の読み方は、ブラウザが要る（verify-paint.mjs の節 53）。

/** チャンクを持つ元画像と、同じ絵のチャンクなしの元画像。壊れたチャンクも混ぜる。 */
function cases(): { name: string; bytes: Uint8Array; plain: Uint8Array; canvas: CanvasSize }[] {
  const out: { name: string; bytes: Uint8Array; plain: Uint8Array; canvas: CanvasSize }[] = [];
  for (const canvas of [16, 32, 64] as CanvasSize[]) {
    for (const scale of [1, 2, 4]) {
      for (const n of [1, 3, 8]) {
        const l = sampleLayers(canvas, n, canvas * 10 + scale + n);
        const { bytes, flat } = sourceWithLayers(l, canvas, scale);
        out.push({ name: `${canvas}px×${scale}・${n} 枚`, bytes, plain: plainSource(flat, scale), canvas });
      }
    }
  }
  // 壊れた・不正なチャンクが付いていても、旧版は無視する
  const l = sampleLayers(16, 3, 4);
  const { bytes, flat } = sourceWithLayers(l, 16, 2);
  const plain = plainSource(flat, 2);
  const crcBad = new Uint8Array(bytes);
  const at = chunkAt(crcBad, 'saSh');
  crcBad[at + 20] = crcBad[at + 20]! ^ 0xff;
  out.push({ name: 'CRC が違うチャンク', bytes: crcBad, plain, canvas: 16 });
  out.push({ name: '中身が壊れたチャンク', bytes: withPayload(bytes, new Uint8Array(payloadOf(bytes).subarray(0, 40))), plain, canvas: 16 });
  out.push({ name: '1MB 近いチャンク', bytes: withPayload(bytes, new Uint8Array(1024 * 1024).fill(7)), plain, canvas: 16 });
  const b = withPayload(bytes, new Uint8Array(0));
  out.push({ name: '空のチャンク', bytes: b, plain, canvas: 16 });
  expect(crc32(new Uint8Array(0))).toBe(0);
  return out;
}

const ALL = cases();

describe('旧版（v0.4.1 の実物）の decodePng・recoverFromSource は、saSh を無視して、同じ画素を返す', () => {
  it('チャンクなしの PNG は、旧版の encodePng が書いたものと、いまの encodePng が書いたものが 1 バイトも違わない', () => {
    const px = sampleLayers(16, 1, 3).layers[0]!.pixels;
    expect([...newEncodePng(px)]).toEqual([...oldEncodePng(px)]);
  });
  it('旧版とこの版の decodePng は、同じ入力に同じ結果（decodePng は変えていない）', () => {
    for (const c of ALL) {
      const o = oldDecodePng(c.bytes);
      const n = newDecodePng(c.bytes);
      expect(n === null).toBe(o === null);
      if (o && n) expect(n.width === o.width && n.height === o.height && samePixelBytes(n, o)).toBe(true);
    }
  });
  for (const c of ALL) {
    it(`${c.name}：旧版の decodePng が、チャンクなしの絵と同じ画素・大きさを返し、recoverFromSource で同じ絵に戻る`, () => {
      const withChunk = oldDecodePng(c.bytes);
      const without = oldDecodePng(c.plain);
      expect(withChunk).not.toBeNull();
      expect(without).not.toBeNull();
      expect(withChunk!.width).toBe(without!.width);
      expect(withChunk!.height).toBe(without!.height);
      expect(samePixelBytes(withChunk!, without!)).toBe(true);
      const a = oldRecover(withChunk!, c.canvas);
      const b = oldRecover(without!, c.canvas);
      expect(a).not.toBeNull();
      expect(samePixelBytes(a!, b!)).toBe(true);
      // この版の recoverFromSource とも同じ
      expect(samePixelBytes(newRecover(withChunk!, c.canvas)!, a!)).toBe(true);
    });
  }
  it('レイヤーを合成した絵（flatOf）が、旧版で見える絵（元画像から戻した絵）と一致する', () => {
    const rnd = rng(1);
    for (let i = 0; i < 12; i++) {
      const l = sampleLayers(32, 1 + Math.floor(rnd() * 8), i + 100);
      const { bytes, flat } = sourceWithLayers(l, 32, 2);
      expect(samePixelBytes(oldRecover(oldDecodePng(bytes)!, 32)!, flat)).toBe(true);
      expect(samePixelBytes(flat, flatOf(l, 32))).toBe(true);
    }
  });
});
