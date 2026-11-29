// 文字の形のつくり方（text.ts。SPEC §28.3）：フォントがあるかの判定・既定のフォント・日本語の字形・インクの囲みの切り出し。
// canvas の fillText そのものは jsdom では試せないので、差し替えられる部分（Rasterizer）と純粋な関数だけを確かめる
// （実際の描画は verify-paint.mjs の 36〜37 で、ブラウザの canvas を使って確かめる）。
import { describe, expect, it } from 'vitest';
import { TEXT_MAX_LENGTH } from '../src/icon/paint/placed';
import { renderText } from '../src/icon/paint/placed';
import { COLORS } from './helpers/paintTable';
import { cssFont, FONT_CHOICES, fontAvailable, glyphFromRaster, hasJapanese, makeGlyph, needsJapaneseFallback, pickDefaultFont, type Raster } from '../src/icon/paint/text';

/** 幅だけを返す、疑似の測り方：代わりのフォント（monospace・serif）は決まった幅、入っているフォントは別の幅。 */
const measureWith = (installed: string[]) => (css: string): number => {
  const base = (b: string) => (b === 'monospace' ? 80 : 90);
  const m = /^"([^"]+)", (monospace|serif)$/.exec(css);
  if (m) return installed.includes(m[1]!) ? 100 + m[1]!.length : base(m[2]!);
  return base(css);
};

describe('フォントがあるかの判定（幅を比べる）', () => {
  it('代わりのフォントと幅が違えば「ある」。同じなら「ない」（ないフォントは代わりのフォントで描かれるため）', () => {
    const measure = measureWith(['Yu Gothic UI']);
    expect(fontAvailable(measure, 'Yu Gothic UI')).toBe(true);
    expect(fontAvailable(measure, 'Meiryo UI')).toBe(false);
  });

  it('2 つの代わり（monospace・serif）のどちらかと違えば、ある（片方と偶然同じ幅でも、見落とさない）', () => {
    // monospace と同じ幅になってしまうフォント（serif とは違う）
    const measure = (css: string) => (css === '"Courier", monospace' ? 80 : css === 'monospace' ? 80 : css === 'serif' ? 90 : css === '"Courier", serif' ? 70 : 90);
    expect(fontAvailable(measure, 'Courier')).toBe(true);
  });

  it('システムの既定（空文字）は、いつもある。名前に引用符があっても、CSS を壊さない', () => {
    expect(fontAvailable(() => 1, '')).toBe(true);
    const seen: string[] = [];
    fontAvailable((css) => { seen.push(css); return 1; }, 'A"B\\C');
    expect(seen.every((c) => !/A"B/.test(c))).toBe(true);
  });

  it('既定のフォントは、Yu Gothic UI → Meiryo UI → MS Gothic の順で、あるもの。どれもなければシステムの既定', () => {
    expect(pickDefaultFont(() => true)).toBe('Yu Gothic UI');
    expect(pickDefaultFont((f) => f !== 'Yu Gothic UI')).toBe('Meiryo UI');
    expect(pickDefaultFont((f) => f === 'MS Gothic')).toBe('MS Gothic');
    expect(pickDefaultFont(() => false)).toBe('');
  });

  it('選べるフォントの最後は、どの PC にもある「システムの既定」', () => {
    expect(FONT_CHOICES.at(-1)).toEqual({ family: '', ja: true });
    expect(new Set(FONT_CHOICES.map((f) => f.family)).size).toBe(FONT_CHOICES.length);
  });
});

describe('日本語の字形', () => {
  it('ひらがな・カタカナ・漢字・全角の記号を含むか', () => {
    for (const t of ['済', 'あ', 'ア', '注意', 'A１', '、', 'ＡＢ']) expect(hasJapanese(t), t).toBe(true);
    for (const t of ['A', 'CSV', '123', '', ' !?']) expect(hasJapanese(t), t).toBe(false);
  });

  it('日本語を含む文字を、日本語の字形を持たないフォント（Segoe UI・Arial・Consolas）で描こうとすると、注意する', () => {
    for (const f of ['Segoe UI', 'Arial', 'Consolas']) expect(needsJapaneseFallback('済', f), f).toBe(true);
    for (const f of ['Yu Gothic UI', 'Meiryo UI', 'BIZ UDPGothic', 'MS Gothic', '']) expect(needsJapaneseFallback('済', f), f).toBe(false);
    // 英数字だけなら、どれでも注意しない
    expect(needsJapaneseFallback('CSV', 'Arial')).toBe(false);
    // 表にないフォント（保存した別の PC のもの）は、決めつけない
    expect(needsJapaneseFallback('済', 'Unknown')).toBe(false);
  });
});

describe('canvas の font の指定', () => {
  it('太字・大きさ・フォント名（引用符つき）・代わりの sans-serif。システムの既定は sans-serif だけ', () => {
    expect(cssFont({ font: 'Yu Gothic UI', px: 12, bold: false })).toBe('12px "Yu Gothic UI", sans-serif');
    expect(cssFont({ font: 'MS Gothic', px: 9.6, bold: true })).toBe('bold 10px "MS Gothic", sans-serif');
    expect(cssFont({ font: '', px: 20, bold: false })).toBe('20px sans-serif');
    expect(cssFont({ font: 'A"B', px: 8, bold: false })).toBe('8px "AB", sans-serif');
  });
});

describe('文字の形の切り出し（インクの囲み）', () => {
  const raster = (rows: string[]): Raster => {
    const h = rows.length;
    const w = rows[0]!.length;
    const data = new Uint8ClampedArray(w * h * 4);
    rows.forEach((r, y) => [...r].forEach((c, x) => { data[(y * w + x) * 4 + 3] = c === '.' ? 0 : c === '#' ? 255 : 100; }));
    return { data, width: w, height: h };
  };
  it('アルファが 0 でない画素の囲みで切る（フォントごとの上下の余白は捨てる）', () => {
    const g = glyphFromRaster(raster(['......', '..#...', '..##+.', '......', '......']))!;
    expect([g.width, g.height]).toEqual([3, 2]);
    expect([...g.data].filter((_, i) => i % 4 === 3)).toEqual([255, 0, 0, 255, 255, 100]);
    // 色は黒（アルファだけが意味を持つ）
    expect([...g.data.slice(0, 3)]).toEqual([0, 0, 0]);
  });
  it('薄い（アルファ 1 の）画素も、インクとして囲みに入れる', () => {
    const r = raster(['....', '....']);
    r.data[(1 * 4 + 3) * 4 + 3] = 1;
    expect(glyphFromRaster(r)).toMatchObject({ width: 1, height: 1 });
  });
  it('インクがなければ null', () => {
    expect(glyphFromRaster(raster(['..', '..']))).toBeNull();
  });
  it('makeGlyph：空白だけの文字は描かずに null。32 文字を超える分は切る。描く関数には、切ったあとの文字を渡す', () => {
    const asked: string[] = [];
    const rasterize = ({ text }: { text: string }) => { asked.push(text); return raster(['#']); };
    expect(makeGlyph({ text: '   ', font: '', px: 8, bold: false }, rasterize)).toBeNull();
    expect(asked).toEqual([]);
    expect(makeGlyph({ text: 'あ'.repeat(40), font: '', px: 8, bold: false }, rasterize)).not.toBeNull();
    expect(Array.from(asked[0]!)).toHaveLength(TEXT_MAX_LENGTH);
  });
});

describe('文字の画素化（形 → 色・しきい値・縁取り）', () => {
  // 実際の fillText に代わる、アンチエイリアスつきの文字の形：中央が濃く、縁が薄い（アルファ 60・140）
  const aa = raster2();
  function raster2() {
    const data = new Uint8ClampedArray(3 * 3 * 4);
    const alpha = [60, 140, 60, 140, 255, 140, 60, 140, 60];
    alpha.forEach((a, i) => (data[i * 4 + 3] = a));
    return { data, width: 3, height: 3 };
  }
  it('なめらかさ 0 は、アルファ 128 で 2 値（60 は消え、140 は不透明）。1 以上は、アルファのまま', () => {
    const base = { x: 0, y: 0, text: 'x', font: '', px: 8, bold: false, color: COLORS['r']!, outline: { width: 0 as const, color: COLORS['w']! }, gap: 0 as const };
    const hard = renderText(aa, { ...base, smooth: 0 }, 4);
    expect([...hard.data].filter((_, i) => i % 4 === 3).slice(0, 4)).toEqual([0, 255, 0, 0]);
    for (const smooth of [1, 2, 3] as const) {
      const soft = renderText(aa, { ...base, smooth }, 4);
      expect([...soft.data].filter((_, i) => i % 4 === 3).slice(0, 4)).toEqual([60, 140, 60, 0]);
    }
  });
});
