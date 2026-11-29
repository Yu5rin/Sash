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

  it('中身の下に重ねる：半透明の縁の中身は、その下に縁取りの色が透ける形で重なる（中身の画素は書き換わらない）', () => {
    const px = createPixels(3, 3);
    setPixel(px, 1, 1, { r: 255, g: 0, b: 0, a: 128 });
    const before = getPixel(px, 1, 1);
    outlineOp(1, 'corner', WHITE)(px, null);
    expect(getPixel(px, 1, 1)).toEqual(before);
    expect(getPixel(px, 0, 0)).toEqual(WHITE);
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

  it('透明な画素の上にだけ付き、下にある不透明な画素の色は変わらない', () => {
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

  it('履歴の上限：適用を重ねても 1 回 1 手で、上限（300 手）を超えない', () => {
    const s = fresh();
    for (let i = 0; i < 12; i++) s.applyEffect('縁取り', outlineOp(1, 'corner', i % 2 ? WHITE : BLACK));
    expect(s.history.count).toBeLessThanOrEqual(300);
    expect(s.history.count).toBeGreaterThan(1);
  });
});
