import { describe, expect, it } from 'vitest';
import { Stabilizer, STABILIZER_LEVELS, STABILIZER_RADIUS, STABILIZER_WINDOW, normStabilizer, stabilizePath, type Pt, type StabilizerLevel } from '../src/icon/paint/stabilizer';
import { flatten } from '../src/icon/paint/doc';
import { PaintSession, type PointerInfo } from '../src/icon/paint/session';
import { COLORS, toTable } from './helpers/paintTable';

// 手ぶれ補正（SPEC §26.3）。点列の補正（純粋）と、セッションを通した動き。

/** x 方向に進みながら、y が ±amp でジグザグする点列（手の細かい揺れ）。 */
const zigzag = (n: number, amp: number, y = 10, step = 1): Pt[] => Array.from({ length: n }, (_, i) => ({ x: 2 + i * step, y: y + (i % 2 === 0 ? amp : -amp) }));

/** 点列の「ふらつき」：隣り合う点どうしの、進む向きが変わる大きさ（2 階差分の大きさの合計）。小さいほどなめらか。 */
const roughness = (pts: Pt[]) => {
  let r = 0;
  for (let i = 2; i < pts.length; i++) r += Math.hypot(pts[i]!.x - 2 * pts[i - 1]!.x + pts[i - 2]!.x, pts[i]!.y - 2 * pts[i - 1]!.y + pts[i - 2]!.y);
  return r;
};

/** 切り捨てた画素の列で、縦方向の向きが変わる回数。 */
const turns = (pts: Pt[]) => {
  const ys = pts.map((p) => Math.floor(p.y));
  let n = 0;
  let prev = 0;
  for (let i = 1; i < ys.length; i++) {
    const d = Math.sign(ys[i]! - ys[i - 1]!);
    if (d !== 0 && prev !== 0 && d !== prev) n++;
    if (d !== 0) prev = d;
  }
  return n;
};

describe('手ぶれ補正の点列', () => {
  it('なし（0）は、何もしない（入力と同じ）', () => {
    const pts = zigzag(12, 0.7);
    expect(stabilizePath(pts, 0)).toEqual(pts);
  });

  it('段階が上がるほど、軌跡が単調になめらかになる', () => {
    const pts = zigzag(40, 0.7);
    const r = STABILIZER_LEVELS.map((lv) => roughness(stabilizePath(pts, lv)));
    expect(r[1]!).toBeLessThan(r[0]!);
    expect(r[2]!).toBeLessThan(r[1]!);
    expect(r[3]!).toBeLessThan(r[2]!);
  });

  it('切り捨てた画素での、向きの変わる回数も、段階が上がるほど減る（強では、ジグザグがなくなる）', () => {
    const pts = zigzag(40, 0.9);
    const t = STABILIZER_LEVELS.map((lv) => turns(stabilizePath(pts, lv)));
    expect(t[0]!).toBeGreaterThan(t[1]!);
    expect(t[1]!).toBeGreaterThanOrEqual(t[2]!);
    expect(t[2]!).toBeGreaterThanOrEqual(t[3]!);
    expect(t[3]!).toBeLessThanOrEqual(1);
  });

  it('始点と終点は、入力のまま（終点まで必ず届く）', () => {
    for (const lv of STABILIZER_LEVELS) {
      const pts = zigzag(25, 0.8);
      const out = stabilizePath(pts, lv);
      expect(out).toHaveLength(pts.length);
      expect(out[0]).toEqual(pts[0]);
      expect(out.at(-1)).toEqual(pts.at(-1));
    }
  });

  it('1 点だけのストローク（クリック）は、その点のまま', () => {
    for (const lv of STABILIZER_LEVELS) expect(stabilizePath([{ x: 3.4, y: 5.6 }], lv)).toEqual([{ x: 3.4, y: 5.6 }]);
    expect(stabilizePath([], 2)).toEqual([]);
  });

  it('糸の半径の内側の動きは、筆先に伝わらない（弱：0.6 画素）', () => {
    const s = new Stabilizer(1);
    s.begin(5, 5);
    // 半径（0.6）の内側で何度動かしても、筆先は始点の近くのまま（平均を取っても、始点から 0.6 以上離れない）
    for (const [x, y] of [[5.4, 5], [4.7, 5.3], [5.2, 4.6], [5, 5.5]] as const) {
      const o = s.move(x, y);
      expect(Math.hypot(o.x - 5, o.y - 5)).toBeLessThanOrEqual(0.001);
    }
  });

  it('速い動き（大きな跳び）でも、半径だけ遅れて追いつき、終点では必ず届く', () => {
    const s = new Stabilizer(3);
    s.begin(0, 0);
    let o = { x: 0, y: 0 };
    for (let i = 1; i <= 6; i++) o = s.move(i * 10, 0);
    // 筆先は、ポインタ（60）から半径 2.4 の所まで来ていて、平均はそれより手前
    expect(o.x).toBeLessThan(60);
    expect(o.x).toBeGreaterThan(20);
    expect(s.end(61, 0)).toEqual({ x: 61, y: 0 });
  });

  it('まっすぐ動くときは、補正があっても、直線のまま（横にずれない）', () => {
    const out = stabilizePath(Array.from({ length: 20 }, (_, i) => ({ x: i, y: 7.25 })), 3);
    for (const p of out) expect(p.y).toBeCloseTo(7.25, 9);
    // 進む向きには、単調に増える
    for (let i = 1; i < out.length; i++) expect(out[i]!.x).toBeGreaterThanOrEqual(out[i - 1]!.x);
  });

  it('段階の値の表と、正規化', () => {
    expect(STABILIZER_RADIUS).toEqual({ 0: 0, 1: 0.6, 2: 1.2, 3: 2.4 });
    expect(STABILIZER_WINDOW).toEqual({ 0: 1, 1: 3, 2: 5, 3: 8 });
    expect(normStabilizer(undefined)).toBe(0);
    expect(normStabilizer(7)).toBe(3);
    expect(normStabilizer(-1)).toBe(0);
    expect(normStabilizer(1.6)).toBe(2);
    expect(normStabilizer(Number.NaN)).toBe(0);
  });
});

// ---- セッション ----
const P = (x: number, y: number, o: Partial<PointerInfo> = {}): PointerInfo => ({ x, y, button: 0, shift: false, alt: false, ctrl: false, fx: x + 0.5, fy: y + 0.5, ...o });
const fPt = (fx: number, fy: number, o: Partial<PointerInfo> = {}): PointerInfo => P(Math.floor(fx), Math.floor(fy), { fx, fy, ...o });

function strokeOf(level: StabilizerLevel, pts: Pt[], tool: 'pencil' | 'brush' | 'eraser' = 'pencil') {
  const s = new PaintSession(32);
  s.setColor('primary', COLORS['r']!);
  s.setSettings({ stabilizer: level });
  s.setTool(tool);
  s.pointerDown(fPt(pts[0]!.x, pts[0]!.y));
  for (const p of pts.slice(1, -1)) s.pointerMove(fPt(p.x, p.y));
  const last = pts.at(-1)!;
  s.pointerUp(fPt(last.x, last.y));
  return s;
}
const ys = (s: PaintSession) => toTable(flatten(s.doc)).map((r) => [...r].filter((c) => c === 'r').length);
/** 途中の列（始点・終点の近くを除く）が使っている行の数。揺れが大きいほど多い。 */
const middleRows = (s: PaintSession, from = 8, to = 18) => toTable(flatten(s.doc)).filter((r) => [...r.slice(from, to)].some((c) => c === 'r')).length;

describe('セッション：手ぶれ補正', () => {
  it('なし：小数の座標を読まず、従来と同じ画素（fx・fy があってもなくても同じ）', () => {
    const pts = zigzag(14, 0.9);
    const withF = strokeOf(0, pts);
    const raw = new PaintSession(32);
    raw.setColor('primary', COLORS['r']!);
    raw.setTool('pencil');
    raw.pointerDown({ x: Math.floor(pts[0]!.x), y: Math.floor(pts[0]!.y), button: 0, shift: false, alt: false, ctrl: false });
    for (const p of pts.slice(1, -1)) raw.pointerMove({ x: Math.floor(p.x), y: Math.floor(p.y), button: 0, shift: false, alt: false, ctrl: false });
    const l = pts.at(-1)!;
    raw.pointerUp({ x: Math.floor(l.x), y: Math.floor(l.y), button: 0, shift: false, alt: false, ctrl: false });
    expect(toTable(flatten(withF.doc))).toEqual(toTable(flatten(raw.doc)));
  });

  it('強：ジグザグにドラッグしても、なしより上下の行の幅が小さく、1 つの履歴', () => {
    const pts = zigzag(24, 0.9, 10.5);
    const off = strokeOf(0, pts);
    const strong = strokeOf(3, pts);
    expect(middleRows(off)).toBeGreaterThanOrEqual(3);
    expect(middleRows(strong)).toBeLessThan(middleRows(off));
    expect(middleRows(strong)).toBeLessThanOrEqual(2);
    expect(strong.history.count).toBe(1);
  });

  it('離した位置の画素まで、必ず線が届く（遅れたままにならない）', () => {
    for (const lv of [1, 2, 3] as const) {
      const pts: Pt[] = Array.from({ length: 12 }, (_, i) => ({ x: 2.5 + i * 2, y: 5.5 }));
      const s = strokeOf(lv, pts);
      const end = pts.at(-1)!;
      expect(toTable(flatten(s.doc))[Math.floor(end.y)]![Math.floor(end.x)]).toBe('r');
      expect(toTable(flatten(s.doc))[Math.floor(pts[0]!.y)]![Math.floor(pts[0]!.x)]).toBe('r');
    }
  });

  it('クリックだけ（1 点）は、1 画素を打つ', () => {
    const s = strokeOf(3, [{ x: 4.5, y: 4.5 }, { x: 4.5, y: 4.5 }]);
    expect(ys(s).reduce((a, b) => a + b, 0)).toBe(1);
  });

  it('消しゴムとブラシにも効く', () => {
    const pts = zigzag(24, 0.9, 10.5);
    const b0 = strokeOf(0, pts, 'brush');
    const b3 = strokeOf(3, pts, 'brush');
    expect(middleRows(b3)).toBeLessThan(middleRows(b0));
    const e = new PaintSession(32);
    e.setColor('primary', COLORS['r']!);
    e.setTool('pencil');
    e.pointerDown(P(0, 10));
    e.pointerMove(P(31, 10));
    e.pointerUp(P(31, 10));
    e.setSettings({ stabilizer: 3 });
    e.setTool('eraser');
    e.pointerDown(fPt(5.5, 10.5));
    e.pointerMove(fPt(15.5, 10.5));
    e.pointerUp(fPt(20.5, 10.5));
    expect(toTable(flatten(e.doc))[10]![20]).toBe('.');
    expect(toTable(flatten(e.doc))[10]![25]).toBe('r');
  });

  it('Shift+クリックの直線と、キーボードのカーソルには、補正をかけない', () => {
    const s = new PaintSession(32);
    s.setColor('primary', COLORS['r']!);
    s.setSettings({ stabilizer: 3 });
    s.setTool('pencil');
    s.pointerDown(fPt(2.5, 2.5));
    s.pointerUp(fPt(2.5, 2.5));
    s.pointerDown(fPt(12.5, 2.5, { shift: true }));
    s.pointerUp(fPt(12.5, 2.5, { shift: true }));
    expect(toTable(flatten(s.doc))[2]!.slice(0, 14)).toBe('..rrrrrrrrrrr.');
  });

  it('手ぶれ補正の切り替えは、履歴を作らず、キーボードのカーソルにも触らない', () => {
    const s = new PaintSession(16);
    s.key({ key: 'ArrowRight', ctrl: false, shift: false, alt: false });
    const c = s.cursor;
    s.setSettings({ stabilizer: 2 });
    expect(s.cursor).toEqual(c);
    expect(s.history.count).toBe(0);
  });

  it('対称との組み合わせ：補正した道筋が、左右に写る', () => {
    const s = new PaintSession(32);
    s.setColor('primary', COLORS['r']!);
    s.setSettings({ stabilizer: 2 });
    s.setMirror('h');
    s.setTool('pencil');
    const pts = zigzag(14, 0.9, 10.5);
    s.pointerDown(fPt(pts[0]!.x, pts[0]!.y));
    for (const p of pts.slice(1, -1)) s.pointerMove(fPt(p.x, p.y));
    s.pointerUp(fPt(pts.at(-1)!.x, pts.at(-1)!.y));
    const t = toTable(flatten(s.doc));
    for (const r of t) expect(r).toBe([...r].reverse().join(''));
    expect(s.history.count).toBe(1);
  });
});
