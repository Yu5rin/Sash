import { describe, expect, it } from 'vitest';
import { createDoc, restoreDoc, sameSnapshot, snapshotBytes, snapshotDoc, type PaintDoc } from '../src/icon/paint/doc';
import { History } from '../src/icon/paint/history';
import { compositeLayers, effectiveAlpha, MAX_LAYERS, samePixelBytes, type Layer } from '../src/icon/paint/layers';
import { blendColor, clonePixels, createPixels, getPixel, setPixel, type Pixels } from '../src/icon/paint/pixels';
import { randomPixels, rng } from './helpers/layerFixtures';

const l = (pixels: Pixels, over: Partial<{ visible: boolean; opacity: number }> = {}) => ({ pixels, visible: true, opacity: 100, ...over });

describe('レイヤーの合成（整数の純粋関数）', () => {
  it('1 枚（不透明度 100・表示）は、その絵と 1 バイトも違わない。完全に透明で色の成分が 0 でない画素も、そのまま', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const px = randomPixels(16, rng(seed));
      expect(px.data.some((v, i) => i % 4 === 0 && px.data[i + 3] === 0 && v !== 0)).toBe(true);
      const out = compositeLayers([l(px)], 16, 16);
      expect(samePixelBytes(out, px)).toBe(true);
      expect(out.data).not.toBe(px.data); // 複製である（元の絵を書き換えない）
    }
  });
  it('不透明な 1 枚・半透明の 1 枚の下に何もない場合も同じ（2 枚目以降の重なりで、色の成分は変わらない）', () => {
    const base = createPixels(16, 16);
    const top = randomPixels(16, rng(9), { opaque: true });
    expect(samePixelBytes(compositeLayers([l(base), l(top)], 16, 16), top)).toBe(true);
  });
  it('重ね方は 0.4.0 の blendColor と同じ値になる（不透明度 100。ランダムな 2 枚を 40 組・各 4096 画素）', () => {
    let diffs = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const rnd = rng(seed * 7919);
      const a = randomPixels(64, rnd, { sparse: 0.1 });
      const b = randomPixels(64, rnd, { sparse: 0.3 });
      // a の完全に透明な画素の色の成分は 0 にそろえる（blendColor 側が、透明の下に重ねると色を 0 にそろえるため）
      for (let i = 0; i < a.data.length; i += 4) if (a.data[i + 3] === 0) a.data.fill(0, i, i + 3);
      const got = compositeLayers([l(a), l(b)], 64, 64);
      for (let i = 0; i < 64 * 64; i++) {
        const want = blendColor(
          { r: a.data[i * 4]!, g: a.data[i * 4 + 1]!, b: a.data[i * 4 + 2]!, a: a.data[i * 4 + 3]! },
          { r: b.data[i * 4]!, g: b.data[i * 4 + 1]!, b: b.data[i * 4 + 2]!, a: b.data[i * 4 + 3]! },
        );
        const x = getPixel(got, i % 64, Math.floor(i / 64));
        if (b.data[i * 4 + 3] === 0 && a.data[i * 4 + 3] === 0) continue;
        if (x.r !== want.r || x.g !== want.g || x.b !== want.b || x.a !== want.a) diffs++;
      }
    }
    expect(diffs).toBe(0);
  });
  it('実効のアルファ：画素のアルファ × 不透明度 ÷ 100（四捨五入。半分は切り上げ）', () => {
    expect(effectiveAlpha(255, 100)).toBe(255);
    expect(effectiveAlpha(255, 50)).toBe(128); // 127.5
    expect(effectiveAlpha(1, 50)).toBe(1); // 0.5
    expect(effectiveAlpha(1, 49)).toBe(0); // 0.49
    expect(effectiveAlpha(200, 0)).toBe(0);
    expect(effectiveAlpha(0, 80)).toBe(0);
    for (let a = 0; a <= 255; a++) for (let o = 0; o <= 100; o++) expect(effectiveAlpha(a, o)).toBe(Math.floor((a * o) / 100 + 0.5 + 1e-9));
  });
  it('不透明度：下が空のときは、色はそのまま・アルファだけが減る（透明の画素の色は 0 にそろう）', () => {
    const px = createPixels(2, 1);
    setPixel(px, 0, 0, { r: 10, g: 20, b: 30, a: 255 });
    px.data.set([9, 9, 9, 0], 4);
    const out = compositeLayers([l(px, { opacity: 50 })], 2, 1);
    expect([...out.data]).toEqual([10, 20, 30, 128, 0, 0, 0, 0]);
  });
  it('不透明度：不透明な黒の上に、白を不透明度 50 で重ねる＝灰色（手計算）', () => {
    const black = createPixels(1, 1);
    black.data.set([0, 0, 0, 255]);
    const white = createPixels(1, 1);
    white.data.set([255, 255, 255, 255]);
    expect([...compositeLayers([l(black), l(white, { opacity: 50 })], 1, 1).data]).toEqual([128, 128, 128, 255]);
    // 0 は何も足さない
    expect([...compositeLayers([l(black), l(white, { opacity: 0 })], 1, 1).data]).toEqual([0, 0, 0, 255]);
  });
  it('半透明どうし：アルファは 1 − (1−a1)(1−a2)、色はアルファで重み付け（手計算）', () => {
    const a = createPixels(1, 1);
    a.data.set([255, 0, 0, 128]);
    const b = createPixels(1, 1);
    b.data.set([0, 0, 255, 128]);
    // D = 255·128 + 128·127 = 48896 → アルファ round(48896/255) = 192、赤 round(255·128·127/48896) = 85、青 round(255·128·255/48896) = 170
    expect([...compositeLayers([l(a), l(b)], 1, 1).data]).toEqual([85, 0, 170, 192]);
  });
  it('非表示のレイヤーは、合成に入らない。全部非表示・0 枚は、完全に透明', () => {
    const px = randomPixels(8, rng(3), { opaque: true });
    expect(compositeLayers([l(px, { visible: false })], 8, 8).data.every((v) => v === 0)).toBe(true);
    expect(compositeLayers([], 8, 8).data.every((v) => v === 0)).toBe(true);
    const other = randomPixels(8, rng(4), { opaque: true });
    expect(samePixelBytes(compositeLayers([l(px, { visible: false }), l(other)], 8, 8), other)).toBe(true);
  });
  it('「いちばん下の表示レイヤー」だけが、不透明度 100 のとき、画素を写して始まる（下が非表示でも）', () => {
    const px = randomPixels(8, rng(5), { sparse: 0.5 });
    const hidden = randomPixels(8, rng(6));
    expect(samePixelBytes(compositeLayers([l(hidden, { visible: false }), l(px)], 8, 8), px)).toBe(true);
    // 不透明度 0 のレイヤーは、何も足さず、「いちばん下」にも数えない：その上のレイヤーが写して始まる（透明の画素の色の成分も、そのまま）
    expect(samePixelBytes(compositeLayers([l(hidden, { opacity: 0 }), l(px)], 8, 8), px)).toBe(true);
    // 下が不透明度 100 でない（50）ときは、その上は写し始めではない：透明の画素の色の成分は 0 にそろう
    const out = compositeLayers([l(hidden, { opacity: 50 }), l(px)], 8, 8);
    expect(samePixelBytes(out, px)).toBe(false);
  });
  it('合成は元のレイヤーを書き換えない・順序で結果が変わる・大きさの合わないレイヤーは足さない', () => {
    const a = randomPixels(8, rng(7));
    const b = randomPixels(8, rng(8));
    const a0 = clonePixels(a);
    const ab = compositeLayers([l(a), l(b)], 8, 8);
    const ba = compositeLayers([l(b), l(a)], 8, 8);
    expect(samePixelBytes(a, a0)).toBe(true);
    expect(samePixelBytes(ab, ba)).toBe(false);
    expect(samePixelBytes(compositeLayers([l(createPixels(4, 4)), l(a)], 8, 8), a)).toBe(true);
  });
  it('レイヤーの枚数の上限は 8', () => {
    expect(MAX_LAYERS).toBe(8);
  });
});

function layerOf(id: number, px: Pixels, over: Partial<Layer> = {}): Layer {
  return { id, name: `L${id}`, pixels: px, visible: true, opacity: 100, recipe: null, ...over };
}

describe('履歴（DocSnapshot）がレイヤーも数え・複製し・比べ・戻す', () => {
  it('レイヤーがないときは、これまでと同じ形・同じバイト数（layers・active の鍵が現れない）', () => {
    const doc = createDoc(16, randomPixels(16, rng(1)));
    const snap = snapshotDoc(doc);
    expect('layers' in snap).toBe(false);
    expect('active' in snap).toBe(false);
    expect(snapshotBytes(snap)).toBe(16 * 16 * 4);
    const back = createDoc(16);
    back.layers = [layerOf(1, createPixels(16, 16))];
    restoreDoc(back, snap);
    expect(back.layers).toBeUndefined(); // レイヤーのない手に戻すと、レイヤーも外れる
    expect('active' in back).toBe(false);
  });
  it('レイヤーがあるときは、全レイヤーの画素を数える（8 枚・64px で、1 枚の 8 倍。pixels は作業中のレイヤーと同じ物なので、重ねて数えない。第 2 段階で 9 倍から改めた）', () => {
    const doc: PaintDoc = createDoc(64);
    doc.layers = Array.from({ length: 8 }, (_, i) => layerOf(i + 1, createPixels(64, 64)));
    doc.active = 7;
    expect(snapshotBytes(snapshotDoc(doc))).toBe(64 * 64 * 4 * 8);
  });
  it('複製は独立している（元を書き換えても、複製は変わらない）。戻すと中身も並びも戻る', () => {
    const doc = createDoc(16);
    doc.layers = [layerOf(1, randomPixels(16, rng(1)), { recipe: { kind: 'text', text: 'あ', font: '', px: 12, bold: false, color: '#000000', outline: { width: 0, color: '#ffffff' }, smooth: 0, gap: 0, x: 0, y: 0 } }), layerOf(2, randomPixels(16, rng(2)))];
    doc.active = 1;
    const snap = snapshotDoc(doc);
    doc.layers[0]!.pixels.data[0] = doc.layers[0]!.pixels.data[0]! ^ 255;
    doc.layers[0]!.name = '変えた';
    expect(snap.layers![0]!.name).toBe('L1');
    expect(sameSnapshot(snap, snapshotDoc(doc))).toBe(false);
    restoreDoc(doc, snap);
    expect(doc.layers![0]!.name).toBe('L1');
    expect(doc.active).toBe(1);
    expect(sameSnapshot(snap, snapshotDoc(doc))).toBe(true);
    // 戻した絵を書き換えても、履歴の複製は壊れない
    doc.layers![1]!.pixels.data[3] = 77;
    expect(snap.layers![1]!.pixels.data[3]).not.toBe(77);
  });
  it('sameSnapshot：名前・表示・不透明度・レシピ・並び・active・画素のどれが違っても、違う手', () => {
    const base = createDoc(16);
    base.layers = [layerOf(1, randomPixels(16, rng(1))), layerOf(2, randomPixels(16, rng(2)))];
    base.active = 0;
    const a = snapshotDoc(base);
    const mutate = (f: (d: PaintDoc) => void) => {
      const d = createDoc(16);
      restoreDoc(d, a);
      f(d);
      return sameSnapshot(a, snapshotDoc(d));
    };
    expect(mutate(() => {})).toBe(true);
    expect(mutate((d) => (d.layers![0]!.name = 'x'))).toBe(false);
    expect(mutate((d) => (d.layers![0]!.visible = false))).toBe(false);
    expect(mutate((d) => (d.layers![0]!.opacity = 99))).toBe(false);
    expect(mutate((d) => (d.layers![1]!.recipe = { kind: 'stamp', ref: { svg: '<svg/>' }, x: 0, y: 0, size: 4, angle: 0, tint: null, smooth: 0, gap: 0 }))).toBe(false);
    expect(mutate((d) => d.layers!.reverse())).toBe(false);
    expect(mutate((d) => (d.active = 1))).toBe(false);
    expect(mutate((d) => (d.layers![1]!.pixels.data[3] = d.layers![1]!.pixels.data[3]! ^ 1))).toBe(false);
    expect(mutate((d) => d.layers!.pop())).toBe(false);
    expect(mutate((d) => delete d.layers)).toBe(false);
  });
  it('64px・8 枚で 300 手積んでも、履歴のバイト数は上限（32MB）の中に収まる。古い手から捨てられる', () => {
    const h = new History<ReturnType<typeof snapshotDoc>>(snapshotBytes);
    const doc = createDoc(64);
    doc.layers = Array.from({ length: 8 }, (_, i) => layerOf(i + 1, createPixels(64, 64)));
    doc.active = 0;
    for (let i = 0; i < 300; i++) {
      const before = snapshotDoc(doc);
      doc.layers[i % 8]!.pixels.data[(i * 4) % 16384] = i % 256;
      h.push({ label: `手${i}`, before, after: snapshotDoc(doc) });
    }
    expect(h.bytes).toBeLessThanOrEqual(32 * 1024 * 1024);
    expect(h.count).toBeGreaterThan(50);
    expect(h.count).toBeLessThan(300); // 上限で古い手が捨てられた（レイヤーの分を数えている証拠。数えないと 300 手が入ってしまう）
  });
});
