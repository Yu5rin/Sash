// 置いているもの（スタンプ・文字。SPEC §28.1）：縮小・回転・色・すき間・しきい値・位置・当たり判定・つまみ・複製と比較。
import { describe, expect, it } from 'vitest';
import {
  angleFromPointer, applyPlaced, clampStampSize, glyphAnchor, clampTextPx, clonePlaced, defaultStampParams, defaultTextPx, hasInk, hitPlaced, normAngle, placedBytes, placedIsEmpty,
  placedOutside, placedOverlay, renderPlaced, renderStamp, renderText, resizeKeepCenter, samePlaced, sizeFromPointer, stampCorners, stampRotateHandle, textBounds,
  type Placed, type StampParams, type TextParams,
} from '../src/icon/paint/placed';
import { clonePixels, createPixels, getPixel, setPixel } from '../src/icon/paint/pixels';
import { COLORS, fromTable, toTable } from './helpers/paintTable';

const RED = COLORS['r']!;
const WHITE = COLORS['w']!;
const BLACK = COLORS['#']!;

/** 4×4 の元の絵：左上が赤、右下が青。 */
const art4 = () => fromTable(['rr..', 'rr..', '..bb', '..bb']);
const stampP = (o: Partial<StampParams> = {}): StampParams => ({ x: 0, y: 0, size: 4, angle: 0, tint: null, smooth: 0, gap: 0, ...o });
const textP = (o: Partial<TextParams> = {}): TextParams => ({ x: 0, y: 0, text: 'あ', font: '', px: 8, bold: false, color: RED, outline: { width: 0, color: WHITE }, smooth: 0, gap: 0, ...o });
const stamp = (p: Partial<StampParams> = {}, art = art4()): Extract<Placed, { kind: 'stamp' }> => ({ id: 1, kind: 'stamp', art, name: 'a', p: stampP(p) });
const text = (glyph: ReturnType<typeof fromTable> | null, p: Partial<TextParams> = {}): Extract<Placed, { kind: 'text' }> => ({ id: 2, kind: 'text', glyph, p: textP(p) });
const rows = (px: ReturnType<typeof createPixels>, n = 8): string[] => toTable(px).slice(0, n).map((r) => r.slice(0, n));

describe('スタンプの描き方（renderStamp）', () => {
  it('回転なし・等倍：元の絵がそのまま、置いた位置に出る', () => {
    expect(rows(renderStamp(art4(), stampP({ x: 2, y: 3 }), 8))).toEqual(['........', '........', '........', '..rr....', '..rr....', '....bb..', '....bb..', '........']);
  });

  it('2 倍に拡大：1 画素が 2×2 になる（最近傍で、ドットのまま）', () => {
    expect(rows(renderStamp(art4(), stampP({ size: 8 }), 8))).toEqual(['rrrr....', 'rrrr....', 'rrrr....', 'rrrr....', '....bbbb', '....bbbb', '....bbbb', '....bbbb']);
  });

  it('半分に縮小（smooth 0）：面積の平均が半分以上ならドットになる。赤と青は混ざらず、元の色のまま', () => {
    const a = fromTable(['rrbb', 'rrbb', 'rrbb', 'rrbb']);
    expect(rows(renderStamp(a, stampP({ size: 2 }), 4), 2)).toEqual(['rb', 'rb']);
  });

  it('縮小で端が半端なとき、smooth 0 はアルファ 128 以上で 1、未満で 0（2 値）。smooth 1 は平均のまま', () => {
    // 4×1 の絵の左の 1 画素だけが不透明を、横 3 画素に縮める（1 画素のカバー率は 3/4 と 1/4 …）。ここでは単純に、半透明の元を使う
    const a = createPixels(2, 2);
    for (let i = 0; i < 4; i++) setPixel(a, i % 2, Math.floor(i / 2), { r: 0, g: 0, b: 0, a: 100 });
    const hard = renderStamp(a, stampP({ size: 2, smooth: 0 }), 4);
    expect(getPixel(hard, 0, 0).a).toBe(0);
    const soft = renderStamp(a, stampP({ size: 2, smooth: 2 }), 4);
    expect(getPixel(soft, 0, 0).a).toBe(100);
    const strong = createPixels(2, 2);
    for (let i = 0; i < 4; i++) setPixel(strong, i % 2, Math.floor(i / 2), { r: 0, g: 0, b: 0, a: 200 });
    expect(getPixel(renderStamp(strong, stampP({ size: 2, smooth: 0 }), 4), 0, 0).a).toBe(255);
  });

  it('時計まわり 90°：左上の赤が、右上へ回る', () => {
    expect(rows(renderStamp(art4(), stampP({ angle: 90 }), 4), 4)).toEqual(['..rr', '..rr', 'bb..', 'bb..']);
    expect(rows(renderStamp(art4(), stampP({ angle: 180 }), 4), 4)).toEqual(['bb..', 'bb..', '..rr', '..rr']);
    expect(rows(renderStamp(art4(), stampP({ angle: -90 }), 4), 4)).toEqual(['..bb', '..bb', 'rr..', 'rr..']);
  });

  it('45° 回転：中心まわりに回り、囲みは対角線の長さまで広がる（枠の外へは出ない）', () => {
    const solid = fromTable(['rrrr', 'rrrr', 'rrrr', 'rrrr']);
    const out = renderStamp(solid, stampP({ x: 6, y: 6, size: 8, angle: 45 }), 20);
    let minX = 99; let maxX = -1; let minY = 99; let maxY = -1;
    for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) if (getPixel(out, x, y).a) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    // 中心 (10, 10)、半対角線 = 4√2 ≈ 5.66。画素の中心が収まる範囲
    expect([minX, maxX, minY, maxY]).toEqual([5, 14, 5, 14]);
    // 菱形：中心は塗られ、囲みの四隅は塗られない
    expect(getPixel(out, 10, 10).a).toBe(255);
    expect(getPixel(out, 5, 5).a).toBe(0);
    expect(getPixel(out, 14, 14).a).toBe(0);
  });

  it('単色（tint）：アルファだけを使って、指定の色で塗る', () => {
    const out = renderStamp(art4(), stampP({ tint: { r: 0, g: 160, b: 0, a: 255 } }), 4);
    expect(rows(out, 4)).toEqual(['gg..', 'gg..', '..gg', '..gg']);
  });

  it('絵の外へはみ出した分は捨てる', () => {
    expect(rows(renderStamp(art4(), stampP({ x: -2, y: 2 }), 8))).toEqual(['........', '........', '........', '........', 'bb......', 'bb......', '........', '........']);
  });
});

describe('文字の描き方（renderText）', () => {
  const glyph = () => {
    // 3×3：中央が不透明、右下が 200、左上が半透明（アルファ 100）。見えるインク（128 以上）は、中央と右下
    const g = createPixels(3, 3);
    setPixel(g, 1, 1, BLACK);
    setPixel(g, 0, 0, { r: 0, g: 0, b: 0, a: 100 });
    setPixel(g, 2, 2, { r: 0, g: 0, b: 0, a: 200 });
    return g;
  };

  it('見えるインク（アルファ 128 以上）の左上が (x, y) に来るように、色を付けて置く。smooth 0 は 2 値（100 は消え、200 は不透明になる）', () => {
    expect(glyphAnchor(glyph())).toEqual({ x: 1, y: 1 });
    const out = renderText(glyph(), textP({ x: 2, y: 3 }), 8);
    expect(getPixel(out, 2, 3)).toEqual(RED);
    expect(getPixel(out, 3, 4)).toEqual(RED);
    expect(getPixel(out, 1, 2).a).toBe(0);
  });

  it('smooth 1〜3 は、アルファのまま使う（位置は smooth によらず同じ：薄い縁は (x, y) の外側へ出る）', () => {
    for (const smooth of [1, 2, 3] as const) {
      const out = renderText(glyph(), textP({ x: 2, y: 3, smooth }), 8);
      expect(getPixel(out, 1, 2).a).toBe(100);
      expect(getPixel(out, 2, 3).a).toBe(255);
      expect(getPixel(out, 3, 4).a).toBe(200);
    }
  });

  it('見えるインクがなければ、基準は (0, 0)', () => {
    const faint = createPixels(2, 2);
    setPixel(faint, 1, 1, { r: 0, g: 0, b: 0, a: 50 });
    expect(glyphAnchor(faint)).toEqual({ x: 0, y: 0 });
  });

  it('色のアルファも掛かる', () => {
    const out = renderText(glyph(), textP({ color: { ...RED, a: 128 } }), 8);
    expect(getPixel(out, 1, 1).a).toBe(128);
  });

  it('縁取り 1：文字の外側に付き、文字の画素は変わらない', () => {
    const g = createPixels(1, 1);
    setPixel(g, 0, 0, BLACK);
    const out = renderText(g, textP({ x: 3, y: 3, outline: { width: 1, color: WHITE } }), 7);
    expect(rows(out, 7).slice(2, 5).map((r) => r.slice(2, 5))).toEqual(['www', 'wrw', 'www']);
  });

  it('絵の外へはみ出した分は捨てる（左・上への負の位置も）', () => {
    const g = fromTable(['##', '##']);
    const out = renderText(g, textP({ x: -1, y: -1 }), 4);
    expect(getPixel(out, 0, 0)).toEqual(RED);
    expect(getPixel(out, 1, 0).a).toBe(0);
  });

  it('空の文字（glyph が null）は、何も描かない', () => {
    expect(hasInk(renderText(null, textP(), 8))).toBe(false);
  });
});

describe('すき間・確定（applyPlaced）', () => {
  it('すき間 1：置いた形を 1 画素広げた範囲だけ、下の絵が消える（その外は残る）', () => {
    const dst = fromTable(Array(8).fill('gggggggg'));
    const pl = stamp({ x: 3, y: 3, size: 2, gap: 1 }, fromTable(['rr', 'rr']));
    applyPlaced(dst, pl);
    // 3〜4 行・3〜4 列が赤、その 1 画素外側（2〜5）は透明、さらに外は緑のまま
    expect(rows(dst)).toEqual(['gggggggg', 'gggggggg', 'gg....gg', 'gg.rr.gg', 'gg.rr.gg', 'gg....gg', 'gggggggg', 'gggggggg']);
  });

  it('すき間 0 は、下の絵をそのまま残して重ねる。半透明は混ざる', () => {
    const dst = fromTable(['gg', 'gg']);
    const a = createPixels(1, 1);
    setPixel(a, 0, 0, { r: 255, g: 0, b: 0, a: 128 });
    applyPlaced(dst, stamp({ x: 0, y: 0, size: 1, gap: 0 }, a));
    expect(getPixel(dst, 0, 0).a).toBe(255);
    expect(getPixel(dst, 0, 0).r).toBeGreaterThan(100);
    expect(getPixel(dst, 1, 1)).toEqual(COLORS['g']);
  });

  it('renderPlaced：すき間 1 のときだけ範囲を返す', () => {
    expect(renderPlaced(stamp({ gap: 0 }), 8).clear).toBeNull();
    expect(renderPlaced(stamp({ gap: 1 }), 8).clear).not.toBeNull();
  });
});

describe('数値の整え方', () => {
  it('角度は −180 より大きく 180 以下', () => {
    expect([normAngle(180), normAngle(-180), normAngle(190), normAngle(-190), normAngle(540), normAngle(NaN)]).toEqual([180, 180, -170, 170, 180, 0]);
  });
  it('スタンプの大きさは 2〜キャンバスの 2 倍、文字の大きさは 6〜キャンバス', () => {
    expect([clampStampSize(1, 16), clampStampSize(99, 16), clampStampSize(9.4, 16)]).toEqual([2, 32, 9]);
    expect([clampTextPx(3, 32), clampTextPx(99, 32), clampTextPx(20, 16)]).toEqual([6, 32, 16]);
  });
  it('文字の大きさの既定は、キャンバスごと', () => {
    expect([16, 32, 64].map(defaultTextPx)).toEqual([12, 20, 40]);
  });
  it('スタンプの既定：キャンバスの 55%・右下・すき間 1。center があればそこに中心を置く', () => {
    expect(defaultStampParams(16, 0)).toMatchObject({ size: 9, x: 7, y: 7, gap: 1, angle: 0, tint: null });
    expect(defaultStampParams(32, 2)).toMatchObject({ size: 18, x: 14, y: 14, smooth: 2 });
    expect(defaultStampParams(64, 0)).toMatchObject({ size: 35, x: 29, y: 29 });
    expect(defaultStampParams(16, 0, { x: 4.5, y: 4.5 })).toMatchObject({ x: 0, y: 0 });
  });
  it('大きさを変えても、枠の中心は動かない', () => {
    const p = resizeKeepCenter(stampP({ x: 4, y: 4, size: 8 }), 4, 16);
    expect([p.x, p.y, p.size]).toEqual([6, 6, 4]);
  });
});

describe('当たり判定とつまみ', () => {
  const p = stampP({ x: 4, y: 4, size: 8 });
  const pl = stamp({ x: 4, y: 4, size: 8 });

  it('枠の中は動かす、隅は大きさ、上の丸は回転、外は何もない', () => {
    expect(hitPlaced(pl, 8, 8, 0.8)).toBe('move');
    expect(hitPlaced(pl, 4, 4, 0.8)).toBe('scale');
    expect(hitPlaced(pl, 12, 12, 0.8)).toBe('scale');
    const [hx, hy] = stampRotateHandle(p);
    expect([hx, hy]).toEqual([8, 2]);
    expect(hitPlaced(pl, hx, hy, 0.8)).toBe('rotate');
    expect(hitPlaced(pl, 0, 0, 0.8)).toBeNull();
  });

  it('回したスタンプでは、回した枠の上で判定する（回す前の枠の隅は、外になる）', () => {
    const r = stamp({ x: 4, y: 4, size: 8, angle: 45 });
    // 回す前の左上の隅 (4,4) は、45° 回すと枠の外
    expect(hitPlaced(r, 4.2, 4.2, 0.3)).toBeNull();
    const corners = stampCorners(r.p);
    expect(hitPlaced(r, corners[0]![0], corners[0]![1], 0.5)).toBe('scale');
    // 回転のつまみは、上から 45° 右へ回った位置
    const [hx, hy] = stampRotateHandle(r.p);
    expect(hx).toBeCloseTo(8 + 6 * Math.sin(Math.PI / 4), 5);
    expect(hy).toBeCloseTo(8 - 6 * Math.cos(Math.PI / 4), 5);
    expect(hitPlaced(r, hx, hy, 0.5)).toBe('rotate');
  });

  it('文字は、インクの囲み（縁取りの太さを足したもの）の中だけ。動かすことしかできない', () => {
    const t = text(fromTable(['##', '##']), { x: 3, y: 3, outline: { width: 1, color: WHITE } });
    expect(textBounds(t)).toEqual({ x: 2, y: 2, width: 4, height: 4 });
    expect(hitPlaced(t, 2.5, 2.5, 1)).toBe('move');
    expect(hitPlaced(t, 6.5, 6.5, 1)).toBeNull();
    expect(hitPlaced(text(null), 0, 0, 1)).toBeNull();
  });

  it('隅のつまみで、中心から隅までの距離から大きさが決まる（縦横比を保つ）', () => {
    // 中心 (8, 8)、隅までの距離 d なら、1 辺は d·√2
    expect(sizeFromPointer(p, 12, 12)).toBeCloseTo(8, 5);
    expect(sizeFromPointer(p, 14, 14)).toBeCloseTo(12, 5);
  });

  it('回転のつまみ：真上が 0°、右が 90°、下が 180°、左が −90°。Shift で 15° 刻み', () => {
    expect(angleFromPointer(p, 8, 0, false)).toBe(0);
    expect(angleFromPointer(p, 16, 8, false)).toBe(90);
    expect(angleFromPointer(p, 8, 16, false)).toBe(180);
    expect(angleFromPointer(p, 0, 8, false)).toBe(-90);
    expect(angleFromPointer(p, 12, 0, true)).toBe(30);
    expect(angleFromPointer(p, 12, 0, false)).toBeCloseTo(26.57, 1);
  });
});

describe('枠・はみ出し・複製・比較', () => {
  it('枠の表示：スタンプは 4 隅と回転のつまみ、文字は枠だけ。空の文字・何もなければ出さない', () => {
    const o = placedOverlay(stamp())!;
    expect(o.handles).toHaveLength(4);
    expect(o.rotate).not.toBeNull();
    expect(placedOverlay(text(fromTable(['##'])))!.handles).toHaveLength(0);
    expect(placedOverlay(text(null))).toBeNull();
    expect(placedOverlay(null)).toBeNull();
  });

  it('はみ出し：文字は枠で（none / partial / all）、スタンプは見える画素が 1 つもないときだけ all', () => {
    const g = fromTable(['####', '####']);
    expect(placedOutside(text(g, { x: 1, y: 1 }), 8)).toBe('none');
    expect(placedOutside(text(g, { x: 6, y: 1 }), 8)).toBe('partial');
    expect(placedOutside(text(g, { x: 9, y: 1 }), 8)).toBe('all');
    expect(placedOutside(text(g, { x: -9, y: 1 }), 8)).toBe('all');
    expect(placedOutside(text(null), 8)).toBe('none');
    expect(placedOutside(stamp({ x: 2, y: 2 }), 8)).toBe('none');
    expect(placedOutside(stamp({ x: 20, y: 2 }), 8)).toBe('all');
  });

  it('複製は、元の絵・文字の形を共有し（書き換えない）、パラメータは別のものにする', () => {
    const pl = stamp({ tint: RED });
    const c = clonePlaced(pl) as typeof pl;
    expect(c.art).toBe(pl.art);
    expect(c.p).not.toBe(pl.p);
    expect(c.p.tint).not.toBe(pl.p.tint);
    expect(samePlaced(pl, c)).toBe(true);
    c.p.x = 3;
    expect(samePlaced(pl, c)).toBe(false);
    expect(pl.p.x).toBe(0);
    const t = text(fromTable(['#']));
    const tc = clonePlaced(t) as typeof t;
    expect(tc.glyph).toBe(t.glyph);
    expect(tc.p.outline).not.toBe(t.p.outline);
  });

  it('比較：絵の中身が同じでも、別の絵（参照が違う）なら違う手として扱う。null どうしは同じ', () => {
    const a = stamp();
    const b = { ...a, art: clonePixels(a.art) };
    expect(samePlaced(a, b)).toBe(false);
    expect(samePlaced(null, null)).toBe(true);
    expect(samePlaced(a, null)).toBe(false);
  });

  it('履歴の大きさの見積もりは、絵（文字の形）の分を数える', () => {
    expect(placedBytes(null)).toBe(0);
    expect(placedBytes(stamp())).toBe(4 * 4 * 4);
    expect(placedBytes(text(null))).toBe(0);
  });

  it('空の文字：形がない・空白だけは、確定しても何も付かない', () => {
    expect(placedIsEmpty(text(null))).toBe(true);
    expect(placedIsEmpty(text(fromTable(['#']), { text: '  ' }))).toBe(true);
    expect(placedIsEmpty(text(fromTable(['#']), { text: 'あ' }))).toBe(false);
    expect(placedIsEmpty(stamp())).toBe(false);
  });
});
