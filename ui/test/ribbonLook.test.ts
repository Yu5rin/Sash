import { describe, expect, it } from 'vitest';
import { alignOffset, cssSizeFor, SCALES, scaledPx, THEMES, themeSinks } from '../src/icon/ribbonLook';
import { analyzePixels } from '../src/imageStats';

// リボンでの見え方（SPEC §26.4）：大きさの計算・テーマの表・沈む判定・位置のそろえ方。画面は Playwright（verify-paint.mjs の 28 節）で確かめる。

const solid = (n: number, r: number, g: number, b: number, a = 255) => {
  const data = new Uint8ClampedArray(n * n * 4);
  for (let i = 0; i < n * n; i++) data.set([r, g, b, a], i * 4);
  return { data, n };
};
/** 中央だけ色のある絵（四隅は透明）。 */
const centered = (n: number, r: number, g: number, b: number) => {
  const s = solid(n, 0, 0, 0, 0);
  for (let y = 4; y < n - 4; y++) for (let x = 4; x < n - 4; x++) s.data.set([r, g, b, 255], (y * n + x) * 4);
  return analyzePixels(s.data, n, n);
};

describe('実寸の大きさ', () => {
  it('小さいボタンは 16 の 100・125・150%、大きいボタンは 32 の 100・125・150%', () => {
    expect(SCALES.map((s) => scaledPx(16, s))).toEqual([16, 20, 24]);
    expect(SCALES.map((s) => scaledPx(32, s))).toEqual([32, 40, 48]);
  });
  it('CSS の大きさは、画素数 ÷ 画面の拡大率（拡大率によらず、デバイスの画素数は同じ）', () => {
    expect(cssSizeFor(16, 1)).toBe(16);
    expect(cssSizeFor(16, 1.25)).toBeCloseTo(12.8, 9);
    expect(cssSizeFor(16, 1.5) * 1.5).toBeCloseTo(16, 9);
    expect(cssSizeFor(48, 2)).toBe(24);
  });
});

describe('置く位置のそろえ方', () => {
  it('端数がなければ動かさない', () => {
    expect(alignOffset(100, 1)).toBe(0);
    expect(alignOffset(80, 1.25)).toBe(0);
  });
  it('デバイスの画素の境目へ寄せる（位置×拡大率が整数になる）', () => {
    for (const [pos, dpr] of [[161.59375, 1.25], [201.3, 1.5], [10.2, 1.25], [33.9, 1.5]] as const) {
      const shifted = pos + alignOffset(pos, dpr);
      expect(Math.abs(shifted * dpr - Math.round(shifted * dpr))).toBeLessThan(0.002);
    }
  });
  it('寄せる量は、画素の半分より小さい', () => {
    for (const pos of [0.1, 3.3, 8.7, 20.45]) expect(Math.abs(alignOffset(pos, 1.5) * 1.5)).toBeLessThan(0.52);
  });
});

describe('テーマの表', () => {
  it('白・カラフル・濃い灰色・黒の 4 つ。暗いのは濃い灰色と黒', () => {
    expect(THEMES.map((t) => t.id)).toEqual(['white', 'colorful', 'darkgray', 'black']);
    expect(THEMES.filter((t) => t.dark).map((t) => t.id)).toEqual(['darkgray', 'black']);
  });
  it('色は #rrggbb', () => {
    for (const t of THEMES) for (const c of [t.ribbon, t.tab, t.tabText, t.text, t.border, t.subtle, t.accent]) expect(c).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe('背景に沈む判定（配布前チェックと同じ基準）', () => {
  const dark = THEMES.find((t) => t.id === 'black')!;
  const light = THEMES.find((t) => t.id === 'white')!;
  it('暗い単色のアイコンは、暗いテーマで沈み、明るいテーマでは沈まない', () => {
    const s = centered(32, 20, 20, 20);
    expect(themeSinks(s, dark)).toBe(true);
    expect(themeSinks(s, light)).toBe(false);
  });
  it('白に近い単色のアイコンは、明るいテーマで沈み、暗いテーマでは沈まない', () => {
    const s = centered(32, 245, 245, 245);
    expect(themeSinks(s, light)).toBe(true);
    expect(themeSinks(s, dark)).toBe(false);
  });
  it('色のあるアイコンは、どのテーマでも沈まない', () => {
    const s = centered(32, 196, 43, 28);
    for (const t of THEMES) expect(themeSinks(s, t)).toBe(false);
  });
  it('画素が少ない絵・背景が塗られた絵・統計がないときは、沈むとは数えない', () => {
    const tiny = analyzePixels(solid(2, 10, 10, 10).data, 2, 2);
    expect(themeSinks(tiny, dark)).toBe(false);
    const bg = solid(32, 10, 10, 10);
    expect(themeSinks(analyzePixels(bg.data, 32, 32), dark)).toBe(false);
    expect(themeSinks(null, dark)).toBe(false);
  });
});
