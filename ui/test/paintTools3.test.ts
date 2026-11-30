// スタンプ・文字（SPEC §28）：置く・動かす・大きさ・回転・確定（元に戻すは 1 手）・Esc・キーボードのカーソルの遷移・
// ほかの操作との順番（プレビュー・選択・ツールの切り替えで確定する）・文字の打ち直しのまとめ・色の追従。
import { describe, expect, it } from 'vitest';
import { flatten } from '../src/icon/paint/doc';
import { createPixels, getPixel, setPixel, type Pixels } from '../src/icon/paint/pixels';
import type { GlyphMaker, Placed } from '../src/icon/paint/placed';
import { invertColorsMasked } from '../src/icon/paint/adjust';
import { History } from '../src/icon/paint/history';
import { PaintSession, type PointerInfo } from '../src/icon/paint/session';
import { COLORS, fromTable, toTable } from './helpers/paintTable';

const P = (x: number, y: number, o: Partial<PointerInfo> = {}): PointerInfo => ({ x, y, button: 0, shift: false, alt: false, ctrl: false, ...o });
const key = (k: string, o: { ctrl?: boolean; shift?: boolean; alt?: boolean; repeat?: boolean } = {}) => ({ key: k, ctrl: !!o.ctrl, shift: !!o.shift, alt: !!o.alt, repeat: o.repeat });

/** 文字の形の代わり：1 文字が横 3・縦 5 の黒い四角（文字の数だけ横に並ぶ）。空白だけなら null。 */
const fakeGlyph: GlyphMaker = ({ text }) => {
  if (text.trim() === '') return null;
  const w = Array.from(text).length * 3;
  const g = createPixels(w, 5);
  for (let y = 0; y < 5; y++) for (let x = 0; x < w; x++) setPixel(g, x, y, COLORS['#']!);
  return g;
};
/** 置いているスタンプのパラメータ。 */
const sp = (s: PaintSession) => (s.placed as Extract<Placed, { kind: 'stamp' }>).p;
/** 8×8 の元の絵：赤い四角。 */
const art = () => fromTable(Array(8).fill('rrrrrrrr'));

function fresh(size: 16 | 32 = 16) {
  const clock = { t: 0 };
  const s = new PaintSession(size, undefined, { now: () => clock.t });
  s.glyphMaker = fakeGlyph;
  s.setColor('primary', COLORS['b']!);
  return { s, clock };
}
const alphaCount = (px: Pixels): number => { let n = 0; for (let i = 3; i < px.data.length; i += 4) if (px.data[i]) n++; return n; };
const rowsOf = (px: Pixels, x0: number, y0: number, w: number, h: number): string[] => toTable(px).slice(y0, y0 + h).map((r) => r.slice(x0, x0 + w));

describe('スタンプを置く・直す・確定する', () => {
  it('置くと、置いているもの（placed）になる。画素にはまだ焼き込まない。既定は大きさ 55%・右下・すき間 1', () => {
    const { s } = fresh();
    expect(s.placeStamp(art(), 'gear')).toBe(true);
    expect(s.tool).toBe('stamp');
    expect(s.placed).toMatchObject({ kind: 'stamp', name: 'gear', p: { size: 9, x: 7, y: 7, gap: 1, angle: 0, tint: null } });
    expect(alphaCount(s.doc.pixels)).toBe(0);
    expect(alphaCount(flatten(s.doc))).toBeGreaterThan(0);
    expect(s.history.count).toBe(1);
  });

  it('空（透明）の絵は置けない：置いたと知らせず、断ったと知らせる', () => {
    const { s } = fresh();
    const said: string[] = [];
    s.onAnnounce = (m) => said.push(m);
    expect(s.placeStamp(createPixels(8, 8), 'empty')).toBe(false);
    expect(s.placed).toBeNull();
    expect(said.join('')).toContain('空');
    expect(said.join('')).not.toContain('置きました');
    expect(s.history.count).toBe(0);
  });

  it('ドラッグで動かす：1 回のドラッグが 1 手。枠の外を押すと確定する（続けて置かない）', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    const n = s.history.count;
    s.pointerDown(P(11, 11));
    s.pointerMove(P(9, 8));
    s.pointerMove(P(8, 6));
    s.pointerUp(P(8, 6));
    expect(s.placed!.p).toMatchObject({ x: 4, y: 2 });
    expect(s.history.count).toBe(n + 1);
    // 枠 (4,2)-(13,11) の外
    s.pointerDown(P(0, 15));
    s.pointerUp(P(0, 15));
    expect(s.placed).toBeNull();
    expect(getPixel(s.doc.pixels, 8, 6)).toEqual(COLORS['r']);
  });

  it('隅のつまみで大きさ（中心は動かない）。回転のつまみで回転（Shift で 15° 刻み。離す瞬間の Shift ではなく、動かしている間の最後の状態で確定する）', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    // 枠 (7,7)-(16,16)、中心 (11.5, 11.5)。左上の隅 (7,7) を (5,5) へ
    s.pointerDown(P(7, 7, { fx: 7, fy: 7, hr: 1 }));
    s.pointerMove(P(5, 5, { fx: 5, fy: 5 }));
    s.pointerUp(P(5, 5, { fx: 5, fy: 5 }));
    const p = sp(s);
    expect(p.size).toBe(Math.round(Math.hypot(6.5, 6.5) * Math.SQRT2));
    expect(p.x + p.size / 2).toBeCloseTo(11.5, 0);
    // 回転のつまみ（枠の上の辺の中央の外：中心から上へ size/2 + 2）
    const cx = p.x + p.size / 2;
    const cy = p.y + p.size / 2;
    const hy = cy - (p.size / 2 + 2);
    s.pointerDown(P(Math.floor(cx), Math.floor(hy), { fx: cx, fy: hy, hr: 1 }));
    // 右へ約 30°：Shift ありで 30° に揃う
    const rad = (28 * Math.PI) / 180;
    s.pointerMove(P(0, 0, { fx: cx + 10 * Math.sin(rad), fy: cy - 10 * Math.cos(rad), shift: true }));
    s.pointerUp(P(0, 0, { fx: cx + 10 * Math.sin(rad), fy: cy - 10 * Math.cos(rad), shift: false }));
    expect(sp(s).angle).toBe(30);
  });

  it('ドラッグを Esc で取り消すと、置いたままで、動かす前に戻る（確定しない）。続けての Esc で確定する', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    s.pointerDown(P(11, 11));
    s.pointerMove(P(3, 3));
    expect(s.placed!.p.x).toBe(-1);
    expect(s.escape()).toBe(true);
    expect(s.placed!.p).toMatchObject({ x: 7, y: 7 });
    expect(s.dragging).toBe(false);
    expect(s.escape()).toBe(true);
    expect(s.placed).toBeNull();
    expect(alphaCount(s.doc.pixels)).toBeGreaterThan(0);
  });

  it('確定（Enter）：置き始めてからの手（動かす・大きさ・回転）をまとめて 1 手にする。元に戻す 1 回で、置く前の絵に戻る。やり直すと、確定した絵', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    s.key(key('ArrowLeft'));
    s.key(key('['));
    s.key(key('.'));
    expect(s.history.count).toBe(4);
    expect(s.key(key('Enter'))).toBe(true);
    expect(s.placed).toBeNull();
    expect(s.history.count).toBe(1);
    const baked = [...s.doc.pixels.data];
    expect(alphaCount(s.doc.pixels)).toBeGreaterThan(0);
    s.undo();
    expect(s.placed).toBeNull();
    expect(alphaCount(s.doc.pixels)).toBe(0);
    expect(s.history.canUndo).toBe(false);
    s.redo();
    expect([...s.doc.pixels.data]).toEqual(baked);
    expect(s.placed).toBeNull();
  });

  it('確定する前の元に戻すは、置き方の変更を 1 手ずつ戻し、最後に置いたもの自体が消える', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    s.key(key('ArrowLeft'));
    expect(s.placed!.p.x).toBe(6);
    s.undo();
    expect(s.placed!.p.x).toBe(7);
    s.undo();
    expect(s.placed).toBeNull();
    s.redo();
    expect(s.placed).not.toBeNull();
    s.redo();
    expect(s.placed!.p.x).toBe(6);
  });

  it('すき間 1：確定すると、下の絵が 1 画素ぶん消えて、スタンプが重なる', () => {
    const { s } = fresh();
    s.setTool('pencil');
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(s.doc.pixels, x, y, COLORS['g']!);
    s.placeStamp(art(), 'a');
    s.setStampSize(4);
    const p = s.placed!.p;
    s.key(key('Enter'));
    expect(getPixel(s.doc.pixels, p.x, p.y)).toEqual(COLORS['r']);
    expect(getPixel(s.doc.pixels, p.x - 1, p.y).a).toBe(0);
    expect(getPixel(s.doc.pixels, p.x - 2, p.y)).toEqual(COLORS['g']);
  });

  it('選択範囲・対称・透明を守るは、置くスタンプには効かない（選択の外にも置ける）', () => {
    const { s } = fresh();
    s.setTool('select');
    s.pointerDown(P(0, 0));
    s.pointerMove(P(2, 2));
    s.pointerUp(P(2, 2));
    s.setMirror('h');
    s.setSettings({ lockAlpha: true });
    s.placeStamp(art(), 'a');
    s.key(key('Enter'));
    expect(getPixel(s.doc.pixels, 12, 12)).toEqual(COLORS['r']);
    // 左右対称の反対側（x の鏡像）には描かない
    expect(getPixel(s.doc.pixels, 3, 12).a).toBe(0);
  });

  it('絵の外にあるスタンプは、確定しても何も付かない：手を残さず、「確定しました」とは言わない', () => {
    const { s } = fresh();
    const said: string[] = [];
    s.onAnnounce = (m) => said.push(m);
    s.placeStamp(art(), 'a');
    s.pointerDown(P(11, 11));
    s.pointerMove(P(200, 200));
    s.pointerUp(P(200, 200));
    expect(s.placed!.p.x).toBeGreaterThanOrEqual(16);
    expect(s.placedNote).toContain('絵の外');
    said.length = 0;
    s.key(key('Enter'));
    expect(alphaCount(s.doc.pixels)).toBe(0);
    expect(s.history.count).toBe(0);
    expect(said.join('')).toContain('何も付きませんでした');
    expect(said.join('')).not.toContain('確定しました');
  });

  it('一部がはみ出すスタンプの確定：はみ出した分は切れ、中の分だけ付く（スタンプは、見える画素が 1 つもないときだけ注意する）', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    s.pointerDown(P(11, 11));
    s.pointerMove(P(16, 16));
    s.pointerUp(P(16, 16));
    expect(s.placedNote).toBeNull();
    // スタンプのはみ出しは、見える画素が 1 つもないときだけ注意する（文字は枠で partial も注意する）
    s.key(key('Enter'));
    expect(alphaCount(s.doc.pixels)).toBeGreaterThan(0);
    expect(alphaCount(s.doc.pixels)).toBeLessThan(81);
  });

  it('Delete で捨てる（1 手。元に戻せる）。Backspace も同じ', () => {
    for (const k of ['Delete', 'Backspace']) {
      const { s } = fresh();
      s.placeStamp(art(), 'a');
      expect(s.key(key(k))).toBe(true);
      expect(s.placed).toBeNull();
      expect(alphaCount(flatten(s.doc))).toBe(0);
      s.undo();
      expect(s.placed).not.toBeNull();
    }
  });

  it('キー：[ ] で大きさ（Shift で 4）、, . で 15°（Shift で 1°）。ペンの太さは変わらない', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    const size = sp(s).size;
    s.key(key(']'));
    expect(sp(s).size).toBe(size + 1);
    s.key(key('{'));
    expect(sp(s).size).toBe(size + 1 - 4);
    s.key(key('[', { shift: true }));
    expect(sp(s).size).toBe(size + 1 - 8);
    expect(s.settings.size).toBe(1);
    s.key(key('.'));
    expect(sp(s).angle).toBe(15);
    s.key(key(','));
    s.key(key(','));
    expect(sp(s).angle).toBe(-15);
    s.key(key('>'));
    expect(sp(s).angle).toBe(-14);
    s.key(key('.', { shift: true }));
    expect(sp(s).angle).toBe(-13);
  });

  it('矢印で 1 画素（Shift で 4）動かす。連続した矢印は 500ms 以内なら 1 手にまとまる', () => {
    const { s, clock } = fresh();
    s.placeStamp(art(), 'a');
    const n = s.history.count;
    s.key(key('ArrowLeft'));
    clock.t += 100;
    s.key(key('ArrowLeft'));
    clock.t += 100;
    s.key(key('ArrowUp', { shift: true }));
    // 向きが違っても、続けた動かし方は 1 手
    expect(s.history.count).toBe(n + 1);
    expect(s.placed!.p).toMatchObject({ x: 5, y: 3 });
    clock.t += 700;
    s.key(key('ArrowLeft'));
    expect(s.history.count).toBe(n + 2);
    // まとめた手を戻すと、動かす前（置いたとき）に戻る
    s.undo();
    expect(s.placed!.p).toMatchObject({ x: 5, y: 3 });
    s.undo();
    expect(s.placed!.p).toMatchObject({ x: 7, y: 7 });
  });

  it('色：［前景色にする］で単色になり、前景色を変えるとついてくる。透明にすると変わらない', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    s.setStampTint(s.primary);
    expect(sp(s).tint).toEqual(COLORS['b']);
    s.setColor('primary', COLORS['g']!);
    expect(sp(s).tint).toEqual(COLORS['g']);
    s.setColor('primary', COLORS['.']!);
    expect(sp(s).tint).toEqual(COLORS['g']);
    s.setStampTint(null);
    s.setColor('primary', COLORS['r']!);
    expect(sp(s).tint).toBeNull();
  });

  it('なめらかさの切り替えは、置いているもののなめらかさにも効く', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    expect(s.placed!.p.smooth).toBe(0);
    s.setSettings({ smooth: 2 });
    expect(s.placed!.p.smooth).toBe(2);
    s.setSettings({ opacity: 50 });
    expect(s.placed!.p.smooth).toBe(2);
  });

  it('［中央に］［右下に］と、大きさ・回転の数値は、範囲に収まる', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    s.alignStamp('center');
    expect(s.placed!.p).toMatchObject({ x: 4, y: 4 });
    s.alignStamp('bottomRight');
    expect(s.placed!.p).toMatchObject({ x: 7, y: 7 });
    s.setStampSize(999);
    expect(sp(s).size).toBe(32);
    s.setStampSize(0);
    expect(sp(s).size).toBe(2);
    s.setStampAngle(270);
    expect(sp(s).angle).toBe(-90);
  });

  it('浮いた選択があるときは、先にいっしょに確定する（浮いたままのものが、スタンプの下に残らない）', () => {
    const { s } = fresh();
    s.setTool('pencil');
    s.pointerDown(P(1, 1));
    s.pointerUp(P(1, 1));
    s.setTool('select');
    s.pointerDown(P(0, 0));
    s.pointerMove(P(3, 3));
    s.pointerUp(P(3, 3));
    s.pointerDown(P(1, 1));
    s.pointerMove(P(2, 2));
    s.pointerUp(P(2, 2));
    expect(s.doc.floating).not.toBeNull();
    s.placeStamp(art(), 'a');
    expect(s.doc.floating).toBeNull();
    s.undo();
    expect(s.doc.floating).not.toBeNull();
    expect(s.placed).toBeNull();
  });
});

describe('スタンプのツール', () => {
  it('選んでいないときにツールを選ぶと、選ぶ画面を開く（onNeedStamp）。選んだあとは開かない', () => {
    const { s } = fresh();
    const asked: string[] = [];
    s.onNeedStamp = (src) => asked.push(src);
    s.setTool('stamp');
    expect(asked).toEqual(['icons']);
    // 選ばないまま S をもう一度
    s.key(key('s'));
    expect(asked).toEqual(['icons', 'icons']);
    s.placeStamp(art(), 'a');
    s.key(key('Enter'));
    s.setTool('pencil');
    s.setTool('stamp');
    expect(asked).toHaveLength(2);
  });

  it('S・T キーでツールが替わる', () => {
    const { s } = fresh();
    s.key(key('t'));
    expect(s.tool).toBe('text');
    s.key(key('s'));
    expect(s.tool).toBe('stamp');
  });

  it('直前のスタンプがあれば、キャンバスを押すと、押した位置に中心を置いて同じものを置く', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    s.key(key('Enter'));
    s.pointerDown(P(4, 4));
    s.pointerUp(P(4, 4));
    expect(s.placed).toMatchObject({ kind: 'stamp', p: { size: 9 } });
    // 中心が (4.5, 4.5)：左上は round(4.5 − 4.5) = 0
    expect(s.placed!.p).toMatchObject({ x: 0, y: 0 });
  });

  it('何も選んでいないときにキャンバスを押すと、選ぶ画面を開く（置いたと知らせない）', () => {
    const { s } = fresh();
    const asked: string[] = [];
    s.onNeedStamp = (src) => asked.push(src);
    s.setTool('stamp');
    asked.length = 0;
    s.pointerDown(P(4, 4));
    s.pointerUp(P(4, 4));
    expect(asked).toEqual(['icons']);
    expect(s.placed).toBeNull();
  });
});

describe('文字', () => {
  const typed = (s: PaintSession, x: number, y: number, str: string) => {
    s.startText(x, y);
    s.editText({ text: str });
  };

  it('置くと入力待ちの文字になり、打つと形ができる。確定すると画素になる（色は前景色）', () => {
    const { s } = fresh();
    s.startText(2, 3);
    expect(s.placed).toMatchObject({ kind: 'text', glyph: null, p: { x: 2, y: 3, text: '', color: COLORS['b'] } });
    s.editText({ text: 'ab' });
    expect(s.placed!.kind === 'text' && s.placed!.glyph).toMatchObject({ width: 6, height: 5 });
    s.key(key('Enter'));
    expect(s.placed).toBeNull();
    expect(rowsOf(s.doc.pixels, 2, 3, 7, 5)).toEqual(['bbbbbb.', 'bbbbbb.', 'bbbbbb.', 'bbbbbb.', 'bbbbbb.']);
    expect(s.history.count).toBe(1);
  });

  it('空の文字を確定（Enter・Esc）しても、何も付かず、手を残さず、「確定しました」とは言わない', () => {
    for (const how of ['Enter', 'Escape'] as const) {
      const { s } = fresh();
      const said: string[] = [];
      s.onAnnounce = (m) => said.push(m);
      s.startText(2, 3);
      said.length = 0;
      if (how === 'Enter') s.key(key('Enter'));
      else s.escape();
      expect(s.placed).toBeNull();
      expect(s.history.count).toBe(0);
      expect(said.join('')).not.toContain('確定しました');
      expect(said.join('')).toContain('入っていない');
    }
  });

  it('空白だけの文字も空として捨てる。空の文字を置いているだけでは、閉じる確認の対象（changed）にならない', () => {
    const { s } = fresh();
    s.startText(2, 3);
    expect(s.changed).toBe(false);
    s.editText({ text: '   ' });
    expect(s.changed).toBe(false);
    s.editText({ text: 'a' });
    expect(s.changed).toBe(true);
  });

  it('打ち直しは、500ms 以内なら 1 手にまとまる。間があけば別の手', () => {
    const { s, clock } = fresh();
    s.startText(2, 3);
    const n = s.history.count;
    s.editText({ text: 'a' });
    clock.t += 100;
    s.editText({ text: 'ab' });
    clock.t += 100;
    s.editText({ text: 'abc' });
    expect(s.history.count).toBe(n + 1);
    clock.t += 800;
    s.editText({ text: 'abcd' });
    expect(s.history.count).toBe(n + 2);
    // まとめた手を 1 回戻すと、まとめる前（置いただけ）の状態
    s.undo();
    s.undo();
    expect(s.placed).toMatchObject({ kind: 'text', p: { text: '' } });
  });

  it('文字・フォント・大きさ・太字が変わったときだけ、形を作り直す。色・縁取りでは同じ形を使う', () => {
    const { s } = fresh();
    let made = 0;
    s.glyphMaker = (spec) => { made++; return fakeGlyph(spec); };
    typed(s, 2, 3, 'ab');
    expect(made).toBe(1);
    s.editText({ color: COLORS['r']! });
    s.editText({ outlineWidth: 1 });
    s.editText({ gap: 1 });
    expect(made).toBe(1);
    s.editText({ px: 10 });
    expect(made).toBe(2);
    s.editText({ bold: true });
    expect(made).toBe(3);
    s.editText({ font: 'X' });
    expect(made).toBe(4);
    s.editText({ text: 'abc' });
    expect(made).toBe(5);
  });

  it('文字は 32 文字まで。大きさは 6〜キャンバスの大きさ', () => {
    const { s } = fresh();
    typed(s, 0, 0, 'あ'.repeat(40));
    expect(Array.from(s.placed!.kind === 'text' ? s.placed!.p.text : '')).toHaveLength(32);
    s.editText({ px: 2 });
    expect(s.placed!.kind === 'text' && s.placed!.p.px).toBe(6);
    s.editText({ px: 99 });
    expect(s.placed!.kind === 'text' && s.placed!.p.px).toBe(16);
  });

  it('縁取り・すき間・色は、置いている文字に効き、次の文字の既定にもなる', () => {
    const { s } = fresh();
    typed(s, 4, 4, 'a');
    s.editText({ outlineWidth: 1, outlineColor: COLORS['w']! });
    s.setPlacedGap(1);
    s.key(key('Enter'));
    expect(getPixel(s.doc.pixels, 3, 3)).toEqual(COLORS['w']);
    s.startText(0, 0);
    expect(s.placed).toMatchObject({ p: { outline: { width: 1 }, gap: 1 } });
  });

  it('前景色を変えると、置いている文字の色もついてくる（透明にしたときは変えない）', () => {
    const { s } = fresh();
    typed(s, 2, 3, 'a');
    s.setColor('primary', COLORS['r']!);
    expect(s.placed!.kind === 'text' && s.placed!.p.color).toEqual(COLORS['r']);
    s.setColor('primary', COLORS['.']!);
    expect(s.placed!.kind === 'text' && s.placed!.p.color).toEqual(COLORS['r']);
    s.swapColors();
    expect(s.placed!.kind === 'text' && s.placed!.p.color).toEqual(COLORS['r']);
  });

  it('文字の上を押して動かせる。外を押すと確定して、そこから新しい文字を始める', () => {
    const { s } = fresh();
    typed(s, 2, 3, 'ab');
    s.pointerDown(P(3, 4));
    s.pointerMove(P(5, 6));
    s.pointerUp(P(5, 6));
    expect(s.placed!.p).toMatchObject({ x: 4, y: 5 });
    s.pointerDown(P(14, 14));
    s.pointerUp(P(14, 14));
    expect(alphaCount(s.doc.pixels)).toBe(30);
    expect(s.placed).toMatchObject({ kind: 'text', p: { x: 14, y: 14, text: '' } });
  });

  it('絵からはみ出す文字：一部ははみ出しの注意、全部外なら、確定しても何も付かない', () => {
    const { s } = fresh();
    typed(s, 14, 4, 'ab');
    expect(s.placedNote).toContain('はみ出した');
    s.key(key('Enter'));
    expect(alphaCount(s.doc.pixels)).toBe(10);
    const t = fresh().s;
    typed(t, 4, 4, 'a');
    t.nudgePlaced(100, 0);
    expect(t.placedNote).toContain('絵の外');
  });

  it('文字を Delete で捨てる。元に戻すと、文字が戻る', () => {
    const { s } = fresh();
    typed(s, 2, 3, 'a');
    s.key(key('Delete'));
    expect(s.placed).toBeNull();
    s.undo();
    expect(s.placed).toMatchObject({ kind: 'text', p: { text: 'a' } });
  });

  it('文字の形が作れないとき（glyphMaker が null）は、何も付かない', () => {
    const { s } = fresh();
    s.glyphMaker = () => null;
    s.startText(2, 3);
    s.editText({ text: 'a' });
    s.key(key('Enter'));
    expect(alphaCount(s.doc.pixels)).toBe(0);
    expect(s.history.count).toBe(0);
  });
});

describe('ほかの操作との順番', () => {
  it('ツールを替えると確定する（スタンプ → 鉛筆）', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    s.setTool('pencil');
    expect(s.placed).toBeNull();
    expect(alphaCount(s.doc.pixels)).toBeGreaterThan(0);
    expect(s.history.count).toBe(1);
  });

  it('色の変更のプレビューを出す前に確定する：確定がプレビューを捨てないので、プレビューは残る', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    const op = invertColorsMasked;
    s.setPreview(op);
    expect(s.placed).toBeNull();
    expect(s.preview).toBe(op);
    expect(alphaCount(s.doc.pixels)).toBeGreaterThan(0);
  });

  it('縁取り・影のプレビューも、先に確定する', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    s.setEffectPreview(() => undefined);
    expect(s.placed).toBeNull();
    expect(s.preview).not.toBeNull();
    expect(s.previewEffect).toBe(true);
  });

  it('絵を書き換える操作（すべて選択・反転・色の変更・貼り付け・キャンバスの大きさ）は、先に確定する', () => {
    const ops: ((s: PaintSession) => void)[] = [
      (s) => s.selectAllPixels(),
      (s) => s.transform('flipH'),
      (s) => s.applyColor('色', invertColorsMasked),
      (s) => s.pastePixels(art()),
      (s) => s.resizeCanvas(32, 'nearest'),
      (s) => s.trimMargins(),
    ];
    for (const op of ops) {
      const { s } = fresh();
      s.placeStamp(art(), 'a');
      op(s);
      expect(s.placed).toBeNull();
      expect(alphaCount(s.doc.pixels) + (s.doc.floating ? 1 : 0)).toBeGreaterThan(0);
    }
  });

  it('コピーも、先に確定する（置いているものも入る）', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    s.copy();
    expect(s.placed).toBeNull();
    expect(alphaCount(s.clipboard!)).toBeGreaterThan(0);
  });

  it('Esc の順番：プレビュー → ドラッグの取り消し → 置いているものの確定 → 浮いた選択の確定 → 選択の解除', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    expect(s.escape()).toBe(true);
    expect(s.placed).toBeNull();
    expect(s.escape()).toBe(false);
  });

  it('［完了］の前の確定は、確定の 1 手（commitPlaced）。置いているものがなければ何もしない', () => {
    const { s } = fresh();
    expect(s.commitPlaced()).toBe(false);
    s.placeStamp(art(), 'a');
    expect(s.commitPlaced()).toBe(true);
    expect(s.commitPlaced()).toBe(false);
  });

  it('見た目が開いたときと同じでも、置いている（中身のある）ものは「変わった」と数える', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    s.pointerDown(P(11, 11));
    s.pointerMove(P(200, 200));
    s.pointerUp(P(200, 200));
    expect(alphaCount(flatten(s.doc))).toBe(0);
    expect(s.changed).toBe(true);
  });

  it('履歴の大きさ：置いている手は、絵の分も数える。300 手の上限は変わらない', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    const before = s.history.bytes;
    s.key(key('ArrowLeft'));
    expect(s.history.bytes).toBeGreaterThan(before);
    s.key(key('Enter'));
    // 確定で 1 手にまとまり、置いている間の手の分は残らない
    expect(s.history.count).toBe(1);
  });
});

describe('キーボードのカーソルの状態（session.cursor）の遷移：置いているもの', () => {
  const watch = (s: PaintSession) => {
    const seen = { v: s.cursor ? `${s.cursor.x},${s.cursor.y}` : '' };
    s.onChange = () => (seen.v = s.cursor ? `${s.cursor.x},${s.cursor.y}` : '');
    return () => {
      const now = s.cursor ? `${s.cursor.x},${s.cursor.y}` : '';
      expect(seen.v, '画面のカーソルと実際のカーソルが食い違っている').toBe(now);
    };
  };

  it('スタンプを置く・矢印で動かす・確定する：カーソルは null（矢印で出さない）。Ctrl＋矢印のときだけ出る', () => {
    const { s } = fresh();
    const same = watch(s);
    s.key(key('ArrowRight', { ctrl: true }));
    expect(s.cursor).not.toBeNull();
    same();
    s.placeStamp(art(), 'a');
    expect(s.cursor).toBeNull();
    same();
    s.key(key('ArrowLeft'));
    expect(s.cursor).toBeNull();
    expect(s.placed!.p.x).toBe(6);
    same();
    s.key(key('ArrowRight', { ctrl: true }));
    expect(s.cursor).not.toBeNull();
    same();
    // カーソルが出ているときの矢印も、置いているものを動かし、カーソルは消える
    s.key(key('ArrowLeft'));
    expect(s.cursor).toBeNull();
    same();
    s.key(key('Enter'));
    expect(s.placed).toBeNull();
    expect(s.cursor).toBeNull();
    same();
  });

  it('文字の入力を始める（キーボードのカーソルの位置で Enter）：カーソルは null', () => {
    const { s } = fresh();
    const same = watch(s);
    s.setTool('text');
    s.key(key('Enter'));
    expect(s.cursor).not.toBeNull();
    same();
    s.key(key('Enter'));
    s.keyUp('Enter');
    expect(s.placed).toMatchObject({ kind: 'text' });
    expect(s.cursor).toBeNull();
    same();
    s.escape();
    expect(s.cursor).toBeNull();
    same();
  });

  it('元に戻す・やり直し・Delete・ツールの切り替え・処理した Esc でも、カーソルは null', () => {
    const { s } = fresh();
    const same = watch(s);
    s.placeStamp(art(), 'a');
    for (const f of [() => s.undo(), () => s.redo(), () => s.key(key('Delete')), () => s.undo(), () => s.setTool('pencil')]) {
      s.key(key('ArrowRight', { ctrl: true }));
      f();
      expect(s.cursor).toBeNull();
      same();
    }
  });

  it('置いているものに設定だけを変えるもの（色・大きさの数値）は、カーソルに触らない…が、置いているものを直す手は null にする', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    s.key(key('ArrowRight', { ctrl: true }));
    s.setSettings({ opacity: 50 });
    expect(s.cursor).not.toBeNull();
    s.setStampSize(5);
    expect(s.cursor).toBeNull();
  });

  it('何も処理しなかった Esc は、カーソルに触らない', () => {
    const { s } = fresh();
    s.key(key('ArrowRight', { ctrl: true }));
    expect(s.escape()).toBe(false);
    expect(s.cursor).not.toBeNull();
  });
});

describe('履歴：置き始めからの手をまとめる（History.findFirst・replaceFrom）', () => {
  const h = () => {
    const hist = new History<string>((s) => s.length);
    for (const l of ['a', 'b', 'c', 'd']) hist.push({ label: l, before: l, after: l + l });
    return hist;
  };
  it('findFirst：条件に合ういちばん古い手。なければ null', () => {
    const hist = h();
    expect(hist.findFirst((e) => e.label >= 'c')?.label).toBe('c');
    expect(hist.findFirst(() => false)).toBeNull();
  });
  it('replaceFrom：その手以降を 1 手（または何もなし）に置き換える。やり直しの列も消える。列にない手には何もしない', () => {
    const hist = h();
    const c = hist.findFirst((e) => e.label === 'c')!;
    hist.undo();
    expect(hist.canRedo).toBe(true);
    expect(hist.replaceFrom(c, { label: 'x', before: 'c', after: 'z' })).toBe(true);
    expect(hist.count).toBe(3);
    expect(hist.canRedo).toBe(false);
    expect(hist.undoLabel).toBe('x');
    const b = hist.findFirst((e) => e.label === 'b')!;
    expect(hist.replaceFrom(b, null)).toBe(true);
    expect(hist.count).toBe(1);
    expect(hist.bytes).toBe(3);
    expect(hist.replaceFrom(c, null)).toBe(false);
    expect(hist.count).toBe(1);
  });
});

describe('プレビューを出したまま置く／手のまとめ方の条件', () => {
  it('プレビュー（色の変更）を出したままスタンプ・文字を置くと、プレビューを先に捨てて（パネルを戻す）、置いたものだけが残る', () => {
    for (const how of ['stamp', 'text'] as const) {
      const { s } = fresh();
      let dropped = 0;
      s.onPreviewDropped = () => dropped++;
      s.setPreview(invertColorsMasked);
      expect(s.preview).not.toBeNull();
      if (how === 'stamp') s.placeStamp(art(), 'a');
      else s.startText(2, 2);
      expect(s.preview, how).toBeNull();
      expect(dropped, how).toBe(1);
      expect(s.placed, how).not.toBeNull();
    }
  });

  it('縁取り・影のプレビューを出したままでも同じ', () => {
    const { s } = fresh();
    s.setEffectPreview(() => undefined);
    s.startText(2, 2);
    expect(s.preview).toBeNull();
    expect(s.previewEffect).toBe(false);
  });

  it('同じ種類の操作でも、元に戻すをはさんだらまとめない（まとめの印のリセットと、「いちばん新しい手」の確認の二重の守り。それぞれの単独の試験は下）', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    s.key(key('ArrowLeft'));
    const n = s.history.count;
    s.undo();
    s.key(key('ArrowLeft'));
    expect(s.history.count).toBe(n);
    s.key(key('ArrowLeft'));
    expect(s.history.count).toBe(n);
    // やり直しの列が消え、1 手として積まれている
    expect(s.history.canRedo).toBe(false);
  });

  it('守り 1（いちばん新しい手の確認）：ほかの手が履歴に積まれていたら、印が残っていても、まとめない', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    s.key(key('ArrowLeft'));
    const n = s.history.count;
    // 外から別の手を積む（まとめの印は、そのまま）
    const e = s.history.last!;
    s.history.push({ label: 'ほかの手', before: e.before, after: e.after });
    s.key(key('ArrowLeft'));
    expect(s.history.count).toBe(n + 2);
  });

  it('守り 2（元に戻す・やり直しで印をリセット）：動かす → 元に戻す → やり直す → 動かす は、やり直した手にまとめず別の手', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    s.key(key('ArrowLeft'));
    const n = s.history.count;
    s.undo();
    s.redo();
    s.key(key('ArrowLeft'));
    expect(s.history.count).toBe(n + 1);
  });

  it('ほかの手（別の操作）をはさんだら、同じ種類でも別の手になる', () => {
    const { s } = fresh();
    s.placeStamp(art(), 'a');
    s.key(key('ArrowLeft'));
    s.setStampAngle(30);
    const n = s.history.count;
    s.key(key('ArrowLeft'));
    expect(s.history.count).toBe(n + 1);
    s.undo();
    expect(sp(s).x).toBe(6);
  });

  it('32 文字に達したあとに打ち足しても、置いている文字は 32 文字のまま（onChange は呼ばれない）', () => {
    const { s } = fresh();
    s.startText(0, 0);
    s.editText({ text: 'a'.repeat(32) });
    let changes = 0;
    s.onChange = () => changes++;
    s.editText({ text: `${'a'.repeat(32)}XYZ` });
    expect(s.placed!.kind === 'text' && s.placed!.p.text).toBe('a'.repeat(32));
    expect(changes).toBe(0);
  });

  it('コードポイントで数える：絵文字（サロゲートペア）を 32 個入れても、途中で切れない', () => {
    const { s } = fresh();
    s.startText(0, 0);
    s.editText({ text: '😀'.repeat(40) });
    const t = s.placed!.kind === 'text' ? s.placed!.p.text : '';
    expect(Array.from(t)).toHaveLength(32);
    expect(t.endsWith('😀')).toBe(true);
  });
});
