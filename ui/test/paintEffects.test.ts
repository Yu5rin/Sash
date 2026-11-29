// 縁取り・影（SPEC §27.3）：広げ方・形・ずれと不透明度・選択の外へのはみ出し・中身が変わらない・セッションのプレビューと適用。
import { describe, expect, it } from 'vitest';
import { dilateAlpha, outlineOp, shadowOp } from '../src/icon/paint/effects';
import { clonePixels, createPixels, getPixel, setPixel, equalPixels } from '../src/icon/paint/pixels';
import { PaintSession, type PointerInfo } from '../src/icon/paint/session';
import { COLORS, fromTable, maskTable, toTable } from './helpers/paintTable';

const WHITE = COLORS['w']!;
const BLACK = COLORS['#']!;
const RED = COLORS['r']!;
const P = (x: number, y: number, o: Partial<PointerInfo> = {}): PointerInfo => ({ x, y, button: 0, shift: false, alt: false, ctrl: false, ...o });
const key = (k: string, o: { shift?: boolean } = {}) => ({ key: k, ctrl: false, shift: !!o.shift, alt: false });
/** 7×7 の中央に黒い 1 画素。 */
const dot = () => fromTable(['.......', '.......', '.......', '...#...', '.......', '.......', '.......']);

describe('dilateAlpha：広げた範囲', () => {
  it('太さ 1：角まで（8 方向）は 3×3、丸（4 方向）は十字', () => {
    expect(maskTable(dilateAlpha(dot(), 1, 'corner'), 7).slice(1, 6)).toEqual(['.......', '..###..', '..###..', '..###..', '.......']);
    expect(maskTable(dilateAlpha(dot(), 1, 'round'), 7).slice(1, 6)).toEqual(['.......', '...#...', '..###..', '...#...', '.......']);
  });

  it('太さ 2：角まで 5×5、丸はひし形', () => {
    expect(maskTable(dilateAlpha(dot(), 2, 'corner'), 7).slice(1, 6)).toEqual(['.#####.', '.#####.', '.#####.', '.#####.', '.#####.']);
    expect(maskTable(dilateAlpha(dot(), 2, 'round'), 7)).toEqual(['.......', '...#...', '..###..', '.#####.', '..###..', '...#...', '.......']);
  });

  it('太さ 0 は中身そのもの。透明な画素だけの絵は何も広がらない', () => {
    expect(maskTable(dilateAlpha(dot(), 0, 'corner'), 7).join('').replace(/\./g, '')).toBe('#');
    expect(dilateAlpha(createPixels(4, 4), 2, 'corner').every((v) => v === 0)).toBe(true);
  });

  it('範囲（mask）があれば、その中の画素だけを元にする', () => {
    const px = fromTable(['#..#']);
    const m = Uint8Array.from([255, 0, 0, 0]);
    expect(maskTable(dilateAlpha(px, 1, 'corner', m), 4).join('')).toBe('##..');
  });

  it('絵の端では、外へ出た分を捨てる', () => {
    const px = fromTable(['#...']);
    expect(maskTable(dilateAlpha(px, 2, 'corner'), 4).join('')).toBe('###.');
  });
});

describe('outlineOp：縁取り', () => {
  it('中身の外側にだけ色が付く。中身の画素は変わらない', () => {
    const px = dot();
    outlineOp(1, 'corner', WHITE)(px, null);
    expect(toTable(px)).toEqual(['.......', '.......', '..www..', '..w#w..', '..www..', '.......', '.......']);
  });

  it('丸（4 方向）は上下左右だけ', () => {
    const px = dot();
    outlineOp(1, 'round', WHITE)(px, null);
    expect(toTable(px)).toEqual(['.......', '.......', '...w...', '..w#w..', '...w...', '.......', '.......']);
  });

  it('太さ 2 は 2 画素ぶん外へ付く', () => {
    const px = dot();
    outlineOp(2, 'corner', WHITE)(px, null);
    const t = toTable(px);
    expect(t[1]).toBe('.wwwww.');
    expect(t[3]).toBe('.ww#ww.');
  });

  it('半透明の画素の下にも縁取りが入る（透けた輪が残らない）。不透明な画素は変わらない', () => {
    const px = createPixels(5, 1);
    setPixel(px, 0, 0, RED);
    setPixel(px, 1, 0, RED);
    setPixel(px, 2, 0, { r: 255, g: 0, b: 0, a: 40 });
    outlineOp(1, 'corner', WHITE)(px, null);
    expect(getPixel(px, 0, 0)).toEqual(RED);
    expect(getPixel(px, 1, 0)).toEqual(RED);
    // 半透明の画素：下に白が入り、元の赤より白っぽく、アルファが増える（白の上に薄い赤が乗る）
    const c = getPixel(px, 2, 0);
    expect(c.a).toBe(255);
    expect(c.g).toBeGreaterThan(150);
    expect(c.r).toBe(255);
    expect(getPixel(px, 3, 0)).toEqual(WHITE);
    expect(getPixel(px, 4, 0).a).toBe(0);
  });

  describe('半透明の画素：内側は変えず、外に面した縁の下にだけ入る', () => {
    const half = { r: 255, g: 0, b: 0, a: 128 };
    const filled = (n: number, c: typeof half) => {
      const px = createPixels(n, n);
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) setPixel(px, x, y, c);
      return px;
    };

    it('(1) 一様に半透明の図形：中央の画素は変わらない。外に面した縁の画素の下には入る', () => {
      const px = createPixels(9, 9);
      for (let y = 2; y < 7; y++) for (let x = 2; x < 7; x++) setPixel(px, x, y, half);
      outlineOp(1, 'corner', WHITE)(px, null);
      expect(getPixel(px, 4, 4)).toEqual(half);
      expect(getPixel(px, 3, 3)).toEqual(half);
      // 縁（外に面している）は、下に白が入って不透明になる
      expect(getPixel(px, 2, 4).a).toBe(255);
      // 外側には白
      expect(getPixel(px, 1, 4)).toEqual(WHITE);
    });

    it('(1) 絵の全体が半透明（透明な画素がない）なら、何も変わらない', () => {
      const px = filled(5, half);
      const before = clonePixels(px);
      outlineOp(1, 'corner', WHITE)(px, null);
      expect(equalPixels(px, before)).toBe(true);
    });

    it('(2) 影を付けてから縁取り：影の内側（透明に面していない画素）は、不透明に埋まらない', () => {
      const px = createPixels(14, 14);
      for (let y = 3; y < 7; y++) for (let x = 3; x < 7; x++) setPixel(px, x, y, RED);
      shadowOp(3, 3, BLACK, 40, 0)(px, null);
      const shadow = { r: 0, g: 0, b: 0, a: 102 };
      expect(getPixel(px, 8, 8)).toEqual(shadow);
      outlineOp(1, 'corner', WHITE)(px, null);
      // 影のうち、赤と影に囲まれて透明に面していない画素は変わらない
      expect(getPixel(px, 7, 7)).toEqual(shadow);
      expect(getPixel(px, 8, 8)).toEqual(shadow);
      // 透明に面した影の縁は、下に縁取りが入る
      expect(getPixel(px, 9, 8).a).toBe(255);
      expect(getPixel(px, 4, 4)).toEqual(RED);
    });

    for (const shape of ['corner', 'round'] as const) {
      for (const width of [1, 2, 3]) {
        it(`太さ ${width}・${shape}：一様な半透明の図形は、外に面した 1 周より内側が変わらない`, () => {
          const px = createPixels(17, 17);
          for (let y = 4; y < 13; y++) for (let x = 4; x < 13; x++) setPixel(px, x, y, half);
          outlineOp(width, shape, WHITE)(px, null);
          for (let y = 5; y < 12; y++) for (let x = 5; x < 12; x++) expect(getPixel(px, x, y), `(${x},${y})`).toEqual(half);
          // 外に面した 1 周は、下に縁取りが入って不透明になる
          expect(getPixel(px, 4, 8).a).toBe(255);
          expect(getPixel(px, 8, 4).a).toBe(255);
        });
      }
    }

    it('(2) 厚い半透明の影（3×3 以上）の内側は、縁取りで不透明にならない', () => {
      const px = createPixels(12, 12);
      for (let y = 2; y < 9; y++) for (let x = 2; x < 9; x++) setPixel(px, x, y, { r: 0, g: 0, b: 0, a: 102 });
      outlineOp(1, 'corner', WHITE)(px, null);
      expect(getPixel(px, 5, 5)).toEqual({ r: 0, g: 0, b: 0, a: 102 });
      expect(getPixel(px, 3, 5)).toEqual({ r: 0, g: 0, b: 0, a: 102 });
      expect(getPixel(px, 2, 5).a).toBe(255);
    });

    it('形：斜めにだけ透明が接する半透明の画素は、角まで（8 方向）では下に入り、丸（4 方向）では変わらない', () => {
      const make = () => {
        const px = createPixels(3, 3);
        for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) if (x !== 2 || y !== 2) setPixel(px, x, y, half);
        return px;
      };
      const corner = make();
      outlineOp(1, 'corner', WHITE)(corner, null);
      expect(getPixel(corner, 1, 1).a).toBe(255);
      const round = make();
      outlineOp(1, 'round', WHITE)(round, null);
      expect(getPixel(round, 1, 1)).toEqual(half);
    });

    it('(3) 不透明な画素の隣の a=40 の縁：下に縁取りが入る（透けた輪が出ない）', () => {
      const px = createPixels(5, 1);
      setPixel(px, 0, 0, RED);
      setPixel(px, 1, 0, RED);
      setPixel(px, 2, 0, { r: 255, g: 0, b: 0, a: 40 });
      outlineOp(1, 'corner', WHITE)(px, null);
      const c = getPixel(px, 2, 0);
      expect(c.a).toBe(255);
      expect(c.g).toBeGreaterThan(150);
      expect(getPixel(px, 3, 0)).toEqual(WHITE);
    });

    it('(4) 不透明な画素は変わらない（透明に面していても）', () => {
      const px = dot();
      outlineOp(2, 'round', WHITE)(px, null);
      expect(getPixel(px, 3, 3)).toEqual(BLACK);
    });

    it('(5) アルファ 254・255・1 の境界：255 は変わらず、254 と 1 は外に面しているときだけ下に入り、内側では変わらない', () => {
      for (const a of [254, 1]) {
        const px = createPixels(7, 7);
        for (let y = 1; y < 6; y++) for (let x = 1; x < 6; x++) setPixel(px, x, y, { r: 255, g: 0, b: 0, a });
        outlineOp(1, 'corner', WHITE)(px, null);
        expect(getPixel(px, 3, 3).a, `内側 a=${a}`).toBe(a);
        expect(getPixel(px, 1, 3).a, `縁 a=${a}`).toBe(255);
      }
      const px = createPixels(7, 7);
      for (let y = 1; y < 6; y++) for (let x = 1; x < 6; x++) setPixel(px, x, y, RED);
      outlineOp(1, 'corner', WHITE)(px, null);
      expect(getPixel(px, 1, 3)).toEqual(RED);
    });
  });

  it('選択範囲の外にもはみ出して書く（範囲は元にする中身だけを決める）。範囲の外の中身は元にならない', () => {
    const px = fromTable(['#..#.']);
    // 左の 1 画素だけを元にする：その外側（右隣）に付く。右の黒い画素の周りには付かない
    outlineOp(1, 'corner', WHITE)(px, Uint8Array.from([255, 0, 0, 0, 0]));
    expect(toTable(px)).toEqual(['#w.#.']);
  });

  it('選択の外へはみ出した縁は、選択の外の何もない所に付く', () => {
    const px = createPixels(5, 1);
    setPixel(px, 2, 0, BLACK);
    outlineOp(1, 'corner', RED)(px, Uint8Array.from([0, 0, 255, 0, 0]));
    expect(toTable(px)).toEqual(['.r#r.']);
  });
});

describe('shadowOp：影', () => {
  it('ずれと不透明度：(1,1)・黒・40% なら、右下の 1 画素に alpha 102（255 × 0.4）が付く。中身は変わらない', () => {
    const px = dot();
    shadowOp(1, 1, BLACK, 40, 0)(px, null);
    expect(getPixel(px, 3, 3)).toEqual(BLACK);
    expect(getPixel(px, 4, 4)).toEqual({ r: 0, g: 0, b: 0, a: 102 });
    let count = 0;
    for (let i = 0; i < 49; i++) if (px.data[i * 4 + 3] !== 0) count++;
    expect(count).toBe(2);
  });

  it('負のずれは左上へ。ずれ 0 は中身の真下（見た目は変わらない）', () => {
    const a = dot();
    shadowOp(-2, -1, BLACK, 100, 0)(a, null);
    expect(getPixel(a, 1, 2)).toEqual(BLACK);
    const b = dot();
    const before = clonePixels(b);
    shadowOp(0, 0, BLACK, 100, 0)(b, null);
    expect(equalPixels(b, before)).toBe(true);
  });

  it('影の色と、色のアルファ（不透明度に掛かる）', () => {
    const px = dot();
    shadowOp(1, 1, { ...RED, a: 128 }, 50, 0)(px, null);
    const c = getPixel(px, 4, 4);
    expect([c.r, c.g, c.b]).toEqual([255, 0, 0]);
    expect(c.a).toBe(Math.round(255 * 0.5 * (128 / 255)));
  });

  it('ぼかし：影が広がり、濃さは薄くなる。合計の濃さは（端で切れない限り）ほぼ保たれる', () => {
    const sum = (px: ReturnType<typeof dot>) => { let s = 0; for (let i = 0; i < 49; i++) s += px.data[i * 4 + 3]!; return s; };
    const hard = dot();
    shadowOp(1, 1, BLACK, 100, 0)(hard, null);
    const soft = dot();
    shadowOp(1, 1, BLACK, 100, 1)(soft, null);
    expect(getPixel(soft, 4, 4).a).toBeLessThan(255);
    expect(getPixel(soft, 5, 4).a).toBeGreaterThan(0);
    expect(Math.abs(sum(soft) - sum(hard))).toBeLessThanOrEqual(255 * 0.1 + 12);
    // ぼかし 2 は、1 より遠くまで届く（影の付いた画素が増える）
    const softer = dot();
    shadowOp(1, 1, BLACK, 100, 2)(softer, null);
    const covered = (px: ReturnType<typeof dot>) => { let n = 0; for (let i = 0; i < 49; i++) if (px.data[i * 4 + 3] !== 0) n++; return n; };
    expect(covered(softer)).toBeGreaterThan(covered(soft));
    expect(covered(soft)).toBeGreaterThan(covered(hard));
  });

  it('ぼかしは箱型を 2 回：既知の入力の値（半径 1 で 9×9 の中央の 1 画素）', () => {
    const px = createPixels(9, 9);
    setPixel(px, 4, 4, BLACK);
    shadowOp(0, 0, BLACK, 100, 1)(px, null);
    // 1 次元の重みは [1,2,3,2,1]/9。2 次元は積。1 回だけなら (6,4) は 0 になる
    expect(getPixel(px, 5, 4).a).toBe(19);
    expect(getPixel(px, 6, 4).a).toBe(9);
    expect(getPixel(px, 5, 5).a).toBe(13);
    expect(getPixel(px, 6, 6).a).toBe(3);
    expect(getPixel(px, 7, 4).a).toBe(0);
  });

  it('選択範囲の外へはみ出して書く。範囲の外の中身は影の元にならない', () => {
    const px = fromTable(['#...#']);
    shadowOp(1, 0, BLACK, 100, 0)(px, Uint8Array.from([255, 0, 0, 0, 0]));
    // 左の黒の影だけが右隣に付く（右の黒は元にならない）。選択（0 番）の外の 1 番に書いている
    expect(toTable(px)).toEqual(['##..#']);
  });

  it('キャンバスの外へ出た影は捨てる（落ちない）', () => {
    const px = createPixels(3, 3);
    setPixel(px, 2, 2, BLACK);
    shadowOp(3, 3, BLACK, 100, 2)(px, null);
    expect(getPixel(px, 2, 2)).toEqual(BLACK);
    expect(px.data.length).toBe(36);
  });

  it('下にある不透明な画素の色は変わらない', () => {
    const px = fromTable(['#r']);
    shadowOp(1, 0, BLACK, 100, 0)(px, null);
    expect(toTable(px)).toEqual(['#r']);
  });
});

describe('セッション：プレビュー・適用・履歴', () => {
  const fresh = () => {
    const s = new PaintSession(16);
    s.setColor('primary', RED);
    s.setTool('rect');
    s.setSettings({ shapeFill: 'fill' });
    s.pointerDown(P(6, 6));
    s.pointerUp(P(9, 9));
    return s;
  };

  it('適用に成功したときは true', () => {
    const s = fresh();
    expect(s.applyEffect('縁取り', outlineOp(1, 'corner', WHITE))).toBe(true);
  });

  it('プレビューは見た目だけ。適用で 1 手になり、元に戻せる', () => {
    const s = fresh();
    const base = clonePixels(s.doc.pixels);
    s.setEffectPreview(outlineOp(1, 'corner', WHITE));
    expect(s.preview).not.toBeNull();
    expect(s.previewEffect).toBe(true);
    expect(equalPixels(s.doc.pixels, base)).toBe(true);
    expect(getPixel(s.displayPixels(), 5, 5)).toEqual(WHITE);
    expect(s.changed).toBe(true);
    const n = s.history.count;
    s.applyEffect('縁取り', outlineOp(1, 'corner', WHITE));
    expect(s.history.count).toBe(n + 1);
    expect(s.preview).toBeNull();
    expect(getPixel(s.doc.pixels, 5, 5)).toEqual(WHITE);
    s.undo();
    expect(equalPixels(s.doc.pixels, base)).toBe(true);
  });

  it('縁取りのあとに影：縁取りを含めた形に影が付く', () => {
    const s = fresh();
    s.applyEffect('縁取り', outlineOp(1, 'corner', WHITE));
    s.applyEffect('影', shadowOp(1, 1, BLACK, 100, 0));
    expect(getPixel(s.doc.pixels, 11, 11)).toEqual(BLACK);
    expect(getPixel(s.doc.pixels, 6, 6)).toEqual(RED);
  });

  it('Esc でプレビューを捨てる（絵も履歴も変わらない）', () => {
    const s = fresh();
    const n = s.history.count;
    s.setEffectPreview(shadowOp(1, 1, BLACK, 40, 0));
    expect(s.escape()).toBe(true);
    expect(s.preview).toBeNull();
    expect(s.previewEffect).toBe(false);
    expect(s.history.count).toBe(n);
  });

  it('描き始めるとプレビューを捨てる。捨てたことは通知される', () => {
    const s = fresh();
    let dropped = 0;
    s.onPreviewDropped = () => dropped++;
    s.setEffectPreview(outlineOp(1, 'corner', WHITE));
    s.setTool('pencil');
    s.pointerDown(P(0, 0));
    s.pointerUp(P(0, 0));
    expect(s.preview).toBeNull();
    expect(dropped).toBe(1);
  });

  it('元に戻す・やり直しもプレビューを捨てる', () => {
    const s = fresh();
    s.setEffectPreview(outlineOp(1, 'corner', WHITE));
    s.undo();
    expect(s.preview).toBeNull();
    s.redo();
    s.setEffectPreview(outlineOp(1, 'corner', WHITE));
    s.redo();
    expect(s.preview).toBeNull();
  });

  it('［完了］の確認：プレビュー中の縁取りは、commitPreview で適用される', () => {
    const s = fresh();
    s.setEffectPreview(outlineOp(1, 'corner', WHITE));
    s.commitPreview('縁取り・影');
    expect(getPixel(s.doc.pixels, 5, 5)).toEqual(WHITE);
    expect(s.preview).toBeNull();
    expect(s.previewEffect).toBe(false);
  });

  it('色の変更のプレビューと混ざらない：色の変更に替えると、縁取りのフラグは外れる', () => {
    const s = fresh();
    s.setEffectPreview(outlineOp(1, 'corner', WHITE));
    s.setPreview((px) => { px.data[0] = 1; });
    expect(s.previewEffect).toBe(false);
    s.setPreview(null);
    expect(s.preview).toBeNull();
  });

  it('透明部分を守るがオンでも、縁取り・影は効く（透明な所に足すのが目的なので、守らない）', () => {
    const s = fresh();
    s.toggleLockAlpha();
    s.applyEffect('縁取り', outlineOp(1, 'corner', WHITE));
    expect(getPixel(s.doc.pixels, 5, 5)).toEqual(WHITE);
    expect(s.settings.lockAlpha).toBe(true);
  });

  it('選択範囲があるとき：中身（選択の内側）を元に、選択の外にはみ出して付く', () => {
    const s = fresh();
    s.setTool('select');
    s.pointerDown(P(6, 6));
    s.pointerMove(P(9, 9));
    s.pointerUp(P(9, 9));
    s.applyEffect('影', shadowOp(3, 3, BLACK, 100, 0));
    expect(getPixel(s.doc.pixels, 12, 12)).toEqual(BLACK);
    expect(s.doc.selection).not.toBeNull();
  });

  it('浮いた選択は、プレビューを始めた時点で先に確定される（囲みで切れない）。確定は別の 1 手', () => {
    const s = fresh();
    s.setTool('select');
    s.pointerDown(P(6, 6));
    s.pointerMove(P(9, 9));
    s.pointerUp(P(9, 9));
    s.pointerDown(P(7, 7));
    s.pointerMove(P(8, 8));
    s.pointerUp(P(8, 8));
    expect(s.doc.floating).not.toBeNull();
    const n = s.history.count;
    s.setEffectPreview(shadowOp(3, 3, BLACK, 100, 0));
    expect(s.doc.floating).toBeNull();
    expect(s.history.count).toBe(n + 1);
    expect(s.preview).not.toBeNull();
    // 動かした位置の選択の外（右下）にも、影が見える
    const f = s.displayPixels();
    expect(f.data[(12 * 16 + 12) * 4 + 3]).toBeGreaterThan(0);
    s.commitPreview('影');
    expect(s.history.count).toBe(n + 2);
    s.undo();
    s.undo();
    expect(s.doc.floating).not.toBeNull();
  });

  describe('浮いた選択が全部絵の外：確定もせず、全体にも付けない', () => {
    const outside = () => {
      const s = fresh();
      s.setTool('select');
      s.pointerDown(P(6, 6));
      s.pointerMove(P(9, 9));
      s.pointerUp(P(9, 9));
      s.pointerDown(P(7, 7));
      s.pointerMove(P(40, 40));
      s.pointerUp(P(40, 40));
      expect(s.doc.floating).not.toBeNull();
      return s;
    };

    it('2 回目のプレビューも出さない（1 回目で確定されて全体が対象になることがない）', () => {
      const s = outside();
      const n = s.history.count;
      s.setEffectPreview(outlineOp(1, 'corner', WHITE));
      s.setEffectPreview(outlineOp(1, 'corner', WHITE));
      expect(s.preview).toBeNull();
      expect(s.doc.floating).not.toBeNull();
      expect(s.history.count).toBe(n);
    });

    it('［適用］を直接押しても、何も変えず、履歴も作らず、知らせる', () => {
      const s = outside();
      const n = s.history.count;
      const before = clonePixels(s.doc.pixels);
      const said: string[] = [];
      s.onAnnounce = (m) => said.push(m);
      expect(s.applyEffect('縁取り', outlineOp(1, 'corner', WHITE))).toBe(false);
      expect(s.applyEffect('影', shadowOp(1, 1, BLACK, 100, 0))).toBe(false);
      expect(equalPixels(s.doc.pixels, before)).toBe(true);
      expect(s.history.count).toBe(n);
      expect(s.doc.floating).not.toBeNull();
      expect(said.join('')).toContain('絵の外');
    });
  });

  it('適用が何も変えないとき（絵が空）は、履歴を作らない', () => {
    const s = new PaintSession(16);
    s.applyEffect('縁取り', outlineOp(1, 'corner', WHITE));
    expect(s.history.count).toBe(0);
  });

  it('キーボードのカーソルが出ているときの適用：カーソルは消える（履歴を作る操作と同じ）', () => {
    const s = fresh();
    s.key(key('ArrowRight', { shift: false }));
    expect(s.cursor).not.toBeNull();
    s.applyEffect('縁取り', outlineOp(1, 'corner', WHITE));
    expect(s.cursor).toBeNull();
  });

  it('浮いた選択があるときにプレビューを始めると、先に確定するので、カーソルは消え、履歴が 1 つ増える', () => {
    const s = fresh();
    s.setTool('select');
    s.pointerDown(P(6, 6));
    s.pointerMove(P(9, 9));
    s.pointerUp(P(9, 9));
    s.pointerDown(P(7, 7));
    s.pointerMove(P(8, 8));
    s.pointerUp(P(8, 8));
    expect(s.doc.floating).not.toBeNull();
    s.key({ key: 'ArrowRight', ctrl: true, shift: false, alt: false });
    expect(s.cursor).not.toBeNull();
    const n = s.history.count;
    s.setEffectPreview(outlineOp(1, 'corner', WHITE));
    expect(s.cursor).toBeNull();
    expect(s.history.count).toBe(n + 1);
    expect(s.doc.floating).toBeNull();
  });

  it('プレビューを出すだけでは、カーソルに触らない', () => {
    const s = fresh();
    s.key(key('ArrowRight', { shift: false }));
    const c = s.cursor;
    s.setEffectPreview(outlineOp(1, 'corner', WHITE));
    expect(s.cursor).toEqual(c);
  });

  it('履歴の上限（300 手）：超えると古い手が捨てられ、直近の 300 手は元に戻せる', () => {
    const s = fresh();
    // 毎回必ず絵が変わる加工（画素 (0,0) の赤を入れたり消したりする）
    const flip = (px: ReturnType<typeof dot>) => {
      const on = px.data[3] === 255;
      px.data.set(on ? [0, 0, 0, 0] : [255, 0, 0, 255], 0);
    };
    const base = s.history.count;
    for (let i = 0; i < 305; i++) s.applyEffect('反転', flip);
    expect(base + 305).toBeGreaterThan(300);
    expect(s.history.count).toBe(300);
    // 直近の手は戻せる（305 回＝奇数なので、いまは赤が付いていて、1 つ戻すと消える）
    expect(getPixel(s.doc.pixels, 0, 0).a).toBe(255);
    s.undo();
    expect(getPixel(s.doc.pixels, 0, 0).a).toBe(0);
    for (let i = 0; i < 299; i++) expect(s.undo()).toBe(true);
    expect(s.history.canUndo).toBe(false);
    expect(s.undo()).toBe(false);
  });

  it('選択の外の中身は、影・縁取りの元にならない（適用でも、選択の外には中身を置かない）', () => {
    const s = new PaintSession(16);
    s.setColor('primary', RED);
    s.setTool('rect');
    s.setSettings({ shapeFill: 'fill' });
    s.pointerDown(P(1, 1));
    s.pointerUp(P(2, 2));
    s.pointerDown(P(10, 10));
    s.pointerUp(P(11, 11));
    s.setTool('select');
    s.pointerDown(P(1, 1));
    s.pointerMove(P(2, 2));
    s.pointerUp(P(2, 2));
    s.applyEffect('影', shadowOp(0, 3, BLACK, 100, 0));
    // 選択の中身（左上）の影は付き、選択の外（右下）の中身の影は付かない
    expect(getPixel(s.doc.pixels, 1, 5).a).toBe(255);
    expect(getPixel(s.doc.pixels, 10, 14).a).toBe(0);
    s.applyEffect('縁取り', outlineOp(1, 'corner', WHITE));
    expect(getPixel(s.doc.pixels, 0, 0)).toEqual(WHITE);
    expect(getPixel(s.doc.pixels, 9, 9).a).toBe(0);
  });

  it('浮いた選択を全部キャンバスの外へ出したあとは、プレビューを出さず、知らせる（全体が対象にならない）', () => {
    const s = fresh();
    s.setTool('select');
    s.pointerDown(P(6, 6));
    s.pointerMove(P(9, 9));
    s.pointerUp(P(9, 9));
    s.pointerDown(P(7, 7));
    s.pointerMove(P(40, 40));
    s.pointerUp(P(40, 40));
    expect(s.doc.floating).not.toBeNull();
    const said: string[] = [];
    s.onAnnounce = (m) => said.push(m);
    s.setEffectPreview(outlineOp(1, 'corner', WHITE));
    expect(s.preview).toBeNull();
    expect(s.previewEffect).toBe(false);
    expect(said.join('')).toContain('絵の外');
  });
});
