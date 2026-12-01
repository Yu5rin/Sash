// 保存の不変条件（SPEC §31.17）：ペイント画面の操作のあとに、［完了］の結果から元画像を書いて読み直すと、
// 見える絵は recoverFromSource と 1 バイトも違わず、レイヤーの構成が仕様どおり戻る。チャンクは出力の PNG・埋め込みの画像に入らない。
import { describe, expect, it } from 'vitest';
import { blobBytes, buildEntryWithLayers, fitToCanvas, layersOfEntry } from '../src/icon/paint/embeddedEdit';
import { outlineLayer } from '../src/icon/paint/effects';
import { readLayers, type ChunkLayers } from '../src/icon/paint/layerChunk';
import { compositeLayers, samePixelBytes } from '../src/icon/paint/layers';
import { layerDoneNotice, layerSourceFor, paintSourceBytes } from '../src/icon/paint/paintSource';
import { getPixel, type Pixels } from '../src/icon/paint/pixels';
import { decodePng, encodePng, readSaShChunk } from '../src/icon/paint/png';
import { PaintSession, type PointerInfo } from '../src/icon/paint/session';
import { recoverFromSource } from '../src/icon/paint/transform';
import { COLORS } from './helpers/paintTable';

const P = (x: number, y: number): PointerInfo => ({ x, y, button: 0, shift: false, alt: false, ctrl: false });
const dot = (s: PaintSession, x: number, y: number, c: keyof typeof COLORS) => {
  s.setColor('primary', COLORS[c]!);
  s.setTool('pencil');
  s.pointerDown(P(x, y));
  s.pointerUp(P(x, y));
};
const three = (): PaintSession => {
  const s = new PaintSession(16);
  dot(s, 2, 2, 'r');
  s.addLayer();
  dot(s, 5, 2, 'g');
  s.addLayer();
  dot(s, 8, 2, 'b');
  return s;
};

/** ［完了］の結果から元画像を書き、読み直す。 */
function roundTrip(s: PaintSession, canvas: 16 | 32 | 64 = 16) {
  const r = s.doneResult();
  const made = paintSourceBytes(r.pixels, canvas, 32, r.layers);
  const back = readLayers(made.bytes, canvas);
  const flat = recoverFromSource(decodePng(made.bytes)!, canvas)!;
  return { r, made, back, flat };
}

describe('操作 × 保存して開き直す（元画像のバイト列で）', () => {
  const ops: [string, (s: PaintSession) => void, number][] = [
    ['何もしない（3 枚）', () => undefined, 3],
    ['描き足す', (s) => dot(s, 11, 2, 'r'), 3],
    ['複製', (s) => s.duplicateLayer(), 4],
    ['削除', (s) => s.deleteLayer(), 2],
    ['並べ替え', (s) => s.moveLayer(-1), 3],
    ['下と結合', (s) => s.mergeDownLayer(), 2],
    ['すべて結合（チャンクなし）', (s) => s.mergeAllLayers(), 0],
    ['非表示', (s) => s.toggleLayerVisible(1), 3],
    ['不透明度 50', (s) => s.setLayerOpacity(2, 50, true), 3],
    ['名前', (s) => s.renameLayer(0, '下絵'), 3],
    ['キャンバスを 32 に', (s) => s.resizeCanvas(32, 'nearest'), 3],
    ['左右反転（全レイヤー）', (s) => s.transform('flipH'), 3],
    ['余白をカット', (s) => s.trimMargins(), 3],
    ['縁取りを別のレイヤーに', (s) => s.applyEffectToNewLayer('縁取り', outlineLayer(1, 'corner', COLORS['w']!), '縁取り'), 4],
    ['スタンプを新しいレイヤーに', (s) => { s.placeToNewLayer = true; s.placeStamp({ data: new Uint8ClampedArray(2 * 2 * 4).fill(255), width: 2, height: 2 }, 's', { x: 12, y: 12 }); s.commitPlaced(); }, 4],
    ['非表示のレイヤーだけを描き直す', (s) => { s.toggleLayerVisible(1); s.selectLayer(1); dot(s, 12, 12, 'g'); }, 3],
  ];
  for (const [name, op, count] of ops) {
    it(`${name}：見える絵が一致し、レイヤーは ${count || '戻らない（1 枚）'}`, () => {
      const s = three();
      op(s);
      const canvas = s.doc.size as 16 | 32;
      const shown = s.displayPixels();
      const { r, made, back, flat } = roundTrip(s, canvas);
      // 画面の絵 = 返した絵 = 書いた元画像の絵（1 バイトも違わない）
      expect(samePixelBytes(r.pixels, shown)).toBe(true);
      expect(samePixelBytes(flat, r.pixels)).toBe(true);
      if (count === 0) {
        expect(readSaShChunk(made.bytes).kind).toBe('none');
        expect(r.layers).toBeNull();
      } else {
        expect(back.kind).toBe('layers');
        if (back.kind !== 'layers') return;
        expect(back.value.layers.length).toBe(count);
        expect(samePixelBytes(compositeLayers(back.value.layers, canvas, canvas), flat)).toBe(true);
        // 開き直したセッションの見た目も同じ
        const again = new PaintSession(canvas, undefined, { layers: back.value });
        expect(samePixelBytes(again.displayPixels(), shown)).toBe(true);
        expect(again.layerRows.map((l) => [l.name, l.visible, l.opacity])).toEqual(s.layerRows.map((l) => [l.name, l.visible, l.opacity]));
        expect(again.changed).toBe(false);
      }
      // 出力の PNG（チャンクなし）には入らない
      expect(readSaShChunk(encodePng(r.pixels)).kind).toBe('none');
    });
  }
  it('非表示のレイヤーだけを描き直すと、見える絵は同じでも untouched は false で、チャンクの中身が変わる', () => {
    const s = three();
    s.toggleLayerVisible(1);
    const first = roundTrip(s);
    const opened = new PaintSession(16, undefined, { layers: (first.back as unknown as { value: ChunkLayers }).value });
    expect(opened.doneResult().untouched).toBe(true);
    opened.selectLayer(1);
    dot(opened, 12, 12, 'g');
    const r = opened.doneResult();
    expect(r.untouched).toBe(false);
    expect(samePixelBytes(r.pixels, first.r.pixels)).toBe(true); // 見える絵は同じ
    expect(r.layers!.layers[1]!.pixels.data[(12 * 16 + 12) * 4 + 3]).toBe(255); // 非表示のレイヤーの描き足しが、チャンクに入る
  });
  it('レイヤーの合成が絵と合わないチャンクは、書かない（書く側の照合）', () => {
    const s = three();
    const r = s.doneResult();
    const wrong: Pixels = { ...r.pixels, data: new Uint8ClampedArray(r.pixels.data) };
    wrong.data[3] = wrong.data[3] === 255 ? 0 : 255;
    const made = paintSourceBytes(wrong, 16, 32, r.layers);
    expect(made.carried).toBeNull();
    expect(readSaShChunk(made.bytes).kind).toBe('none');
  });
});

describe('埋め込み画像の再編集（edit.source からレイヤーを戻す）', () => {
  const entryOf = (s: PaintSession) => {
    const r = s.doneResult();
    const built = buildEntryWithLayers('img', r.pixels, 16, r.layers);
    return { r, built };
  };
  it('チャンクは元画像（edit.source）にだけ書き、ブックの画像（dataUrl）には入れない', async () => {
    const { r, built } = entryOf(three());
    expect(built.layersWritten).toBe(true);
    const src = await blobBytes(built.entry.edit!.source);
    expect(readSaShChunk(src).kind).toBe('ok');
    const b64 = built.entry.dataUrl.slice(built.entry.dataUrl.indexOf(',') + 1);
    expect(readSaShChunk(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))).kind).toBe('none');
    expect(JSON.stringify(built.entry.edit!.options)).not.toMatch(/saSH|layers/);
    expect((built.entry.edit!.options as { paint: unknown }).paint).toEqual({ v: 1, canvas: 16 });
    // 1 枚のときは書かない
    expect(buildEntryWithLayers('i', r.pixels, 16, null).layersWritten).toBe(false);
  });
  it('開く絵が元画像の絵と 1 バイトも違わないときだけ、レイヤーが戻る', async () => {
    const { r, built } = entryOf(three());
    const fit = fitToCanvas(r.pixels);
    const got = await layersOfEntry(built.entry, fit);
    expect(got?.layers.length).toBe(3);
    // 仕上げ（余白など）が付いて絵が違う出力から開くときは、使わない
    const other = { ...fit, pixels: { ...fit.pixels, data: new Uint8ClampedArray(fit.pixels.data) } };
    other.pixels.data[0] = other.pixels.data[0]! ^ 1;
    expect(await layersOfEntry(built.entry, other)).toBeUndefined();
    // 拡大縮小・余白を足した絵、元画像のないもの
    expect(await layersOfEntry(built.entry, { ...fit, resized: true })).toBeUndefined();
    expect(await layersOfEntry({ ...built.entry, edit: undefined }, fit)).toBeUndefined();
    // canvas が違えば使わない
    expect(await layersOfEntry(built.entry, { ...fit, canvas: 32 })).toBeUndefined();
  });
  it('元画像のチャンクが壊れていれば、使わない（例外にしない）', async () => {
    const { r, built } = entryOf(three());
    const bytes = await blobBytes(built.entry.edit!.source);
    bytes[8 + 25 + 8 + 30] ^= 0xff;
    const broken = { ...built.entry, edit: { ...built.entry.edit!, source: new Blob([bytes]) } };
    expect(await layersOfEntry(broken, fitToCanvas(r.pixels))).toBeUndefined();
  });
  it('開いて何も変えなければ untouched（チャンクをそのまま書き写せる）。ここでの 1 画素の見え方も同じ', async () => {
    const { r, built } = entryOf(three());
    const layers = await layersOfEntry(built.entry, fitToCanvas(r.pixels));
    const s = new PaintSession(16, undefined, { layers: layers! });
    const d = s.doneResult();
    expect(d.untouched).toBe(true);
    expect(getPixel(d.pixels, 2, 2)).toEqual(COLORS['r']);
    expect(samePixelBytes(d.pixels, r.pixels)).toBe(true);
  });
});

describe('［完了］で古いチャンクを書き写すか・知らせを出すか（iconDialog の分岐を切り出した純粋な関数）', () => {
  const carriedOf = (s: PaintSession) => {
    const r = s.doneResult();
    const made = paintSourceBytes(r.pixels, 16, 32, r.layers);
    return { carried: made.carried!, r };
  };
  it('untouched なら持ち運んでいるチャンク。変わっていれば、持ち運んでいるチャンクは使わず画面のレイヤー（1 枚なら何も書かない）', () => {
    const s = three();
    s.toggleLayerVisible(1);
    const { carried, r } = carriedOf(s);
    expect(layerSourceFor(carried, true, r.layers)).toBe(carried);
    // 非表示のレイヤーだけを描き直す：見える絵は同じ。古いチャンクは写さない
    const opened = new PaintSession(16, undefined, { layers: carried.layers! });
    opened.selectLayer(1);
    dot(opened, 12, 12, 'g');
    const d = opened.doneResult();
    expect(d.untouched).toBe(false);
    const src = layerSourceFor(carried, d.untouched, d.layers);
    expect(src).toBe(d.layers);
    expect(src).not.toBe(carried);
    const made = paintSourceBytes(d.pixels, 16, 32, src ?? null);
    const back = readLayers(made.bytes, 16);
    expect(back.kind === 'layers' && back.value.layers[1]!.pixels.data[(12 * 16 + 12) * 4 + 3]).toBe(255);
    // 1 枚に結合した：古いチャンクを写さない
    const m = new PaintSession(16, undefined, { layers: carried.layers! });
    m.toggleLayerVisible(1); // 非表示があると結合は断られる
    m.mergeAllLayers();
    const e = m.doneResult();
    expect(layerSourceFor(carried, e.untouched, e.layers)).toBeUndefined();
  });
  it('知らせ：新しい版の情報を、絵を変えて［完了］すると、書けても書けなくても出る。結合・変えないときは出ない', () => {
    const s = three();
    const { carried, r } = carriedOf(s);
    const newer = { ...carried, layers: null, version: 2 };
    expect(layerDoneNotice(newer, false, r.layers, true)).toBe('replaced');
    expect(layerDoneNotice(newer, false, null, false)).toBe('dropped');
    expect(layerDoneNotice(newer, true, null, true)).toBeNull();
    expect(layerDoneNotice(carried, false, null, false)).toBeNull(); // 利用者が 1 枚に結合した
    expect(layerDoneNotice(undefined, false, r.layers, false)).toBe('notWritten');
    expect(layerDoneNotice(undefined, false, r.layers, true)).toBeNull();
  });
});
