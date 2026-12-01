import { describe, expect, it } from 'vitest';
import type { LibraryIconDetail } from '../src/bridge';
import type { CanvasSize } from '../src/icon/paint/doc';
import { buildEntry } from '../src/icon/paint/embeddedEdit';
import { readLayers } from '../src/icon/paint/layerChunk';
import { compositeLayers, samePixelBytes } from '../src/icon/paint/layers';
import { paintSourceBytes } from '../src/icon/paint/paintSource';
import { clonePixels, createPixels, type Pixels } from '../src/icon/paint/pixels';
import { decodePng, encodePng } from '../src/icon/paint/png';
import { recoverFromSource, sourceScale, upscaleNearest } from '../src/icon/paint/transform';
import { applyOp, base64ToBytes, bytesToBase64, recolorIcon, type RecolorEnv, type RecolorOp } from '../src/icon/recolor';
import type { IconOptions } from '../src/icon/render';
import { decodePng as oldDecodePng } from './fixtures/old-v041/png';
import { recoverFromSource as oldRecover } from './fixtures/old-v041/transform';
import { chunkTypes, flatOf, payloadOf, sampleLayers } from './helpers/layerFixtures';

// 書く経路 × 読む経路の表（SPEC §30.4）。
//   書く経路：元画像（source）を作る・書き直す・運ぶ処理を、すべて挙げる。レイヤーを「保つ／書き直す／落とす」のどれかを、経路ごとに決めてある。
//   読む経路：新版（readLayers）・旧版の実物（decodePng → recoverFromSource）。createImageBitmap と <img> は、ブラウザが要る（verify-paint.mjs の節 53）。
// どの組でも、不変条件 1（見える絵は元画像から戻した絵と同じ）・2（古いチャンクが有効に読まれない）・3（出力の PNG と options にチャンクの跡がない）を assert する。

interface Written {
  path: string;
  /** 元画像（PNG のバイト列）。 */
  source: Uint8Array;
  canvas: CanvasSize;
  /** 元画像が表すはずの絵（キャンバスの大きさ）。 */
  flat: Pixels;
  /** レイヤー（saSh）が残ってよいか：true なら、読めて、合成が flat と一致しなければならない。false なら、none でなければならない。 */
  layers: boolean;
  /** 出力の PNG（ブックの画像・ライブラリの png）。 */
  output?: Uint8Array;
  options?: Record<string, unknown>;
}

/** レイヤー付きの元画像を作る（書く経路の入力）。 */
function layered(canvas: CanvasSize, n: number, seed: number, outSize: number) {
  const l = sampleLayers(canvas, n, seed);
  const flat = flatOf(l, canvas);
  const made = paintSourceBytes(flat, canvas, outSize, l);
  expect(made.layers).not.toBeNull();
  return { l, flat, bytes: made.bytes };
}

function fakeEnv(): RecolorEnv {
  const outputs = new Map<string, Pixels>();
  return {
    async readSource(bytes) {
      return decodePng(bytes);
    },
    async readOutput(b64) {
      return outputs.get(b64) ?? decodePng(base64ToBytes(b64));
    },
    async toSource(png) {
      const px = decodePng(png)!;
      return { image: { png } as unknown as ImageBitmap, isSvg: false, width: px.width, height: px.height };
    },
    render(src, o: IconOptions) {
      const px = decodePng((src.image as unknown as { png: Uint8Array }).png)!;
      const k = px.width / o.size;
      const out = createPixels(o.size, o.size);
      for (let y = 0; y < o.size; y++) for (let x = 0; x < o.size; x++) out.data.set(px.data.subarray(((y * k) * px.width + x * k) * 4, ((y * k) * px.width + x * k) * 4 + 4), (y * o.size + x) * 4);
      const b64 = bytesToBase64(encodePng(out)); // 出力は canvas が作る PNG（チャンクなし）の代わり
      outputs.set(b64, out);
      return b64;
    },
  };
}

const BASE_OPTIONS = { size: 32, padding: 0, trim: false, crop: null, transparent: false, key: { r: 255, g: 255, b: 255 }, tolerance: 12, mono: false, monoColor: '#1e7145', replace: false, replaceFrom: '#000000', replaceTo: '#1e7145', brightness: 0, shape: 'none', radius: 20, badge: 'none', badgeColor: '#c42b1c', sharpen: 0 };

function detail(id: string, source: Uint8Array | null, options: Record<string, unknown>, outputB64: string): LibraryIconDetail {
  return { id, name: id, tags: [], png: outputB64, source: source ? bytesToBase64(source) : null, sourceName: `${id}.png`, sourceContentType: 'image/png', options, revision: 'r', hasPrevious: false };
}

const OP: RecolorOp = { kind: 'colorize', color: '#0000ff', lightness: 0 };

async function writes(): Promise<Written[]> {
  const out: Written[] = [];
  // ① installPainted / paintedSource：レイヤーがあるとき（次の段階から）・ないとき（いま）・合わないレイヤーを渡されたとき
  for (const canvas of [16, 32, 64] as CanvasSize[]) {
    const { l, flat, bytes } = layered(canvas, 4, canvas, 32);
    out.push({ path: `installPainted（レイヤーあり。キャンバス ${canvas}）`, source: bytes, canvas, flat, layers: true });
    out.push({ path: `installPainted（レイヤーなし＝いまのペイント画面。キャンバス ${canvas}）`, source: paintSourceBytes(flat, canvas, 32, null).bytes, canvas, flat, layers: false });
    const edited = clonePixels(flat);
    edited.data[3] = edited.data[3] === 255 ? 200 : 255; // レイヤーを触らずに絵だけ変えた（古いレイヤー）
    out.push({ path: `installPainted（合わない古いレイヤーを渡された。キャンバス ${canvas}）`, source: paintSourceBytes(edited, canvas, 32, l).bytes, canvas, flat: edited, layers: false });
  }
  // ② rebuildPaintSource（出力の大きさを変える）：読んだレイヤーで書き直す。16 は 32→64（倍率 2→4）、32 は 32→64（1→2）、64 は 64→32（1→1）
  for (const [canvas, from, to] of [[16, 32, 64], [16, 64, 32], [32, 32, 64], [32, 64, 32], [64, 64, 32]] as [CanvasSize, number, number][]) {
    const { flat, bytes } = layered(canvas, 3, canvas + from, from);
    const found = readLayers(bytes, canvas);
    if (found.kind !== 'layers') throw new Error('レイヤーが読めない');
    const px = recoverFromSource(decodePng(bytes)!, canvas)!;
    const made = paintSourceBytes(px, canvas, to, found.value);
    expect(made.width).toBe(canvas * sourceScale(canvas, to));
    out.push({ path: `rebuildPaintSource（キャンバス ${canvas}・出力 ${from}→${to}）`, source: made.bytes, canvas, flat, layers: true });
  }
  // ③ checkPaintSource：0.3.1 などで出力の大きさが合わない元画像を、絵から作り直す（レイヤーは保つ）
  {
    const { flat, bytes } = layered(16, 3, 7, 32); // 倍率 2
    const found = readLayers(bytes, 16);
    const made = paintSourceBytes(recoverFromSource(decodePng(bytes)!, 16)!, 16, 64, found.kind === 'layers' ? found.value : null);
    out.push({ path: 'checkPaintSource（倍率が合わない元画像の作り直し）', source: made.bytes, canvas: 16, flat, layers: true });
  }
  // ④ ライブラリへの保存・上書き（元画像のバイト列をそのまま base64 で送り、そのまま保つ）。ライブラリから開き直す（detailToBlobs）も同じバイト列
  {
    const { flat, bytes } = layered(32, 5, 9, 32);
    out.push({ path: 'ライブラリの保存・上書き・開き直し（バイト列をそのまま運ぶ）', source: base64ToBytes(bytesToBase64(bytes)), canvas: 32, flat, layers: true });
  }
  // ⑤ 埋め込みアイコンの再編集（buildEntry）：ブックの画像と元画像を作る。レイヤーは書かない（ペイント画面がレイヤーを渡さない）
  for (const canvas of [16, 32, 64] as CanvasSize[]) {
    const { flat } = layered(canvas, 2, canvas + 1, 32);
    const e = buildEntry('img_a', flat, canvas);
    const src = new Uint8Array(await new Promise<ArrayBuffer>((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result as ArrayBuffer); r.onerror = () => rej(r.error); r.readAsArrayBuffer(e.edit!.source); }));
    out.push({ path: `埋め込みアイコンの再編集（buildEntry。キャンバス ${canvas}）`, source: src, canvas, flat, layers: false, output: base64ToBytes(e.dataUrl.split(',')[1]!), options: e.edit!.options as Record<string, unknown> });
  }
  // ⑥ 色の一括変更（recolor）：描いた絵の経路・今の出力から保存し直す経路。どちらも、チャンクを書かない（レイヤーは失われる）
  for (const canvas of [16, 32] as CanvasSize[]) {
    const { flat, bytes } = layered(canvas, 3, canvas + 50, 32);
    const env = fakeEnv();
    const opts = { ...BASE_OPTIONS, paint: { v: 1, canvas } };
    const first = await recolorIcon(detail('a', bytes, opts, env.render({ image: { png: bytes } as unknown as ImageBitmap, isSvg: false, width: bytes.length, height: 0 }, { ...BASE_OPTIONS } as unknown as IconOptions)), OP, env);
    if (!first.ok) throw new Error('焼き直せない');
    const recolored = applyForTest(flat, OP);
    out.push({ path: `色の一括変更（描いた絵の経路。キャンバス ${canvas}）`, source: base64ToBytes(first.source), canvas, flat: recolored, layers: false, output: base64ToBytes(first.png), options: first.options });
    expect(first.layers).toBe(3);
    // 色の置き換えが効いている絵は、出力から保存し直す
    const rep = { ...opts, replace: true, replaceFrom: '#c82828', replaceTo: '#00ff00' };
    const png = env.render({ image: { png: bytes } as unknown as ImageBitmap, isSvg: false, width: 0, height: 0 }, { ...BASE_OPTIONS, replace: true, replaceFrom: '#c82828', replaceTo: '#00ff00' } as unknown as IconOptions);
    const second = await recolorIcon(detail('b', bytes, rep, png), OP, env);
    if (!second.ok) throw new Error('焼き直せない（flatten）');
    expect(second.route).toBe('flatten');
    expect(second.layers).toBe(3);
    out.push({ path: `色の一括変更（今の出力から保存し直す経路。キャンバス ${canvas}）`, source: base64ToBytes(second.source), canvas: second.options['paint'] ? (second.options['paint'] as { canvas: CanvasSize }).canvas : canvas, flat: decodePng(base64ToBytes(second.source))!, layers: false, output: base64ToBytes(second.png), options: second.options });
  }
  return out;
}

/** 色の一括変更を絵にかけた結果（recolor.applyOp と同じ関数で比べる）。 */
function applyForTest(flat: Pixels, op: RecolorOp): Pixels {
  const px = clonePixels(flat);
  // recolor.ts の applyOp を直接呼ぶ（試験の側で式を写さない）
  applyOp(px, op);
  return px;
}

const TABLE = await writes();

describe('書く経路 × 読む経路（不変条件 1〜3）', () => {
  for (const w of TABLE) {
    describe(w.path, () => {
      it('新版（readLayers）：レイヤーが残る経路は読めて合成が絵と 1 バイトも違わない。落とす経路は、チャンクなし（none）', () => {
        const r = readLayers(w.source, w.canvas);
        if (w.layers) {
          expect(r.kind).toBe('layers');
          if (r.kind !== 'layers') return;
          expect(samePixelBytes(compositeLayers(r.value.layers, w.canvas, w.canvas), w.flat)).toBe(true);
        } else {
          expect(r).toEqual({ kind: 'none' });
          expect(chunkTypes(w.source)).not.toContain('saSh');
        }
      });
      it('旧版の実物（decodePng → recoverFromSource）：どの経路でも、見える絵が同じ（不変条件 1）', () => {
        const px = oldDecodePng(w.source);
        expect(px).not.toBeNull();
        const back = oldRecover(px!, w.canvas);
        expect(back).not.toBeNull();
        expect(samePixelBytes(back!, w.flat)).toBe(true);
        // この版の読み方とも同じ
        expect(samePixelBytes(recoverFromSource(decodePng(w.source)!, w.canvas)!, w.flat)).toBe(true);
      });
      it('出力の PNG と options にチャンクの跡がない（不変条件 3）', () => {
        if (w.output) expect(chunkTypes(w.output)).toEqual(['IHDR', 'IDAT', 'IEND']);
        if (w.options) {
          expect(w.options['paint']).toEqual({ v: 1, canvas: w.canvas });
          expect(Object.keys(w.options['paint'] as object).sort()).toEqual(['canvas', 'v']);
          expect(JSON.stringify(w.options)).not.toMatch(/saSh|layers|recipe/);
        }
      });
      it('古いチャンクをこの元画像に移しても、有効としては読まれない（不変条件 2）', () => {
        // 別の絵（flat とは違う絵）の PNG に、レイヤー付きの別の元画像のチャンクを移植して読む
        const donor = layered(w.canvas, 2, 999, 32).bytes;
        const other = clonePixels(w.flat);
        other.data[3] = other.data[3] === 255 ? 128 : 255;
        const pngWith = encodePng(upscaleNearest(other, 2), { saSh: payloadOf(donor) });
        expect(readLayers(pngWith, w.canvas)).toEqual({ kind: 'rejected', reason: 'mismatch' });
      });
    });
  }
});

describe('書く経路の表（網羅）', () => {
  it('取り上げた書く経路が、grep で洗い出した全部と対応している', () => {
    const names = new Set(TABLE.map((w) => w.path.replace(/（.*$/, '')));
    expect([...names].sort()).toEqual(['checkPaintSource', 'installPainted', 'rebuildPaintSource', 'ライブラリの保存・上書き・開き直し', '埋め込みアイコンの再編集', '色の一括変更'].sort());
  });
  it('色の一括変更：変わらない（unchanged）ものは書かないので、レイヤー付きの元画像がそのまま残る', async () => {
    const { bytes } = layered(16, 3, 21, 32);
    const env = fakeEnv();
    const opts = { ...BASE_OPTIONS, paint: { v: 1, canvas: 16 } };
    const png = env.render({ image: { png: bytes } as unknown as ImageBitmap, isSvg: false, width: 0, height: 0 }, { ...BASE_OPTIONS } as unknown as IconOptions);
    const o = await recolorIcon(detail('c', bytes, opts, png), { kind: 'replace', from: '#123456', to: '#654321', tolerance: 0 }, env);
    expect(o.ok && o.unchanged).toBe(true);
    expect(readLayers(bytes, 16).kind).toBe('layers');
  });
  it('色の一括変更：壊れたチャンク・絵と合わない古いチャンクは、数えない（読み込みも 1 枚の絵として開くので、失われるものがない）', async () => {
    const { bytes } = layered(16, 3, 22, 32);
    const env = fakeEnv();
    const opts = { ...BASE_OPTIONS, paint: { v: 1, canvas: 16 } };
    const png = env.render({ image: { png: bytes } as unknown as ImageBitmap, isSvg: false, width: 0, height: 0 }, { ...BASE_OPTIONS } as unknown as IconOptions);
    const broken = new Uint8Array(bytes);
    broken[60] = broken[60]! ^ 0xff;
    const px = createPixels(32, 32);
    px.data.fill(255);
    const stale = encodePng(px, { saSh: payloadOf(bytes) });
    for (const src of [broken, stale]) {
      const o = await recolorIcon(detail('d', src, opts, png), OP, env);
      expect(o.ok).toBe(true);
      if (o.ok) expect(o.layers ?? 0).toBe(0);
    }
  });
});
