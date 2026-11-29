// グラデーション（SPEC §27.2）：t の分布・ディザ・乗算済みで混ぜる・選択と透明部分を守る・セッションの操作。
import { describe, expect, it } from 'vitest';
import { bayerThreshold, gradientCoverage, mixColors, renderGradient } from '../src/icon/paint/gradient';
import { createPixels, getPixel, setPixel } from '../src/icon/paint/pixels';
import { PaintSession, TOOL_IDS, type PointerInfo } from '../src/icon/paint/session';
import { COLORS, fromTable, toTable } from './helpers/paintTable';

const RED = COLORS['r']!;
const BLUE = COLORS['b']!;
const TRANSPARENT = COLORS['.']!;
const P = (x: number, y: number, o: Partial<PointerInfo> = {}): PointerInfo => ({ x, y, button: 0, shift: false, alt: false, ctrl: false, ...o });
const key = (k: string, o: { shift?: boolean } = {}) => ({ key: k, ctrl: false, shift: !!o.shift, alt: false });
const rows = (s: PaintSession) => toTable(s.doc.pixels);

function fresh(size: 16 | 32 = 16): PaintSession {
  const s = new PaintSession(size);
  s.setColor('primary', RED);
  s.setColor('secondary', BLUE);
  s.setTool('gradient');
  return s;
}

describe('gradientCoverage：t の分布', () => {
  it('線形：始点の画素が 0、終点の画素が 1、途中は距離に比例し、線に垂直な方向では同じ', () => {
    const t = gradientCoverage(16, { x: 0, y: 8 }, { x: 15, y: 8 }, 'linear', false);
    expect(t[8 * 16 + 0]).toBe(0);
    expect(t[8 * 16 + 15]).toBe(1);
    expect(t[8 * 16 + 5]).toBeCloseTo(5 / 15, 5);
    for (let y = 0; y < 16; y++) expect(t[y * 16 + 5]).toBe(t[5]);
  });

  it('線形：始点より後ろは 0、終点より先は 1 に収まる（斜めの線でも）', () => {
    const t = gradientCoverage(16, { x: 4, y: 4 }, { x: 8, y: 8 }, 'linear', false);
    expect(t[0]).toBe(0);
    expect(t[15 * 16 + 15]).toBe(1);
    expect(t[6 * 16 + 6]).toBeCloseTo(0.5, 5);
    for (const v of t) expect(v >= 0 && v <= 1).toBe(true);
  });

  it('円形：始点が 0、終点までの距離が半径（そこで 1）、その外も 1', () => {
    const t = gradientCoverage(16, { x: 8, y: 8 }, { x: 12, y: 8 }, 'radial', false);
    expect(t[8 * 16 + 8]).toBe(0);
    expect(t[8 * 16 + 10]).toBeCloseTo(0.5, 5);
    expect(t[8 * 16 + 12]).toBe(1);
    expect(t[12 * 16 + 8]).toBe(1);
    expect(t[10 * 16 + 8]).toBeCloseTo(0.5, 5);
    expect(t[0]).toBe(1);
  });

  it('始点と終点が同じなら、全部 0（呼び出し側は何も塗らない）', () => {
    const t = gradientCoverage(8, { x: 3, y: 3 }, { x: 3, y: 3 }, 'radial', false);
    expect(t.every((v) => v === 0)).toBe(true);
  });
});

describe('ディザ（4×4 の Bayer）', () => {
  it('しきい値は 16 通りで全部違い、t が k/16 のとき、タイルの k 個が終わりの色になる', () => {
    const th: number[] = [];
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) th.push(bayerThreshold(x, y));
    expect(new Set(th).size).toBe(16);
    for (const k of [0, 4, 8, 12, 16]) {
      const t = k / 16;
      expect(th.filter((v) => t > v).length).toBe(k);
    }
    // 繰り返す（x と y を 4 で割った余りで決まる）
    expect(bayerThreshold(5, 6)).toBe(bayerThreshold(1, 2));
  });

  it('結果は 0 か 1 の 2 値だけで、平均はなめらかな場合とほぼ同じ（割合が t に比例する）', () => {
    const a = { x: 0, y: 0 };
    const b = { x: 15, y: 0 };
    const smooth = gradientCoverage(16, a, b, 'linear', false);
    const dith = gradientCoverage(16, a, b, 'linear', true);
    expect(new Set(dith)).toEqual(new Set([0, 1]));
    const mean = (v: Float32Array) => v.reduce((s, x) => s + x, 0) / v.length;
    expect(Math.abs(mean(dith) - mean(smooth))).toBeLessThan(0.04);
    // 左の端は全部 0、右の端は全部 1
    for (let y = 0; y < 16; y++) {
      expect(dith[y * 16]).toBe(0);
      expect(dith[y * 16 + 15]).toBe(1);
    }
    // 左から右へ、1 になる割合が増えていく（4 列ごとの合計）
    const colSum = (x0: number) => { let n = 0; for (let y = 0; y < 16; y++) for (let x = x0; x < x0 + 4; x++) n += dith[y * 16 + x]!; return n; };
    expect(colSum(0)).toBeLessThan(colSum(4));
    expect(colSum(4)).toBeLessThan(colSum(8));
    expect(colSum(8)).toBeLessThan(colSum(12));
  });
});

describe('色の混ぜ方（乗算済みアルファ）', () => {
  it('透明へのグラデーションで、RGB は始めの色のまま（黒ずまない）', () => {
    for (const t of [0.1, 0.25, 0.5, 0.9]) {
      const c = mixColors(RED, { ...RED, a: 0 }, t);
      expect([c.r, c.g, c.b]).toEqual([255, 0, 0]);
      expect(c.a).toBe(Math.round(255 * (1 - t)));
    }
    // 終わりが「本当の透明」（RGB が 0）でも、同じ
    const c = mixColors(RED, TRANSPARENT, 0.5);
    expect([c.r, c.g, c.b, c.a]).toEqual([255, 0, 0, 128]);
  });

  it('不透明どうしは、成分ごとの混ぜ合わせ。両端は元の色そのもの', () => {
    expect(mixColors(RED, BLUE, 0)).toEqual(RED);
    expect(mixColors(RED, BLUE, 1)).toEqual(BLUE);
    expect(mixColors(RED, BLUE, 0.5)).toEqual({ r: 128, g: 0, b: 128, a: 255 });
  });

  it('両方が透明なら、透明', () => {
    expect(mixColors(TRANSPARENT, TRANSPARENT, 0.5)).toEqual(TRANSPARENT);
  });
});

describe('renderGradient：重ね方', () => {
  const t4 = Float32Array.from([0, 0.5, 1, 1]);

  it('下の絵の上に重ねる（透明へのグラデーションは下が透ける）', () => {
    const px = fromTable(['bbbb']);
    renderGradient(px, t4, RED, { ...RED, a: 0 }, 100);
    expect(getPixel(px, 0, 0)).toEqual(RED);
    const mid = getPixel(px, 1, 0);
    // 半分の赤が、青の上に乗る：どちらの成分も 0 ではない
    expect(mid.r).toBeGreaterThan(100);
    expect(mid.b).toBeGreaterThan(100);
    expect(mid.a).toBe(255);
    // t = 1 は完全に透明なので、下の青のまま
    expect(getPixel(px, 2, 0)).toEqual(BLUE);
  });

  it('選択（mask）の外は変わらない', () => {
    const px = createPixels(4, 1);
    renderGradient(px, Float32Array.from([0, 0, 0, 0]), RED, BLUE, 100, Uint8Array.from([255, 255, 0, 0]));
    expect(toTable(px)).toEqual(['rr..']);
  });

  it('不透明度は、混ぜた色の濃さに掛かる', () => {
    const px = createPixels(1, 1);
    renderGradient(px, Float32Array.from([0]), RED, BLUE, 50);
    expect(getPixel(px, 0, 0)).toEqual({ r: 255, g: 0, b: 0, a: 128 });
  });

  it('lockAlpha：アルファは変えず、透明な画素には色をつけない（形の外が透明のまま）', () => {
    const px = fromTable(['#.#.']);
    setPixel(px, 2, 0, { r: 0, g: 0, b: 0, a: 100 });
    renderGradient(px, Float32Array.from([0, 0, 0, 0]), RED, BLUE, 100, null, true);
    expect(getPixel(px, 0, 0)).toEqual(RED);
    expect(getPixel(px, 1, 0).a).toBe(0);
    expect(getPixel(px, 2, 0)).toEqual({ r: 255, g: 0, b: 0, a: 100 });
    expect(getPixel(px, 3, 0).a).toBe(0);
  });

  it('lockAlpha で透明へ：色は始めの色へ寄ったまま黒ずまず、アルファは元のまま', () => {
    const px = fromTable(['####']);
    renderGradient(px, Float32Array.from([0, 0.5, 1, 1]), RED, { ...RED, a: 0 }, 100, null, true);
    expect(getPixel(px, 0, 0)).toEqual(RED);
    // 半分：黒と赤の中間（赤へ半分寄る）。黒ずみではなく、元の色との混ぜ合わせ
    expect(getPixel(px, 1, 0)).toEqual({ r: 128, g: 0, b: 0, a: 255 });
    expect(getPixel(px, 2, 0)).toEqual({ r: 0, g: 0, b: 0, a: 255 });
  });
});

describe('セッション：グラデーションのツール', () => {
  it('ツールの一覧に入っていて、Shift+G で選べる。G で塗りつぶしへ戻る', () => {
    expect(TOOL_IDS).toContain('gradient');
    const s = new PaintSession(16);
    s.key(key('G', { shift: true }));
    expect(s.tool).toBe('gradient');
    s.key(key('g'));
    expect(s.tool).toBe('fill');
  });

  it('ドラッグで塗り、離すと 1 手。前景色 → 背景色', () => {
    const s = fresh();
    s.pointerDown(P(0, 8));
    s.pointerMove(P(15, 8));
    expect(s.gradientGuide).toEqual({ a: { x: 0, y: 8 }, b: { x: 15, y: 8 } });
    expect(s.history.count).toBe(0);
    s.pointerUp(P(15, 8));
    expect(s.gradientGuide).toBeNull();
    expect(s.history.count).toBe(1);
    expect(getPixel(s.doc.pixels, 0, 3)).toEqual(RED);
    expect(getPixel(s.doc.pixels, 15, 3)).toEqual(BLUE);
    s.undo();
    expect(s.doc.pixels.data.every((v) => v === 0)).toBe(true);
    s.redo();
    expect(getPixel(s.doc.pixels, 15, 3)).toEqual(BLUE);
  });

  it('背景色が透明なら、前景色 → 透明（黒ずまない）。「前景色 → 透明」の設定でも同じ', () => {
    for (const end of ['secondary', 'transparent'] as const) {
      const s = fresh();
      s.setColor('secondary', TRANSPARENT);
      s.setSettings({ gradientEnd: end });
      s.pointerDown(P(0, 0));
      s.pointerUp(P(15, 0));
      for (let x = 0; x < 16; x++) {
        const c = getPixel(s.doc.pixels, x, 5);
        if (c.a > 0) expect([c.r, c.g, c.b]).toEqual([255, 0, 0]);
      }
      expect(getPixel(s.doc.pixels, 0, 5).a).toBe(255);
      expect(getPixel(s.doc.pixels, 15, 5).a).toBe(0);
    }
  });

  it('始点と終点が同じ（クリックだけ）なら、何も塗らず、履歴も作らない', () => {
    const s = fresh();
    s.pointerDown(P(4, 4));
    s.pointerUp(P(4, 4));
    expect(s.history.count).toBe(0);
    expect(s.doc.pixels.data.every((v) => v === 0)).toBe(true);
  });

  it('Esc でドラッグを取り消すと、絵は元のまま・履歴も作らない', () => {
    const s = fresh();
    s.pointerDown(P(0, 8));
    s.pointerMove(P(15, 8));
    expect(getPixel(s.doc.pixels, 0, 0).a).toBe(255);
    expect(s.escape()).toBe(true);
    expect(s.dragging).toBe(false);
    expect(s.gradientGuide).toBeNull();
    expect(s.history.count).toBe(0);
    expect(s.doc.pixels.data.every((v) => v === 0)).toBe(true);
  });

  it('Shift で 0°・45°・90° にそろう（始点のつまみの線がそろった点になる）', () => {
    const s = fresh();
    s.pointerDown(P(2, 2, { shift: true }));
    s.pointerMove(P(10, 3, { shift: true }));
    expect(s.gradientGuide?.b).toEqual({ x: 10, y: 2 });
    s.pointerMove(P(9, 8, { shift: true }));
    expect(s.gradientGuide?.b).toEqual({ x: 9, y: 9 });
    s.pointerUp(P(9, 8, { shift: true }));
  });

  it('右ボタンのドラッグは、前景色と背景色が逆になる', () => {
    const s = fresh();
    s.pointerDown(P(0, 0, { button: 2 }));
    s.pointerUp(P(15, 0, { button: 2 }));
    expect(getPixel(s.doc.pixels, 0, 0)).toEqual(BLUE);
    expect(getPixel(s.doc.pixels, 15, 0)).toEqual(RED);
  });

  it('選択があれば、その中だけ。外は変わらない', () => {
    const s = fresh();
    s.setTool('select');
    s.pointerDown(P(4, 4));
    s.pointerMove(P(9, 9));
    s.pointerUp(P(9, 9));
    s.setTool('gradient');
    s.pointerDown(P(0, 0));
    s.pointerUp(P(15, 15));
    expect(getPixel(s.doc.pixels, 5, 5).a).toBe(255);
    expect(getPixel(s.doc.pixels, 12, 12).a).toBe(0);
    expect(getPixel(s.doc.pixels, 2, 2).a).toBe(0);
  });

  it('透明部分を守る：形の外は透明のまま、形の中だけに色が付く（アルファは変わらない）', () => {
    const s = fresh();
    s.setColor('primary', COLORS['#']!);
    s.setTool('rect');
    s.setSettings({ shapeFill: 'fill' });
    s.pointerDown(P(4, 4));
    s.pointerUp(P(11, 11));
    s.setColor('primary', RED);
    s.setTool('gradient');
    s.toggleLockAlpha();
    s.pointerDown(P(0, 0));
    s.pointerUp(P(15, 0));
    expect(getPixel(s.doc.pixels, 2, 8).a).toBe(0);
    expect(getPixel(s.doc.pixels, 13, 8).a).toBe(0);
    const a = getPixel(s.doc.pixels, 5, 8);
    const b = getPixel(s.doc.pixels, 10, 8);
    expect(a.a).toBe(255);
    expect(b.a).toBe(255);
    expect(a.r).toBeGreaterThan(b.r);
    expect(b.b).toBeGreaterThan(a.b);
  });

  it('ディザ：2 色だけになる', () => {
    const s = fresh();
    s.setSettings({ gradientDither: true });
    s.pointerDown(P(0, 0));
    s.pointerUp(P(15, 0));
    const seen = new Set<string>();
    for (let i = 0; i < 256; i++) {
      const c = getPixel(s.doc.pixels, i % 16, Math.floor(i / 16));
      seen.add(`${c.r},${c.g},${c.b},${c.a}`);
    }
    expect([...seen].sort()).toEqual(['0,0,255,255', '255,0,0,255']);
  });

  it('円形は、始点を中心に広がる', () => {
    const s = fresh();
    s.setSettings({ gradientKind: 'radial' });
    s.pointerDown(P(8, 8));
    s.pointerUp(P(8, 12));
    expect(getPixel(s.doc.pixels, 8, 8)).toEqual(RED);
    expect(getPixel(s.doc.pixels, 0, 0)).toEqual(BLUE);
    expect(getPixel(s.doc.pixels, 8, 12)).toEqual(BLUE);
  });

  it('対称（ミラー）は、グラデーションには効かない', () => {
    const a = fresh();
    a.pointerDown(P(0, 0));
    a.pointerUp(P(7, 0));
    const b = fresh();
    b.setMirror('h');
    b.pointerDown(P(0, 0));
    b.pointerUp(P(7, 0));
    expect(rows(b)).toEqual(rows(a));
  });

  it('浮いた選択があるときは、先に確定されてから塗られる', () => {
    const s = fresh();
    s.setTool('select');
    s.pointerDown(P(2, 2));
    s.pointerMove(P(5, 5));
    s.pointerUp(P(5, 5));
    s.setTool('pencil');
    s.setTool('select');
    s.pointerDown(P(3, 3));
    s.pointerMove(P(8, 8));
    s.pointerUp(P(8, 8));
    s.setTool('gradient');
    expect(s.doc.floating).toBeNull();
  });

  it('履歴の取り消しとプレビュー：グラデーションのあとの Ctrl+Z で 1 手戻る', () => {
    const s = fresh();
    s.pointerDown(P(0, 0));
    s.pointerUp(P(15, 0));
    s.pointerDown(P(0, 0));
    s.pointerUp(P(0, 15));
    expect(s.history.count).toBe(2);
    s.key({ key: 'z', ctrl: true, shift: false, alt: false });
    expect(s.history.count).toBe(1);
  });
});

describe('キーボードのカーソルでも使える（押す・動かす・離す）', () => {
  const watch = (s: PaintSession) => {
    const seen = { v: s.cursor ? `${s.cursor.x},${s.cursor.y}` : '' };
    s.onChange = () => (seen.v = s.cursor ? `${s.cursor.x},${s.cursor.y}` : '');
    return () => expect(seen.v, '画面のカーソルと実際のカーソルが食い違っている').toBe(s.cursor ? `${s.cursor.x},${s.cursor.y}` : '');
  };

  it('Enter で始め、矢印で終点へ動かし、離すと 1 手。カーソルは出たまま', () => {
    const s = fresh();
    const same = watch(s);
    s.key(key('ArrowRight', { shift: false }));
    s.key({ key: 'ArrowLeft', ctrl: true, shift: true, alt: false });
    same();
    const start = { ...s.cursor! };
    s.key(key('Enter'));
    expect(s.dragging).toBe(true);
    expect(s.cursor).toEqual(start);
    same();
    s.key(key('ArrowRight', { shift: true }));
    s.key(key('ArrowRight', { shift: true }));
    expect(s.gradientGuide?.a).toEqual(start);
    expect(s.gradientGuide?.b.x).toBe(start.x + 8);
    same();
    s.keyUp('Enter');
    expect(s.dragging).toBe(false);
    expect(s.history.count).toBe(1);
    expect(s.cursor).not.toBeNull();
    same();
    expect(getPixel(s.doc.pixels, start.x, start.y)).toEqual(RED);
  });

  it('カーソルが出ていないときの Enter は、カーソルを出すだけ', () => {
    const s = fresh();
    s.key(key('Enter'));
    s.keyUp('Enter');
    expect(s.cursor).not.toBeNull();
    expect(s.history.count).toBe(0);
    expect(s.dragging).toBe(false);
  });

  it('途中で Esc：取り消して、カーソルは消える（ほかのドラッグと同じ）', () => {
    const s = fresh();
    const same = watch(s);
    s.key(key('Enter'));
    s.keyUp('Enter');
    s.key(key('Enter'));
    s.key(key('ArrowRight', { shift: true }));
    expect(s.escape()).toBe(true);
    expect(s.cursor).toBeNull();
    expect(s.history.count).toBe(0);
    same();
    expect(s.doc.pixels.data.every((v) => v === 0)).toBe(true);
  });

  it('描いている途中にマウスが押されたら、そこまでを確定する', () => {
    const s = fresh();
    s.key(key('Enter'));
    s.keyUp('Enter');
    s.key(key('Enter'));
    s.key(key('ArrowRight', { shift: true }));
    s.pointerDown(P(0, 0));
    s.pointerUp(P(0, 0));
    expect(s.history.count).toBeGreaterThanOrEqual(1);
    expect(s.dragging).toBe(false);
  });

  it('グラデーションの種類など、設定だけの変更は、カーソルにも履歴にも触らない', () => {
    const s = fresh();
    s.key(key('Enter'));
    const c = s.cursor;
    s.setSettings({ gradientKind: 'radial', gradientDither: true, gradientEnd: 'transparent' });
    expect(s.cursor).toEqual(c);
    expect(s.history.count).toBe(0);
  });
});

describe('キーボードで描くとき：離したあとの確定が、プレビューと一致する（Shift+矢印のあと）', () => {
  for (const tool of ['gradient', 'line', 'rect', 'ellipse'] as const) {
    it(`${tool}：カーソルを出す → Space → ↓ → Shift+→ → 離す。プレビューの画素と確定後の画素が同じ`, () => {
      const s = new PaintSession(16);
      s.setColor('primary', RED);
      s.setColor('secondary', BLUE);
      s.setTool(tool);
      s.key({ key: 'ArrowRight', ctrl: true, shift: false, alt: false });
      s.key(key(' '));
      s.key(key('ArrowDown'));
      s.key(key('ArrowRight', { shift: true }));
      const preview = [...s.displayPixels().data];
      expect(s.dragging).toBe(true);
      s.keyUp(' ');
      expect(s.dragging).toBe(false);
      expect([...s.doc.pixels.data]).toEqual(preview);
      expect(preview.some((v) => v !== 0)).toBe(true);
    });
  }

  it('ウィンドウが離れたとき（releaseKeyboard）も、プレビューのまま確定する', () => {
    const s = new PaintSession(16);
    s.setColor('primary', RED);
    s.setTool('line');
    s.key({ key: 'ArrowRight', ctrl: true, shift: false, alt: false });
    s.key(key(' '));
    s.key(key('ArrowDown'));
    s.key(key('ArrowRight', { shift: true }));
    const preview = [...s.displayPixels().data];
    s.releaseKeyboard();
    expect([...s.doc.pixels.data]).toEqual(preview);
  });
});
