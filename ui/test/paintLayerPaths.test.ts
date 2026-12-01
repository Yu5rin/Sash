import { describe, expect, it } from 'vitest';
import type { LibraryIconDetail } from '../src/bridge';
import type { CanvasSize } from '../src/icon/paint/doc';
import { buildEntry } from '../src/icon/paint/embeddedEdit';
import { carriedFromRead, readLayers } from '../src/icon/paint/layerChunk';
import { compositeLayers, samePixelBytes } from '../src/icon/paint/layers';
import { paintSourceBytes } from '../src/icon/paint/paintSource';
import { clonePixels, createPixels, type Pixels } from '../src/icon/paint/pixels';
import { decodePng, encodePng } from '../src/icon/paint/png';
import { recoverFromSource, sourceScale, upscaleNearest } from '../src/icon/paint/transform';
import { applyOp, base64ToBytes, bytesToBase64, recolorIcon, type RecolorEnv, type RecolorOp } from '../src/icon/recolor';
import type { IconOptions } from '../src/icon/render';
import { decodePng as oldDecodePng } from './fixtures/old-v041/png';
import { recoverFromSource as oldRecover } from './fixtures/old-v041/transform';
import { chunkTypes, flatOf, payloadOf, rewriteJson, sampleLayers, withPayload, withVersion } from './helpers/layerFixtures';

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
  /** 読んだ結果：layers＝読めて合成が flat と一致する、newer＝新しい版のチャンクがそのまま残る（raw と同じバイト列）、none＝チャンクなし。 */
  read: 'layers' | 'newer' | 'none';
  /** newer・layers のとき、チャンクのバイト列が、これと 1 バイトも違わない（そのまま写された）。 */
  raw?: Uint8Array;
  /** 出力の PNG（ブックの画像・ライブラリの png）。 */
  output?: Uint8Array;
  options?: Record<string, unknown>;
}

/** レイヤー付きの元画像を作る（書く経路の入力）。 */
function layered(canvas: CanvasSize, n: number, seed: number, outSize: number) {
  const l = sampleLayers(canvas, n, seed);
  const flat = flatOf(l, canvas);
  const made = paintSourceBytes(flat, canvas, outSize, l);
  expect(made.carried).not.toBeNull();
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
    out.push({ path: `installPainted（レイヤーあり。キャンバス ${canvas}）`, source: bytes, canvas, flat, read: 'layers' });
    out.push({ path: `installPainted（レイヤーなし＝いまのペイント画面。キャンバス ${canvas}）`, source: paintSourceBytes(flat, canvas, 32, null).bytes, canvas, flat, read: 'none' });
    const edited = clonePixels(flat);
    edited.data[3] = edited.data[3] === 255 ? 200 : 255; // レイヤーを触らずに絵だけ変えた（古いレイヤー）
    out.push({ path: `installPainted（合わない古いレイヤーを渡された。キャンバス ${canvas}）`, source: paintSourceBytes(edited, canvas, 32, l).bytes, canvas, flat: edited, read: 'none' });
  }
  // ② rebuildPaintSource（出力の大きさを変える）：読んだレイヤーで書き直す。16 は 32→64（倍率 2→4）、32 は 32→64（1→2）、64 は 64→32（1→1）
  for (const [canvas, from, to] of [[16, 32, 64], [16, 64, 32], [32, 32, 64], [32, 64, 32], [64, 64, 32]] as [CanvasSize, number, number][]) {
    const { flat, bytes } = layered(canvas, 3, canvas + from, from);
    const found = readLayers(bytes, canvas);
    if (found.kind !== 'layers') throw new Error('レイヤーが読めない');
    const px = recoverFromSource(decodePng(bytes)!, canvas)!;
    // ダイアログと同じ：読んだチャンクを持ち運び、絵が変わらないので、バイト列をそのまま書き写す
    const made = paintSourceBytes(px, canvas, to, carriedFromRead(found));
    expect([...payloadOf(made.bytes)]).toEqual([...payloadOf(bytes)]);
    expect(made.width).toBe(canvas * sourceScale(canvas, to));
    out.push({ path: `rebuildPaintSource（キャンバス ${canvas}・出力 ${from}→${to}）`, source: made.bytes, canvas, flat, read: 'layers' });
  }
  // ③ checkPaintSource：0.3.1 などで出力の大きさが合わない元画像を、絵から作り直す（レイヤーは保つ）
  {
    const { flat, bytes } = layered(16, 3, 7, 32); // 倍率 2
    const found = readLayers(bytes, 16);
    const made = paintSourceBytes(recoverFromSource(decodePng(bytes)!, 16)!, 16, 64, carriedFromRead(found));
    out.push({ path: 'checkPaintSource（倍率が合わない元画像の作り直し）', source: made.bytes, canvas: 16, flat, read: 'layers' });
  }
  // ④ ライブラリへの保存・上書き（元画像のバイト列をそのまま base64 で送り、そのまま保つ）。ライブラリから開き直す（detailToBlobs）も同じバイト列
  {
    const { flat, bytes } = layered(32, 5, 9, 32);
    out.push({ path: 'ライブラリの保存・上書き・開き直し（バイト列をそのまま運ぶ）', source: base64ToBytes(bytesToBase64(bytes)), canvas: 32, flat, read: 'layers' });
  }
  // ②' 拡張の規則（SPEC §30.2）：知らない鍵・知らない種類のレシピ・新しい版のチャンクは、絵が変わらない書き直しで、バイト列のまま残る
  for (const canvas of [16, 32] as CanvasSize[]) {
    const { flat, bytes } = layered(canvas, 3, canvas + 300, 32);
    const future = withPayload(bytes, rewriteJson(payloadOf(bytes), (m) => {
      m['future'] = { a: [1] };
      ((m['layers'] as Record<string, unknown>[])[1]!)['recipe'] = { kind: 'hologram', depth: 9 };
    }));
    const v2 = withPayload(bytes, withVersion(payloadOf(bytes), 2));
    for (const [label, src, kind] of [['知らない鍵・知らない種類のレシピ', future, 'layers'], ['版 2 のチャンク', v2, 'newer']] as const) {
      const carried = carriedFromRead(readLayers(src, canvas))!;
      const px = recoverFromSource(decodePng(src)!, canvas)!;
      out.push({ path: `rebuildPaintSource（${label}。キャンバス ${canvas}）`, source: paintSourceBytes(px, canvas, 64, carried).bytes, canvas, flat, read: kind, raw: payloadOf(src) });
      // installPainted：何も変えずに［完了］（絵が同じ）→ 残る。1 画素でも変えると落ちる
      out.push({ path: `installPainted（${label}・絵が変わらない。キャンバス ${canvas}）`, source: paintSourceBytes(clonePixels(flat), canvas, 32, carried).bytes, canvas, flat, read: kind, raw: payloadOf(src) });
      const edited = clonePixels(flat);
      edited.data[3] = edited.data[3] === 255 ? 254 : 255;
      out.push({ path: `installPainted（${label}・絵を変えた。キャンバス ${canvas}）`, source: paintSourceBytes(edited, canvas, 32, carried).bytes, canvas, flat: edited, read: 'none' });
    }
  }
  // ⑤ 埋め込みアイコンの再編集（buildEntry）：ブックの画像と元画像を作る。レイヤーは書かない（ペイント画面がレイヤーを渡さない）
  for (const canvas of [16, 32, 64] as CanvasSize[]) {
    const { flat } = layered(canvas, 2, canvas + 1, 32);
    const e = buildEntry('img_a', flat, canvas);
    const src = new Uint8Array(await new Promise<ArrayBuffer>((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result as ArrayBuffer); r.onerror = () => rej(r.error); r.readAsArrayBuffer(e.edit!.source); }));
    out.push({ path: `埋め込みアイコンの再編集（buildEntry。キャンバス ${canvas}）`, source: src, canvas, flat, read: 'none', output: base64ToBytes(e.dataUrl.split(',')[1]!), options: e.edit!.options as Record<string, unknown> });
  }
  // ⑥ 色の一括変更（recolor）：描いた絵の経路・今の出力から保存し直す経路。どちらも、チャンクを書かない（レイヤーは失われる）
  for (const canvas of [16, 32] as CanvasSize[]) {
    const { flat, bytes } = layered(canvas, 3, canvas + 50, 32);
    const env = fakeEnv();
    const opts = { ...BASE_OPTIONS, paint: { v: 1, canvas } };
    const first = await recolorIcon(detail('a', bytes, opts, env.render({ image: { png: bytes } as unknown as ImageBitmap, isSvg: false, width: bytes.length, height: 0 }, { ...BASE_OPTIONS } as unknown as IconOptions)), OP, env);
    if (!first.ok) throw new Error('焼き直せない');
    const recolored = applyForTest(flat, OP);
    out.push({ path: `色の一括変更（描いた絵の経路。キャンバス ${canvas}）`, source: base64ToBytes(first.source), canvas, flat: recolored, read: 'none', output: base64ToBytes(first.png), options: first.options });
    expect(first.layers).toBe(3);
    // 色の置き換えが効いている絵は、出力から保存し直す
    const rep = { ...opts, replace: true, replaceFrom: '#c82828', replaceTo: '#00ff00' };
    const png = env.render({ image: { png: bytes } as unknown as ImageBitmap, isSvg: false, width: 0, height: 0 }, { ...BASE_OPTIONS, replace: true, replaceFrom: '#c82828', replaceTo: '#00ff00' } as unknown as IconOptions);
    const second = await recolorIcon(detail('b', bytes, rep, png), OP, env);
    if (!second.ok) throw new Error('焼き直せない（flatten）');
    expect(second.route).toBe('flatten');
    expect(second.layers).toBe(3);
    out.push({ path: `色の一括変更（今の出力から保存し直す経路。キャンバス ${canvas}）`, source: base64ToBytes(second.source), canvas: second.options['paint'] ? (second.options['paint'] as { canvas: CanvasSize }).canvas : canvas, flat: decodePng(base64ToBytes(second.source))!, read: 'none', output: base64ToBytes(second.png), options: second.options });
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
        if (w.read === 'layers') {
          expect(r.kind).toBe('layers');
          if (r.kind !== 'layers') return;
          expect(samePixelBytes(compositeLayers(r.value.layers, w.canvas, w.canvas), w.flat)).toBe(true);
          if (w.raw) expect([...payloadOf(w.source)]).toEqual([...w.raw]);
        } else if (w.read === 'newer') {
          expect(r.kind).toBe('newer');
          expect([...payloadOf(w.source)]).toEqual([...w.raw!]);
        } else {
          expect(r).toEqual({ kind: 'none' });
          expect(chunkTypes(w.source)).not.toContain('saSH');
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
          expect(JSON.stringify(w.options)).not.toMatch(/saSH|layers|recipe/);
        }
      });
      it('古いチャンクをこの元画像に移しても、有効としては読まれない（不変条件 2）', () => {
        // 別の絵（flat とは違う絵）の PNG に、レイヤー付きの別の元画像のチャンクを移植して読む
        const donor = layered(w.canvas, 2, 999, 32).bytes;
        const other = clonePixels(w.flat);
        other.data[3] = other.data[3] === 255 ? 128 : 255;
        const pngWith = encodePng(upscaleNearest(other, 2), { saSH: payloadOf(donor) });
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
    const stale = encodePng(px, { saSH: payloadOf(bytes) });
    for (const src of [broken, stale]) {
      const o = await recolorIcon(detail('d', src, opts, png), OP, env);
      expect(o.ok).toBe(true);
      if (o.ok) expect(o.layers ?? 0).toBe(0);
    }
  });
  it('色の一括変更：絵が 1 バイトも変わらず、単色の色だけが変わるときは、チャンクをそのまま残す（警告も出ない）', async () => {
    // 黒と白だけの絵（色調をそろえても、黒と白には色が付かない）を 2 枚のレイヤーで作る
    const canvas = 16;
    const mk = (fillWhite: boolean) => {
      const px = createPixels(canvas, canvas);
      for (let i = 0; i < canvas * canvas; i++) if ((i % 7 === 0) === fillWhite) px.data.set(fillWhite ? [255, 255, 255, 255] : [0, 0, 0, 255], i * 4);
      return px;
    };
    const l = { active: 1, layers: [{ name: 'a', visible: true, opacity: 100, recipe: null, pixels: mk(false) }, { name: 'b', visible: true, opacity: 100, recipe: null, pixels: mk(true) }] };
    const flat = flatOf(l, canvas);
    const bytes = paintSourceBytes(flat, canvas, 32, l).bytes;
    expect(readLayers(bytes, canvas).kind).toBe('layers');
    const env = fakeEnv();
    const opts = { ...BASE_OPTIONS, mono: true, paint: { v: 1, canvas } };
    const png = env.render({ image: { png: bytes } as unknown as ImageBitmap, isSvg: false, width: 0, height: 0 }, { ...BASE_OPTIONS, mono: true } as unknown as IconOptions);
    const o = await recolorIcon(detail('m', bytes, opts, png), { kind: 'colorize', color: '#0000ff', lightness: 0 }, env);
    expect(o.ok).toBe(true);
    if (!o.ok) return;
    expect(o.unchanged).toBe(false); // 単色の色が変わる
    expect(o.options['monoColor']).not.toBe('#1e7145');
    expect(o.layers).toBe(0);
    const written = base64ToBytes(o.source);
    expect([...payloadOf(written)]).toEqual([...payloadOf(bytes)]);
    expect(readLayers(written, canvas).kind).toBe('layers');
  });
  it('色の一括変更：新しい版のチャンクは、絵が変わるとき落ちて、枚数が分からない旨（layersNewer）を警告に出す。検査に通る版 1 だけが枚数を数える', async () => {
    const { bytes } = layered(16, 3, 33, 32);
    const v2 = withPayload(bytes, withVersion(payloadOf(bytes), 2));
    const env = fakeEnv();
    const opts = { ...BASE_OPTIONS, paint: { v: 1, canvas: 16 } };
    const png = env.render({ image: { png: v2 } as unknown as ImageBitmap, isSvg: false, width: 0, height: 0 }, { ...BASE_OPTIONS } as unknown as IconOptions);
    const o = await recolorIcon(detail('n', v2, opts, png), OP, env);
    expect(o.ok).toBe(true);
    if (!o.ok) return;
    expect(o.layersNewer).toBe(true);
    expect(o.layers).toBe(0);
    expect(chunkTypes(base64ToBytes(o.source))).not.toContain('saSH');
  });
});
