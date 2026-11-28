// 透明部分を守る（塗り絵）と、なめらかさの段階、太さのプリセット（SPEC §25.18〜25.20）。
import { describe, expect, it } from 'vitest';
import { adjustHsl, monochromeMasked, replaceColorMasked } from '../src/icon/paint/adjust';
import { floodFill, opaqueMask } from '../src/icon/paint/fill';
import { createPixels, getPixel, setPixel, type Pixels } from '../src/icon/paint/pixels';
import { strokeSample } from '../src/icon/paint/sample';
import { PaintSession, type PointerInfo } from '../src/icon/paint/session';
import { maxSize, sizePresets, stepPreset } from '../src/icon/paint/sizes';
import {
  ellipseCoverage, lineCoverage, newCoverage, rectCoverage, renderCoverage, stampBrush, SMOOTH_LEVELS, tintKeepAlpha, type SmoothLevel,
} from '../src/icon/paint/stroke';
import { COLORS, fromTable, toTable } from './helpers/paintTable';

const RED = COLORS['r']!;
const P = (x: number, y: number, o: Partial<PointerInfo> = {}): PointerInfo => ({ x, y, button: 0, shift: false, alt: false, ctrl: false, ...o });
function drag(s: PaintSession, pts: [number, number][]): void {
  s.pointerDown(P(pts[0]![0], pts[0]![1]));
  for (const [x, y] of pts.slice(1)) s.pointerMove(P(x, y));
  s.pointerUp(P(pts.at(-1)![0], pts.at(-1)![1]));
}
const key = (k: string, o: { shift?: boolean } = {}) => ({ key: k, ctrl: false, shift: !!o.shift, alt: false });
/** 左半分が黒、右半分が透明の 16×16。 */
const half = (): Pixels => fromTable(Array.from({ length: 16 }, () => '#'.repeat(8) + '.'.repeat(8)));

describe('透明部分を守る：カバレッジの合成', () => {
  const full = (n: number): Uint8Array => new Uint8Array(n * n).fill(255);

  it('完全に透明な画素は変わらない（色も alpha も）', () => {
    const px = createPixels(2, 1);
    renderCoverage(px, full(2).subarray(0, 2), RED, 100, null, true);
    expect([...px.data]).toEqual(new Array(8).fill(0));
  });

  it('不透明な画素は、色が変わりアルファは 255 のまま', () => {
    const px = fromTable(['#.']);
    renderCoverage(px, new Uint8Array([255, 255]), RED, 100, null, true);
    expect(getPixel(px, 0, 0)).toEqual(RED);
    expect(getPixel(px, 1, 0).a).toBe(0);
  });

  it('半透明の縁は、色だけが変わり、アルファは元のまま', () => {
    const px = createPixels(1, 1);
    setPixel(px, 0, 0, { r: 0, g: 0, b: 0, a: 100 });
    renderCoverage(px, new Uint8Array([255]), RED, 100, null, true);
    expect(getPixel(px, 0, 0)).toEqual({ r: 255, g: 0, b: 0, a: 100 });
  });

  it('ブラシの不透明度・カバレッジの強さの分だけ色が寄る（アルファは変わらない）', () => {
    const px = fromTable(['#']);
    renderCoverage(px, new Uint8Array([255]), RED, 50, null, true);
    const c = getPixel(px, 0, 0);
    expect(c.a).toBe(255);
    expect(c.r).toBe(128);
    const px2 = fromTable(['#']);
    renderCoverage(px2, new Uint8Array([128]), RED, 100, null, true);
    expect(getPixel(px2, 0, 0).r).toBe(128);
  });

  it('色のアルファも強さになり、完全に透明な色は何もしない', () => {
    const px = fromTable(['#']);
    tintKeepAlpha(px, 0, { r: 255, g: 0, b: 0, a: 0 }, 1);
    expect(getPixel(px, 0, 0)).toEqual(COLORS['#']);
    tintKeepAlpha(px, 0, { r: 255, g: 0, b: 0, a: 128 }, 1);
    expect(getPixel(px, 0, 0).r).toBe(128);
  });

  it('選択範囲との積：選択の外は、色のある画素でも変わらない', () => {
    const px = fromTable(['##']);
    renderCoverage(px, new Uint8Array([255, 255]), RED, 100, new Uint8Array([255, 0]), true);
    expect(toTable(px)).toEqual(['r#']);
  });

  it('オフなら従来どおり（透明な画素にも色がつく）', () => {
    const px = createPixels(1, 1);
    renderCoverage(px, new Uint8Array([255]), RED, 100, null, false);
    expect(getPixel(px, 0, 0)).toEqual(RED);
  });
});

describe('透明部分を守る：塗りつぶし', () => {
  it('透明な所をクリックしても何も塗れない', () => {
    const px = half();
    expect(floodFill(px, 12, 3, RED, 0, true, null, true)).toBe(0);
    expect(toTable(px)[3]).toBe('#'.repeat(8) + '.'.repeat(8));
  });

  it('許容差を最大にしても、透明な画素へは漏れない。色のある所だけ塗る', () => {
    const px = half();
    floodFill(px, 2, 2, RED, 100, false, null, true);
    const t = toTable(px);
    for (const row of t) expect(row).toBe('r'.repeat(8) + '.'.repeat(8));
  });

  it('隣接のみでも、透明な画素を越えて向こう側の色には届かない', () => {
    // 黒の列の間に透明な列がある
    const px = fromTable(Array.from({ length: 4 }, () => '##.##'));
    floodFill(px, 0, 0, RED, 100, true, null, true);
    expect(toTable(px)[0]).toBe('rr.##');
  });

  it('半透明の画素は、アルファを保ったまま色が変わる', () => {
    const px = createPixels(2, 1);
    setPixel(px, 0, 0, { r: 0, g: 0, b: 0, a: 80 });
    setPixel(px, 1, 0, { r: 0, g: 0, b: 0, a: 80 });
    floodFill(px, 0, 0, RED, 0, true, null, true);
    expect(getPixel(px, 1, 0)).toEqual({ r: 255, g: 0, b: 0, a: 80 });
  });

  it('選択範囲との積', () => {
    const px = half();
    const mask = new Uint8Array(256);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 4; x++) mask[y * 16 + x] = 255;
    floodFill(px, 1, 1, RED, 100, false, mask, true);
    expect(toTable(px)[0]).toBe('rrrr####........');
  });

  it('opaqueMask は、アルファ 0 を除く', () => {
    const m = opaqueMask(fromTable(['#.#']));
    expect([...m]).toEqual([255, 0, 255]);
  });
});

describe('透明部分を守る：ツール', () => {
  const session = (): PaintSession => {
    const s = new PaintSession(16, half());
    s.setColor('primary', RED);
    s.toggleLockAlpha();
    return s;
  };

  it('鉛筆：透明な画素には描けず、色のある画素は色だけ変わる', () => {
    const s = session();
    drag(s, [[6, 4], [10, 4]]);
    expect(toTable(s.doc.pixels)[4]).toBe('######rr........');
  });

  it('消しゴムは、モードの影響を受けず、消せる', () => {
    const s = session();
    s.setTool('eraser');
    drag(s, [[2, 2], [3, 2]]);
    expect(toTable(s.doc.pixels)[2]).toBe('##..####........');
  });

  it('ブラシ・直線・四角形・楕円・塗りつぶしも、透明な画素に色をつけない', () => {
    for (const tool of ['brush', 'line', 'rect', 'ellipse'] as const) {
      const s = session();
      s.setTool(tool);
      s.setSettings({ shapeFill: 'both', brushSize: 6, shapeWidth: 3 });
      s.setColor('secondary', COLORS['b']!);
      drag(s, [[2, 2], [14, 14]]);
      for (let y = 0; y < 16; y++) for (let x = 8; x < 16; x++) expect(getPixel(s.doc.pixels, x, y).a, `${tool} (${x},${y})`).toBe(0);
    }
    const f = session();
    f.setTool('fill');
    f.pointerDown(P(2, 2));
    f.pointerUp(P(2, 2));
    for (let y = 0; y < 16; y++) for (let x = 8; x < 16; x++) expect(getPixel(f.doc.pixels, x, y).a).toBe(0);
  });

  it('/ で入・切、1 手には数えない。オフに戻すと透明にも描ける', () => {
    const s = new PaintSession(16, half());
    s.setColor('primary', RED);
    expect(s.settings.lockAlpha).toBe(false);
    s.key(key('/'));
    expect(s.settings.lockAlpha).toBe(true);
    expect(s.history.count).toBe(0);
    s.key(key('/'));
    drag(s, [[12, 4], [13, 4]]);
    expect(getPixel(s.doc.pixels, 12, 4)).toEqual(RED);
  });

  it('色の変更（色相・置き換え・単色化）は、もともとアルファを保つ（透明部分は変わらない）', () => {
    const px = fromTable(['#.']);
    setPixel(px, 0, 0, { r: 200, g: 30, b: 30, a: 90 });
    adjustHsl(px, null, { hue: 120, saturation: 0, lightness: 0 });
    expect(getPixel(px, 0, 0).a).toBe(90);
    expect(getPixel(px, 1, 0).a).toBe(0);
    monochromeMasked(px, null, { r: 0, g: 0, b: 255 });
    expect(getPixel(px, 0, 0).a).toBe(90);
    expect(getPixel(px, 1, 0).a).toBe(0);
    replaceColorMasked(px, null, { r: 0, g: 0, b: 255 }, { r: 255, g: 0, b: 0 }, 10);
    expect(getPixel(px, 0, 0).a).toBe(90);
    expect(getPixel(px, 1, 0).a).toBe(0);
  });
});

describe('なめらかさの段階', () => {
  const partial = (c: Uint8Array) => [...c].filter((v) => v > 0 && v < 255).length;
  const total = (c: Uint8Array) => [...c].reduce((a, v) => a + v, 0);
  const edgeMass = (c: Uint8Array) => [...c].filter((v) => v > 0).length;

  it('なし（0）は、0 か 255 だけ（ブラシ・直線・四角形・楕円）', () => {
    const b = newCoverage(15);
    stampBrush(b, 15, 7, 7, { size: 7, hardness: 100, smooth: 0 });
    expect(partial(b)).toBe(0);
    expect(partial(lineCoverage(15, 1, 2, 13, 9, 3, 0))).toBe(0);
    expect(partial(rectCoverage(15, 2, 2, 12, 12, 2, 0).fill)).toBe(0);
    expect(partial(ellipseCoverage(15, 1, 1, 13, 11, 2, 0).outline)).toBe(0);
  });

  it('既定（false）は 0、true は旧版の「なめらか」＝中（1 画素の縁）', () => {
    const a = newCoverage(11);
    const b = newCoverage(11);
    stampBrush(a, 11, 5, 5, { size: 6, hardness: 100, antialias: false });
    stampBrush(b, 11, 5, 5, { size: 6, hardness: 100, smooth: 0 });
    expect([...a]).toEqual([...b]);
    const c = newCoverage(11);
    const d = newCoverage(11);
    stampBrush(c, 11, 5, 5, { size: 6, hardness: 100, antialias: true });
    stampBrush(d, 11, 5, 5, { size: 6, hardness: 100, smooth: 2 });
    expect([...c]).toEqual([...d]);
  });

  const levels = (make: (l: SmoothLevel) => Uint8Array) => SMOOTH_LEVELS.map((l) => make(l));

  it('段階を上げるほど、縁の半透明の画素が増える（ブラシ）', () => {
    const cs = levels((l) => {
      const c = newCoverage(21);
      stampBrush(c, 21, 10, 10, { size: 9, hardness: 100, smooth: l });
      return c;
    });
    const counts = cs.map(partial);
    expect(counts[0]).toBe(0);
    for (let i = 1; i < 4; i++) expect(counts[i]!).toBeGreaterThanOrEqual(counts[i - 1]!);
    expect(counts[3]!).toBeGreaterThan(counts[1]!);
    // 影響する画素の範囲も、広くなる
    const reach = cs.map(edgeMass);
    for (let i = 1; i < 4; i++) expect(reach[i]!).toBeGreaterThanOrEqual(reach[i - 1]!);
  });

  it('直線・四角形・楕円も、段階を上げるほど半透明の画素が増える', () => {
    const makers: Record<string, (l: SmoothLevel) => Uint8Array> = {
      line: (l) => lineCoverage(24, 3, 18, 20, 5, 3, l),
      rect: (l) => rectCoverage(24, 4, 4, 18, 16, 3, l).fill,
      ellipse: (l) => ellipseCoverage(24, 3, 3, 20, 15, 3, l).fill,
    };
    for (const [name, mk] of Object.entries(makers)) {
      const counts = levels(mk).map(partial);
      expect(counts[0], name).toBe(0);
      for (let i = 1; i < 4; i++) expect(counts[i]!, `${name} level ${i}`).toBeGreaterThanOrEqual(counts[i - 1]!);
      expect(counts[3]!, name).toBeGreaterThan(counts[0]!);
    }
  });

  it('縁の値は、外側へ単調に下がる（ブラシの強）', () => {
    const c = newCoverage(21);
    stampBrush(c, 21, 10, 10, { size: 9, hardness: 100, smooth: 3 });
    const row = [...c.subarray(10 * 21 + 10, 10 * 21 + 21)];
    for (let i = 1; i < row.length; i++) expect(row[i]!).toBeLessThanOrEqual(row[i - 1]!);
    expect(row[0]).toBe(255);
  });

  it('総量はほぼ保たれる（ぼかしても、線が太くなったり細くなったりしない）', () => {
    const ref = total(lineCoverage(30, 3, 15, 26, 15, 4, 2));
    for (const l of [1, 3] as const) expect(Math.abs(total(lineCoverage(30, 3, 15, 26, 15, 4, l)) - ref) / ref).toBeLessThan(0.1);
  });

  it('硬さとは別の設定：硬さ 0 でも、段階 0 は縁がくっきりする', () => {
    const hard = newCoverage(15);
    stampBrush(hard, 15, 7, 7, { size: 9, hardness: 100, smooth: 0 });
    const soft = newCoverage(15);
    stampBrush(soft, 15, 7, 7, { size: 9, hardness: 0, smooth: 0 });
    expect(partial(hard)).toBe(0);
    expect(partial(soft)).toBe(0);
    expect(total(soft)).toBeLessThan(total(hard));
  });

  it('設定の段階は 0〜3 に丸められ、セッションの描画に効く', () => {
    const s = new PaintSession(32);
    s.setSettings({ smooth: 9 as SmoothLevel });
    expect(s.settings.smooth).toBe(3);
    s.setSettings({ smooth: -2 as SmoothLevel });
    expect(s.settings.smooth).toBe(0);
    s.setTool('brush');
    s.setSettings({ brushSize: 8, smooth: 3 });
    s.setColor('primary', RED);
    drag(s, [[10, 10], [20, 10]]);
    expect([...s.doc.pixels.data].filter((_, i) => i % 4 === 3).some((a) => a > 0 && a < 255)).toBe(true);
    const t = new PaintSession(32);
    t.setTool('brush');
    t.setSettings({ brushSize: 8 });
    t.setColor('primary', RED);
    drag(t, [[10, 10], [20, 10]]);
    expect([...t.doc.pixels.data].filter((_, i) => i % 4 === 3).every((a) => a === 0 || a === 255)).toBe(true);
  });
});

describe('太さのプリセットと見本', () => {
  it('キャンバスごとに、よく使う太さがあり、小さい順で重複がない', () => {
    for (const kind of ['pen', 'brush', 'shape'] as const) {
      for (const cv of [16, 32, 64] as const) {
        const list = sizePresets(kind, cv);
        expect(list[0]).toBe(1);
        expect([...list]).toEqual([...new Set(list)].sort((a, b) => a - b));
        expect(maxSize(kind, cv)).toBe(list.at(-1));
      }
    }
    expect(sizePresets('pen', 64)).toContain(24);
    expect(sizePresets('pen', 16)).toEqual([1, 2, 3, 4, 6, 8]);
  });

  it('stepPreset は、前後のプリセットへ動き、端で止まる', () => {
    expect(stepPreset('pen', 32, 1, 1)).toBe(2);
    expect(stepPreset('pen', 32, 5, 1)).toBe(6);
    expect(stepPreset('pen', 32, 5, -1)).toBe(4);
    expect(stepPreset('pen', 32, 1, -1)).toBe(1);
    expect(stepPreset('pen', 32, 16, 1)).toBe(16);
  });

  it('Shift+[ ] は、プリセットの前後へ。[ ] は 1 ずつ。ツールごとの太さを持つ', () => {
    const s = new PaintSession(32);
    s.key(key(']', { shift: true }));
    expect(s.settings.size).toBe(2);
    s.key(key('}', { shift: true }));
    expect(s.settings.size).toBe(3);
    s.key(key(']'));
    expect(s.settings.size).toBe(4);
    s.key(key('{', { shift: true }));
    expect(s.settings.size).toBe(3);
    s.setTool('brush');
    expect(s.settings.brushSize).toBe(4);
    s.key(key(']', { shift: true }));
    expect(s.settings.brushSize).toBe(6);
    expect(s.settings.size).toBe(3);
    s.setTool('picker');
    expect(s.key(key(']', { shift: true }))).toBe(false);
  });

  it('上限はキャンバスで変わり、キャンバスを小さくすると収まるように直る', () => {
    const s = new PaintSession(64);
    s.setSettings({ size: 99 });
    expect(s.settings.size).toBe(24);
    s.resizeCanvas(16, 'nearest');
    expect(s.settings.size).toBe(8);
  });

  it('見本は、いまの設定で描かれる画素そのもの（太さを変えると画素が増える）', () => {
    const s = new PaintSession(32);
    const area = (px: Pixels | null) => [...px!.data].filter((_, i) => i % 4 === 3 && px!.data[i]! > 0).length;
    const a = area(strokeSample('pencil', s.settings, RED));
    s.setSettings({ size: 4 });
    expect(area(strokeSample('pencil', s.settings, RED))).toBeGreaterThan(a);
    expect(strokeSample('fill', s.settings, RED)).toBeNull();
    expect(strokeSample('rect', s.settings, RED)).not.toBeNull();
  });
});
