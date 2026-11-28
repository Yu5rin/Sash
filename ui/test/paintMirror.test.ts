import { describe, expect, it } from 'vitest';
import { centerAxis, clampAxis, axisOnPixel, mirrorCoverage, mirrorMask, mirrorPoints, mirrorX, mirrorY, nextMirrorMode, type MirrorMode } from '../src/icon/paint/mirror';
import { floodFill, floodFillSeeds } from '../src/icon/paint/fill';
import { newCoverage } from '../src/icon/paint/stroke';
import { flatten, type CanvasSize } from '../src/icon/paint/doc';
import { getPixel } from '../src/icon/paint/pixels';
import { PaintSession, type PointerInfo } from '../src/icon/paint/session';
import { COLORS, fromTable, toTable } from './helpers/paintTable';

// 左右対称・上下対称（SPEC §26.2）。純粋関数（座標の折り返し・カバレッジ）と、セッションを通した動き。

const P = (x: number, y: number, o: Partial<PointerInfo> = {}): PointerInfo => ({ x, y, button: 0, shift: false, alt: false, ctrl: false, ...o });
function drag(s: PaintSession, pts: [number, number][], o: Partial<PointerInfo> = {}): void {
  s.pointerDown(P(pts[0]![0], pts[0]![1], o));
  for (const [x, y] of pts.slice(1)) s.pointerMove(P(x, y, o));
  const last = pts.at(-1)!;
  s.pointerUp(P(last[0], last[1], o));
}
const fresh = (size: CanvasSize = 16, mode: MirrorMode = 'h') => {
  const s = new PaintSession(size);
  s.setColor('primary', COLORS['r']!);
  s.setMirror(mode);
  return s;
};
const rows = (s: PaintSession, n = 16, w = 16) => toTable(flatten(s.doc)).slice(0, n).map((r) => r.slice(0, w));
const covOf = (size: number, cells: [number, number, number][]) => {
  const c = newCoverage(size);
  for (const [x, y, v] of cells) c[y * size + x] = v;
  return c;
};
const at = (c: Uint8Array, size: number, x: number, y: number) => c[y * size + x]!;

describe('座標の折り返しと、軸が画素の間か上か', () => {
  it('どの大きさでも、中央の軸は画素の間（偶数の幅）で、x → size−1−x に写る', () => {
    for (const size of [16, 32, 64]) {
      const a = centerAxis(size);
      expect(axisOnPixel(a.x2)).toBe(false);
      expect(mirrorX(0, a)).toBe(size - 1);
      expect(mirrorX(size - 1, a)).toBe(0);
      expect(mirrorX(size / 2 - 1, a)).toBe(size / 2);
      expect(mirrorY(3, a)).toBe(size - 4);
    }
  });
  it('奇数の幅の中央は画素の上を通り、その画素は自分自身に写る', () => {
    const a = centerAxis(15);
    expect(axisOnPixel(a.x2)).toBe(true);
    expect(mirrorX(7, a)).toBe(7);
    expect(mirrorX(0, a)).toBe(14);
  });
  it('0.5 動かした軸は、画素の真ん中を通り、その画素は自分自身に写る（外へ出る分は、折り返しで捨てられる）', () => {
    const a = { x2: 15, y2: 16 };
    expect(axisOnPixel(a.x2)).toBe(true);
    expect(mirrorX(7, a)).toBe(7);
    expect(mirrorX(3, a)).toBe(11);
    expect(mirrorX(15, a)).toBe(-1);
  });
  it('軸は絵の中に収め、0.5 刻みにそろえる', () => {
    expect(clampAxis({ x2: -5, y2: 999 }, 16)).toEqual({ x2: 1, y2: 31 });
    expect(clampAxis({ x2: 10.4, y2: 10.6 }, 16)).toEqual({ x2: 10, y2: 11 });
  });
  it('Y で、なし → 左右 → 上下 → 両方 → なし', () => {
    let m: MirrorMode = 'off';
    const seen: MirrorMode[] = [];
    for (let i = 0; i < 5; i++) {
      m = nextMirrorMode(m);
      seen.push(m);
    }
    expect(seen).toEqual(['h', 'v', 'both', 'off', 'h']);
  });
  it('点の写し：重なる点は 1 つにする', () => {
    const a = centerAxis(16);
    expect(mirrorPoints(2, 3, a, 'off')).toEqual([[2, 3]]);
    expect(mirrorPoints(2, 3, a, 'h')).toEqual([[2, 3], [13, 3]]);
    expect(mirrorPoints(2, 3, a, 'v')).toEqual([[2, 3], [2, 12]]);
    expect(mirrorPoints(2, 3, a, 'both')).toHaveLength(4);
    // 軸の上の点（奇数の軸）は、自分自身に写って 1 つのまま
    expect(mirrorPoints(7, 3, { x2: 15, y2: 16 }, 'h')).toEqual([[7, 3]]);
  });
});

describe('カバレッジの折り返し', () => {
  it('off は元の配列をそのまま返す（コピーしない）', () => {
    const c = covOf(16, [[1, 1, 255]]);
    expect(mirrorCoverage(c, 16, centerAxis(16), 'off')).toBe(c);
  });
  it('左右・上下・4 方向に写る（16・32・64）', () => {
    for (const size of [16, 32, 64]) {
      const a = centerAxis(size);
      const c = covOf(size, [[2, 3, 200]]);
      const h = mirrorCoverage(c, size, a, 'h');
      expect(at(h, size, 2, 3)).toBe(200);
      expect(at(h, size, size - 3, 3)).toBe(200);
      expect([...h].filter((v) => v > 0)).toHaveLength(2);
      const v = mirrorCoverage(c, size, a, 'v');
      expect(at(v, size, 2, size - 4)).toBe(200);
      expect([...v].filter((x) => x > 0)).toHaveLength(2);
      const b = mirrorCoverage(c, size, a, 'both');
      expect(at(b, size, size - 3, size - 4)).toBe(200);
      expect([...b].filter((x) => x > 0)).toHaveLength(4);
    }
  });
  it('元の配列は変えない', () => {
    const c = covOf(16, [[2, 3, 255]]);
    mirrorCoverage(c, 16, centerAxis(16), 'both');
    expect([...c].filter((v) => v > 0)).toHaveLength(1);
  });
  it('軸の上の画素は、二重に重ならず、濃くならない（最大値で合成する）', () => {
    const a = { x2: 15, y2: 16 };
    const c = covOf(16, [[7, 4, 128], [6, 4, 90]]);
    const h = mirrorCoverage(c, 16, a, 'h');
    expect(at(h, 16, 7, 4)).toBe(128);
    expect(at(h, 16, 8, 4)).toBe(90);
    // 反対側にもともとあった濃いほうが残る（足し算ではない）
    const both = mirrorCoverage(covOf(16, [[6, 4, 90], [9, 4, 200]]), 16, centerAxis(16), 'h');
    expect(at(both, 16, 6, 4)).toBe(200);
    expect(at(both, 16, 9, 4)).toBe(200);
  });
  it('絵の外へ出る写しは捨てる', () => {
    const a = { x2: 3, y2: 16 };
    const h = mirrorCoverage(covOf(16, [[5, 2, 255]]), 16, a, 'h');
    // x2 = 3 → x' = 2 − x。x = 5 は −3（外）
    expect([...h].filter((v) => v > 0)).toHaveLength(1);
  });
  it('マスク（塗りつぶしの範囲）も、和で折り返す', () => {
    const m = new Uint8Array(16 * 16);
    m[2 * 16 + 1] = 255;
    const out = mirrorMask(m, 16, centerAxis(16), 'h');
    expect(out[2 * 16 + 14]).toBe(255);
    expect(out[2 * 16 + 1]).toBe(255);
  });
});

const key = (k: string, o: { ctrl?: boolean; shift?: boolean; alt?: boolean; repeat?: boolean } = {}) => ({ key: k, ctrl: !!o.ctrl, shift: !!o.shift, alt: !!o.alt, repeat: o.repeat });

describe('セッション：描く道具に効く（1 回のストローク＝1 つの履歴）', () => {
  it('鉛筆：左右対称。履歴は 1 つで、元に戻すと両側とも消える', () => {
    const s = fresh(16, 'h');
    s.setTool('pencil');
    drag(s, [[2, 2], [4, 2]]);
    expect(rows(s, 3)[2]).toBe('..rrr......rrr..');
    expect(s.history.count).toBe(1);
    s.undo();
    expect(rows(s, 3)[2]).toBe('................');
  });
  it('鉛筆：上下対称・4 方向', () => {
    const v = fresh(16, 'v');
    v.setTool('pencil');
    drag(v, [[2, 1], [2, 1]]);
    expect(toTable(flatten(v.doc)).map((r) => r[2]).join('')).toBe('.r............r.');
    const b = fresh(16, 'both');
    b.setTool('pencil');
    drag(b, [[1, 1]]);
    expect(getPixel(b.doc.pixels, 14, 1).a).toBe(255);
    expect(getPixel(b.doc.pixels, 1, 14).a).toBe(255);
    expect(getPixel(b.doc.pixels, 14, 14).a).toBe(255);
    expect(b.history.count).toBe(1);
  });
  it('軸をまたぐ線でも、軸の上の画素が濃くならない（不透明度 50）', () => {
    const plain = fresh(16, 'off');
    plain.setTool('brush');
    plain.setSettings({ brushSize: 3, opacity: 50 });
    drag(plain, [[3, 5], [12, 5]]);
    const mir = fresh(16, 'h');
    mir.setTool('brush');
    mir.setSettings({ brushSize: 3, opacity: 50 });
    drag(mir, [[3, 5], [12, 5]]);
    // 軸（x = 8 の縁）をまたぐ画素 7・8 は、鏡なしと同じ濃さ
    expect(getPixel(mir.doc.pixels, 7, 5)).toEqual(getPixel(plain.doc.pixels, 7, 5));
    expect(getPixel(mir.doc.pixels, 8, 5)).toEqual(getPixel(plain.doc.pixels, 8, 5));
    expect(getPixel(mir.doc.pixels, 8, 5).a).toBe(128);
  });
  it('軸の上（画素の真ん中を通る軸）の画素も、二重に濃くならない', () => {
    const s = fresh(16, 'h');
    s.setMirrorAxis({ x2: 15 });
    s.setTool('brush');
    s.setSettings({ brushSize: 1, opacity: 50 });
    drag(s, [[7, 4], [7, 4]]);
    expect(getPixel(s.doc.pixels, 7, 4).a).toBe(128);
  });
  it('消しゴムも、反対側を消す', () => {
    const s = fresh(16, 'off');
    s.setTool('pencil');
    drag(s, [[0, 3], [15, 3]]);
    s.setMirror('h');
    s.setTool('eraser');
    drag(s, [[2, 3], [3, 3]]);
    expect(rows(s, 4)[3]).toBe('rr..rrrrrrrr..rr');
  });
  it('直線・四角形・楕円も効く', () => {
    const line = fresh(16, 'h');
    line.setTool('line');
    drag(line, [[1, 1], [4, 1]]);
    expect(rows(line, 2)[1]).toBe('.rrrr......rrrr.');
    expect(line.history.count).toBe(1);
    const rect = fresh(16, 'both');
    rect.setTool('rect');
    rect.setSettings({ shapeFill: 'fill' });
    drag(rect, [[1, 1], [3, 3]]);
    expect(rows(rect, 16).filter((r) => r.includes('r'))).toHaveLength(6);
    expect(getPixel(rect.doc.pixels, 14, 14).a).toBe(255);
    const ell = fresh(16, 'h');
    ell.setTool('ellipse');
    ell.setSettings({ shapeFill: 'fill' });
    drag(ell, [[0, 2], [4, 6]]);
    const half = rows(ell, 16).slice(2, 7);
    expect(half.map((r) => r.slice(0, 8))).toEqual(half.map((r) => [...r.slice(8)].reverse().join('')));
  });
  it('対称のとき、図形のドラッグの途中も 1 つのプレビューで、確定後も 1 つの履歴', () => {
    const s = fresh(16, 'both');
    s.setTool('rect');
    s.pointerDown(P(1, 1));
    s.pointerMove(P(3, 3));
    s.pointerMove(P(5, 5));
    s.pointerUp(P(5, 5));
    expect(s.history.count).toBe(1);
  });
  it('塗りつぶし：起点とその写しの範囲を、塗る前の絵で求めて 1 回で塗る', () => {
    const wall = Array.from({ length: 16 }, () => '.......rr.......');
    const s = new PaintSession(16, fromTable(wall));
    s.setColor('primary', COLORS['g']!);
    s.setTool('fill');
    s.setMirror('h');
    s.pointerDown(P(2, 2));
    s.pointerUp(P(2, 2));
    const r = rows(s, 3)[2]!;
    expect(r).toBe('ggggggg' + 'rr' + 'ggggggg');
    expect(s.history.count).toBe(1);
    // 鏡なしなら、起点の側だけ
    const plain = new PaintSession(16, fromTable(wall));
    plain.setColor('primary', COLORS['g']!);
    plain.setTool('fill');
    plain.pointerDown(P(2, 2));
    plain.pointerUp(P(2, 2));
    expect(rows(plain, 3)[2]).toBe('ggggggg' + 'rr' + '.......');
  });
  it('塗りつぶし：許容差があっても、左右が対称になる（順に塗って範囲が変わらない）', () => {
    const px = fromTable(['rwrw'.repeat(4), ...Array.from({ length: 15 }, () => '.'.repeat(16))]);
    const a = new PaintSession(16, px);
    a.setColor('primary', COLORS['b']!);
    a.setTool('fill');
    a.setSettings({ tolerance: 100, contiguous: true });
    a.setMirror('h');
    a.pointerDown(P(0, 0));
    a.pointerUp(P(0, 0));
    const row = rows(a, 1)[0]!;
    expect(row).toBe([...row].reverse().join(''));
  });
  it('塗りつぶしの起点が 2 つとも同じ領域なら、1 回分の結果と同じ', () => {
    const px = fromTable(Array.from({ length: 16 }, () => '.'.repeat(16)));
    const a = new PaintSession(16, px);
    a.setColor('primary', COLORS['g']!);
    a.setTool('fill');
    a.setMirror('both');
    a.pointerDown(P(3, 3));
    a.pointerUp(P(3, 3));
    expect(rows(a).every((r) => r === 'g'.repeat(16))).toBe(true);
    expect(floodFill(fromTable(Array.from({ length: 16 }, () => '.'.repeat(16))), 3, 3, COLORS['g']!, 0, true)).toBe(256);
    expect(floodFillSeeds(fromTable(Array.from({ length: 16 }, () => '.'.repeat(16))), [[3, 3], [12, 12], [3, 12], [12, 3]], COLORS['g']!, 0, true)).toBe(256);
  });
  it('選択範囲の外には書かない（選択との積）', () => {
    const s = fresh(16, 'h');
    // 左半分だけを選択
    const mask = new Uint8Array(256);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 8; x++) mask[y * 16 + x] = 255;
    s.doc.selection = mask;
    s.setTool('pencil');
    drag(s, [[2, 2], [4, 2]]);
    expect(rows(s, 3)[2]).toBe('..rrr...........');
  });
  it('［透明を守る］との積：透明な側には、写した分も色をつけない', () => {
    const px = fromTable(['bbbb............', ...Array.from({ length: 15 }, () => '.'.repeat(16))]);
    const s = new PaintSession(16, px);
    s.setColor('primary', COLORS['r']!);
    s.setSettings({ lockAlpha: true });
    s.setMirror('h');
    s.setTool('pencil');
    drag(s, [[0, 0], [15, 0]]);
    // 色のあった左の 4 画素だけが変わり、写した右側（透明）には何もつかない
    expect(rows(s, 1)[0]).toBe('rrrr............');
  });
  it('なめらかさ（縁のぼやけ）との組み合わせでも、左右が対称', () => {
    const s = fresh(16, 'h');
    s.setSettings({ smooth: 2, brushSize: 3 });
    s.setTool('brush');
    drag(s, [[2, 4], [5, 7]]);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 8; x++) expect(getPixel(s.doc.pixels, x, y)).toEqual(getPixel(s.doc.pixels, 15 - x, y));
  });
  it('対称なしのときの画素は、鏡を入れる前と同じ（なし→左右→なしで変わらない）', () => {
    const a = fresh(16, 'off');
    a.setTool('brush');
    drag(a, [[2, 4], [9, 7]]);
    const b = fresh(16, 'h');
    b.setMirror('off');
    b.setTool('brush');
    drag(b, [[2, 4], [9, 7]]);
    expect(rows(b)).toEqual(rows(a));
  });
});

describe('セッション：設定としての扱い', () => {
  it('対称の切り替えは、履歴を作らず、キーボードのカーソルにも触らない', () => {
    const s = fresh(16, 'off');
    s.key(key('ArrowRight'));
    const c = s.cursor;
    expect(c).not.toBeNull();
    s.key(key('y'));
    expect(s.mirror).toBe('h');
    expect(s.cursor).toEqual(c);
    s.setMirrorAxis({ x2: 14 });
    s.resetMirrorAxis();
    expect(s.cursor).toEqual(c);
    expect(s.history.count).toBe(0);
    s.key(key('y'));
    s.key(key('y'));
    s.key(key('y'));
    expect(s.mirror).toBe('off');
  });
  it('Y を押すたびに読み上げる', () => {
    const s = fresh(16, 'off');
    const said: string[] = [];
    s.onAnnounce = (m) => said.push(m);
    s.key(key('y'));
    expect(said.at(-1)).toContain('左右');
    s.key(key('y'));
    expect(said.at(-1)).toContain('上下');
  });
  it('Ctrl+Y は、これまでどおり、やり直し', () => {
    const s = fresh(16, 'off');
    s.setTool('pencil');
    drag(s, [[1, 1]]);
    s.undo();
    s.key(key('y', { ctrl: true }));
    expect(getPixel(s.doc.pixels, 1, 1).a).toBe(255);
    expect(s.mirror).toBe('off');
  });
  it('キャンバスの大きさを変えると、軸は新しい中央に戻る', () => {
    const s = fresh(16, 'h');
    s.setMirrorAxis({ x2: 10 });
    s.resizeCanvas(32, 'nearest');
    expect(s.mirrorAxis).toEqual(centerAxis(32));
  });
  it('キャンバスの大きさの変更を元に戻しても、やり直しても、軸は、そのときの大きさの中央になる', () => {
    const s = fresh(16, 'h');
    s.resizeCanvas(32, 'nearest');
    expect(s.mirrorAxis).toEqual(centerAxis(32));
    s.undo();
    expect(s.doc.size).toBe(16);
    expect(s.mirrorAxis).toEqual(centerAxis(16));
    s.redo();
    expect(s.doc.size).toBe(32);
    expect(s.mirrorAxis).toEqual(centerAxis(32));
    s.undo();
    // 戻した大きさで、左右対称が、その大きさの反対側に写る
    s.setTool('pencil');
    drag(s, [[0, 0]]);
    expect(getPixel(s.doc.pixels, 15, 0).a).toBe(255);
  });
  it('64 から 16 への変更を元に戻すと、軸は 64 の中央。動かしてあった軸も、大きさが変われば中央に戻る', () => {
    const s = fresh(64, 'both');
    s.setMirrorAxis({ x2: 50, y2: 20 });
    s.resizeCanvas(16, 'nearest');
    expect(s.mirrorAxis).toEqual(centerAxis(16));
    s.setMirrorAxis({ x2: 9 });
    s.undo();
    expect(s.doc.size).toBe(64);
    expect(s.mirrorAxis).toEqual(centerAxis(64));
    s.redo();
    expect(s.mirrorAxis).toEqual(centerAxis(16));
  });
  it('大きさが同じ元に戻す・やり直しでは、動かした軸はそのまま', () => {
    const s = fresh(16, 'h');
    s.setTool('pencil');
    drag(s, [[1, 1]]);
    s.setMirrorAxis({ x2: 10 });
    s.undo();
    s.redo();
    expect(s.mirrorAxis.x2).toBe(10);
  });
  it('キーボードのカーソルで描いても、対称が効く', () => {
    const s = fresh(16, 'h');
    s.setTool('pencil');
    s.key(key('ArrowRight'));
    s.key(key('ArrowRight'));
    // カーソルは (8, 8) → (9, 8)。Enter を押している間にカーソルを動かすと、線になる
    s.key(key('Enter'));
    s.key(key('ArrowRight'));
    s.keyUp('Enter');
    const row = rows(s, 9)[8]!;
    expect(row).toBe([...row].reverse().join(''));
    expect([...row].filter((c) => c === 'r').length).toBeGreaterThanOrEqual(4);
    expect(s.history.count).toBe(1);
  });
});
