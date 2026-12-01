// レイヤーの持ち方・操作・履歴・操作の対象（SPEC §31.12〜§31.15）。session.ts（DOM なし）を、疑似のポインタとキーで動かす。
import { describe, expect, it } from 'vitest';
import { flatten, layerList, snapshotBytes, snapshotDoc, target } from '../src/icon/paint/doc';
import { outlineLayer, outlineOp, shadowLayer, shadowOp } from '../src/icon/paint/effects';
import { buildChunkPayload } from '../src/icon/paint/layerChunk';
import { compositeLayers, MAX_LAYERS, samePixelBytes } from '../src/icon/paint/layers';
import { equalPixels, getPixel, type Pixels } from '../src/icon/paint/pixels';
import { sampleDoc } from '../src/icon/paint/selection';
import { PaintSession, type PointerInfo } from '../src/icon/paint/session';
import { COLORS, fromTable, toTable } from './helpers/paintTable';
import { randomPixels, rng } from './helpers/layerFixtures';

const P = (x: number, y: number, o: Partial<PointerInfo> = {}): PointerInfo => ({ x, y, button: 0, shift: false, alt: false, ctrl: false, ...o });
const key = (k: string, o: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) => ({ key: k, ctrl: !!o.ctrl, shift: !!o.shift, alt: !!o.alt });

function dot(s: PaintSession, x: number, y: number, o: Partial<PointerInfo> = {}): void {
  s.pointerDown(P(x, y, o));
  s.pointerUp(P(x, y, o));
}

const fresh = (size: 16 | 32 | 64 = 16) => {
  const s = new PaintSession(size);
  s.setColor('primary', COLORS['r']!);
  s.setColor('secondary', COLORS['.']!);
  return s;
};

/** 左上 4×4 を表にしたもの。 */
const top = (px: Pixels, rows = 4): string[] => toTable(px).slice(0, rows).map((r) => r.slice(0, 4));
const flat = (s: PaintSession): Pixels => flatten(s.doc);
const active = (s: PaintSession): Pixels => target(s.doc);
const names = (s: PaintSession): string[] => s.layerRows.map((l) => l.name);

describe('1 枚の絵（レイヤーを使わない）は、これまでと同じ', () => {
  it('描いても、undo しても、layers・active が現れない。出力はレイヤーなし', () => {
    const s = fresh();
    dot(s, 1, 1);
    s.undo();
    s.redo();
    expect(s.doc.layers).toBeUndefined();
    expect('active' in s.doc).toBe(false);
    const r = s.doneResult();
    expect(r.layers).toBeNull();
    expect(equalPixels(r.pixels, flat(s))).toBe(true);
    expect(s.layerTotal).toBe(1);
    expect(s.layerRows.length).toBe(1);
  });
  it('レイヤーの操作を使わないかぎり、履歴のバイト数も 1 枚ぶんのまま', () => {
    const s = fresh(64);
    dot(s, 1, 1);
    expect(snapshotBytes(snapshotDoc(s.doc))).toBe(64 * 64 * 4);
  });
  it('最後の 1 枚は消せない・下に結合できない。断ったことが理由つきで残り、履歴は増えない', () => {
    const s = fresh();
    expect(s.deleteLayer()).toBe(false);
    expect(s.layerNote).toMatch(/最後の 1 枚/);
    expect(s.history.count).toBe(0);
    expect(s.doc.layers).toBeUndefined();
    expect(s.mergeDownLayer()).toBe(false);
    expect(s.layerNote).toMatch(/いちばん下/);
    expect(s.moveLayer(1)).toBe(false);
    expect(s.history.count).toBe(0);
    expect(s.doc.layers).toBeUndefined();
  });
});

describe('レイヤーの追加・複製・削除・並べ替え・結合（どれも 1 手。戻す・やり直すで全レイヤーが戻る）', () => {
  it('追加：作業中のレイヤーの上に、空のレイヤーが足されて作業中になる。1 手', () => {
    const s = fresh();
    dot(s, 0, 0);
    expect(s.addLayer()).toBe(true);
    expect(s.layerTotal).toBe(2);
    expect(names(s)).toEqual(['レイヤー 1', 'レイヤー 2']);
    expect(s.activeLayer).toBe(1);
    expect(s.history.count).toBe(2);
    expect(top(flat(s))[0]).toBe('r...'); // 下のレイヤーの絵が見える
    s.undo();
    expect(s.doc.layers).toBeUndefined(); // 1 枚の絵に戻る（レイヤーのない手）
    s.redo();
    expect(s.layerTotal).toBe(2);
    expect(s.activeLayer).toBe(1);
  });
  it('描くのは作業中のレイヤーだけ。ほかのレイヤーは変わらない', () => {
    const s = fresh();
    dot(s, 0, 0);
    s.addLayer();
    s.setColor('primary', COLORS['b']!);
    dot(s, 1, 0);
    expect(top(s.layerRows[0]!.pixels)[0]).toBe('r...');
    expect(top(s.layerRows[1]!.pixels)[0]).toBe('.b..');
    expect(top(flat(s))[0]).toBe('rb..');
    s.selectLayer(0);
    s.setColor('primary', COLORS['g']!);
    dot(s, 2, 0);
    expect(top(s.layerRows[0]!.pixels)[0]).toBe('r.g.');
    expect(top(s.layerRows[1]!.pixels)[0]).toBe('.b..');
  });
  it('複製：画素が同じ別のレイヤーが上にできる。元を描き換えても複製は変わらない', () => {
    const s = fresh();
    dot(s, 0, 0);
    s.duplicateLayer();
    expect(names(s)).toEqual(['レイヤー 1', 'レイヤー 1 のコピー']);
    expect(samePixelBytes(s.layerRows[0]!.pixels, s.layerRows[1]!.pixels)).toBe(true);
    expect(s.layerRows[0]!.pixels).not.toBe(s.layerRows[1]!.pixels);
    expect(s.layerRows[0]!.id).not.toBe(s.layerRows[1]!.id);
  });
  it('削除：作業中のレイヤーを消すと、その下のレイヤーが作業中になる。戻す・やり直す', () => {
    const s = fresh();
    s.addLayer();
    s.addLayer();
    expect(s.activeLayer).toBe(2);
    s.deleteLayer();
    expect(s.layerTotal).toBe(2);
    expect(s.activeLayer).toBe(1);
    s.undo();
    expect(s.layerTotal).toBe(3);
    expect(s.activeLayer).toBe(2);
    s.redo();
    expect(s.layerTotal).toBe(2);
  });
  it('並べ替え：作業中のレイヤーが動き、番号が付いていく。端では断る（履歴なし）', () => {
    const s = fresh();
    s.addLayer();
    s.addLayer();
    const topId = s.layerRows[2]!.id;
    expect(s.moveLayer(1)).toBe(false);
    expect(s.layerNote).toMatch(/上には動かせません/);
    expect(s.moveLayer(-1)).toBe(true);
    expect(s.layerRows[1]!.id).toBe(topId);
    expect(s.activeLayer).toBe(1);
    const n = s.history.count;
    s.undo();
    expect(s.layerRows[2]!.id).toBe(topId);
    expect(s.activeLayer).toBe(2);
    expect(s.history.count).toBe(n - 1);
  });
  it('下と結合：2 枚の合成がそのまま下のレイヤーの絵になる。非表示があれば断る', () => {
    const s = fresh();
    dot(s, 0, 0);
    s.addLayer();
    s.setColor('primary', COLORS['b']!);
    dot(s, 1, 0);
    const before = flat(s);
    expect(s.mergeDownLayer()).toBe(true);
    expect(s.layerTotal).toBe(1);
    expect(s.doc.layers!.length).toBe(1);
    expect(samePixelBytes(flat(s), before)).toBe(true);
    s.undo();
    expect(s.layerTotal).toBe(2);
    // 非表示
    s.toggleLayerVisible(1);
    expect(s.mergeDownLayer()).toBe(false);
    expect(s.layerNote).toMatch(/非表示のレイヤーがあるため/);
  });
  it('すべて結合：合成した絵と 1 バイトも違わない 1 枚になる。非表示があれば断る', () => {
    const s = fresh();
    const rnd = rng(5);
    s.addLayer();
    s.addLayer();
    for (const [i, l] of s.layerRows.entries()) {
      l.pixels.data.set(randomPixels(16, rnd).data);
      l.opacity = i === 1 ? 60 : 100;
    }
    const before = flat(s);
    expect(s.mergeAllLayers()).toBe(true);
    expect(s.layerTotal).toBe(1);
    expect(samePixelBytes(flat(s), before)).toBe(true);
    expect(s.layerRows[0]!.opacity).toBe(100);
    s.undo();
    expect(s.layerTotal).toBe(3);
    s.toggleLayerVisible(2);
    expect(s.mergeAllLayers()).toBe(false);
    expect(s.layerNote).toMatch(/非表示/);
  });
  it('名前の変更：空は断る・同じ名前は履歴なし・64 文字に切る・制御文字は空白に', () => {
    const s = fresh();
    s.addLayer();
    const n = s.history.count;
    expect(s.renameLayer(1, '   ')).toBe(false);
    expect(s.layerNote).toMatch(/空にはできません/);
    expect(s.renameLayer(1, 'レイヤー 2')).toBe(true);
    expect(s.history.count).toBe(n);
    expect(s.renameLayer(1, `あ\nい${'x'.repeat(100)}`)).toBe(true);
    expect(s.layerRows[1]!.name.startsWith('あ い')).toBe(true);
    expect(Array.from(s.layerRows[1]!.name).length).toBe(64);
    expect(s.history.count).toBe(n + 1);
    s.undo();
    expect(s.layerRows[1]!.name).toBe('レイヤー 2');
  });
  it('1 枚の絵の名前の変更・不透明度・表示は、そのときにレイヤーになる（1 手）。戻すと、レイヤーのない絵に戻る', () => {
    const s = fresh();
    s.renameLayer(0, '下絵');
    expect(s.doc.layers!.length).toBe(1);
    expect(s.layerRows[0]!.name).toBe('下絵');
    s.undo();
    expect(s.doc.layers).toBeUndefined();
  });
  it('表示・非表示：1 手。非表示のレイヤーは見たままの絵に入らない', () => {
    const s = fresh();
    dot(s, 0, 0);
    s.addLayer();
    s.setColor('primary', COLORS['b']!);
    dot(s, 1, 0);
    s.toggleLayerVisible(1);
    expect(top(flat(s))[0]).toBe('r...');
    s.undo();
    expect(top(flat(s))[0]).toBe('rb..');
  });
  it('不透明度：動かしている間は履歴に積まず、離したときに 1 手。ほかの操作が始まっても 1 手にまとまる', () => {
    const s = fresh();
    dot(s, 0, 0);
    s.addLayer();
    s.setColor('primary', COLORS['b']!);
    dot(s, 1, 0);
    const n = s.history.count;
    s.setLayerOpacity(1, 80, false);
    s.setLayerOpacity(1, 60, false);
    s.setLayerOpacity(1, 40, false);
    expect(s.history.count).toBe(n);
    expect(getPixel(flat(s), 1, 0).a).toBe(Math.round((255 * 40) / 100));
    s.setLayerOpacity(1, 40, true);
    expect(s.history.count).toBe(n + 1);
    s.undo();
    expect(s.layerRows[1]!.opacity).toBe(100);
    // 動かしたまま、別の操作（描く）を始めると、不透明度の手が先に積まれる
    s.setLayerOpacity(1, 30, false);
    dot(s, 3, 3);
    expect(s.history.count).toBe(n + 1 + 1);
    s.undo();
    expect(s.layerRows[1]!.opacity).toBe(30);
    s.undo();
    expect(s.layerRows[1]!.opacity).toBe(100);
  });
});

describe('8 枚の上限', () => {
  it('8 枚まで足せる。9 枚目は断り、理由が残る。履歴は増えない。1 枚減らせば、断りは消える', () => {
    const s = fresh();
    for (let i = 1; i < MAX_LAYERS; i++) expect(s.addLayer()).toBe(true);
    expect(s.layerTotal).toBe(MAX_LAYERS);
    const n = s.history.count;
    expect(s.addLayer()).toBe(false);
    expect(s.layerNote).toMatch(/8 枚までです/);
    expect(s.history.count).toBe(n);
    expect(s.duplicateLayer()).toBe(false);
    expect(s.layerTotal).toBe(MAX_LAYERS);
    s.deleteLayer();
    expect(s.layerNote).toBeNull(); // 状態が変わったら、古い断りは消える
  });
  it('断りのあとに元に戻す・選び直しをしても、古い断りが残らない', () => {
    const s = fresh();
    for (let i = 1; i < MAX_LAYERS; i++) s.addLayer();
    s.addLayer();
    expect(s.layerNote).not.toBeNull();
    s.selectLayer(0);
    expect(s.layerNote).toBeNull();
    s.addLayer();
    expect(s.layerNote).not.toBeNull();
    s.undo();
    expect(s.layerNote).toBeNull();
  });
});

describe('履歴は、全レイヤーの状態を戻す。pixels は作業中のレイヤーと同じ物のまま', () => {
  it('戻したあとに描いても、見たままの絵に出る（再リンクの確認）', () => {
    const s = fresh();
    s.addLayer();
    dot(s, 0, 0);
    s.undo(); // 描く前
    dot(s, 1, 1);
    expect(top(flat(s))[1]).toBe('.r..');
    expect(s.doc.pixels).toBe(s.layerRows[s.activeLayer]!.pixels);
    s.undo();
    s.undo(); // レイヤーの追加も戻す
    s.redo();
    dot(s, 2, 2);
    expect(top(flat(s))[2]).toBe('..r.');
    expect(s.doc.pixels).toBe(s.layerRows[s.activeLayer]!.pixels);
  });
  it('ドラッグを取り消しても、作業中のレイヤーに描き残さない', () => {
    const s = fresh();
    s.addLayer();
    s.pointerDown(P(0, 0));
    s.pointerMove(P(3, 3));
    s.cancelDrag();
    expect(top(flat(s)).join('')).toBe('.'.repeat(16));
    expect(s.doc.pixels).toBe(s.layerRows[1]!.pixels);
  });
  it('レイヤー付きの手は、全レイヤーの画素を数える（8 枚・64px では、1 手が 1 枚ぶんの約 8 倍）', () => {
    const s = fresh(64);
    for (let i = 1; i < MAX_LAYERS; i++) s.addLayer();
    dot(s, 1, 1);
    const last = s.history.last!;
    expect(snapshotBytes(last.before)).toBe(64 * 64 * 4 * 8);
    expect(snapshotBytes(last.after)).toBe(64 * 64 * 4 * 8);
  });
  it('色の変更のプレビューは、作業中のレイヤーに効く（表示が変わる）', () => {
    const s = fresh();
    dot(s, 0, 0);
    s.addLayer();
    dot(s, 1, 0);
    const before = flat(s);
    s.setPreview((px, mask) => {
      for (let i = 0; i < px.data.length; i += 4) if (!mask || mask[i / 4]) px.data[i + 1] = 255;
    });
    expect(equalPixels(s.displayPixels(), before)).toBe(false);
    s.setPreview(null);
    expect(equalPixels(s.displayPixels(), before)).toBe(true);
  });
});

describe('履歴の量（SPEC §31.12。実測）', () => {
  it('64px・8 枚で 300 回描く：履歴は上限（32MB）の中に収まり、古い手から捨てられる。残る手数は約 128 手（1 手が 1 枚の 8 倍）', () => {
    const s = fresh(64);
    for (let i = 1; i < MAX_LAYERS; i++) s.addLayer();
    for (let i = 0; i < 300; i++) {
      s.selectLayer(i % MAX_LAYERS);
      s.setColor('primary', { r: i % 256, g: 80, b: 120, a: 255 });
      dot(s, i % 64, (i * 7) % 64);
    }
    expect(s.history.bytes).toBeLessThanOrEqual(32 * 1024 * 1024);
    expect(s.history.count).toBe(128); // 1 手 = 前後 2 つ × 8 枚 × 16KB = 256KB。32MB ÷ 256KB = 128
    // 1 枚の絵は、これまでどおり 300 手が入る
    const one = fresh(64);
    for (let i = 0; i < 300; i++) {
      one.setColor('primary', { r: i % 256, g: 80, b: 120, a: 255 });
      dot(one, i % 64, (i * 7) % 64);
    }
    expect(one.history.count).toBe(300);
  });
});

describe('見たままの絵（合成）', () => {
  it('flatten はレイヤーの整数の合成と 1 バイトも違わない。浮いた選択は作業中のレイヤーに重なる', () => {
    const s = fresh();
    const rnd = rng(11);
    s.addLayer();
    s.addLayer();
    s.layerRows.forEach((l, i) => {
      l.pixels.data.set(randomPixels(16, rnd).data);
      l.opacity = [100, 70, 100][i]!;
    });
    expect(samePixelBytes(flat(s), compositeLayers(s.layerRows, 16, 16))).toBe(true);
  });
  it('スポイトは合成した色（作業中のレイヤーが透明でも、下の色を取る）。レイヤーのない絵は、これまでどおり', () => {
    const s = fresh();
    dot(s, 0, 0);
    s.addLayer();
    expect(getPixel(active(s), 0, 0).a).toBe(0);
    expect(sampleDoc(s.doc, 0, 0)).toEqual(COLORS['r']);
    s.setTool('picker');
    s.setColor('primary', COLORS['b']!);
    dot(s, 0, 0);
    expect(s.primary).toEqual(COLORS['r']);
  });
  it('自動選択・塗りつぶしの範囲は、作業中のレイヤーから（下のレイヤーの絵は見ない）', () => {
    const s = fresh();
    dot(s, 5, 5); // レイヤー 1 に赤い点
    s.addLayer(); // レイヤー 2 は空
    s.setTool('wand');
    dot(s, 5, 5);
    // 空のレイヤーなので、全体（つながった透明）が選ばれる
    expect(s.doc.selection![5 * 16 + 5]).toBe(255);
    expect(s.doc.selection!.every((v) => v === 255)).toBe(true);
    s.setTool('fill');
    s.setColor('primary', COLORS['b']!);
    s.clearSelection();
    dot(s, 0, 0);
    expect(getPixel(active(s), 5, 5).a).toBe(255); // 空だったレイヤーの全体が塗られる
    expect(getPixel(s.layerRows[0]!.pixels, 5, 5)).toEqual(COLORS['r']);
  });
});

describe('操作が効く範囲（SPEC §31.13）', () => {
  it('キャンバスの大きさの変更：全レイヤーが同じ大きさになる。合成の見た目も拡大される', () => {
    const s = fresh();
    s.addLayer();
    dot(s, 0, 0);
    s.selectLayer(0);
    s.setColor('primary', COLORS['b']!);
    dot(s, 1, 0);
    s.resizeCanvas(32, 'nearest');
    expect(s.doc.size).toBe(32);
    for (const l of s.layerRows) expect(l.pixels.width).toBe(32);
    expect(s.doc.pixels).toBe(s.layerRows[s.activeLayer]!.pixels);
    expect(top(flat(s), 2).map((r) => r.slice(0, 4))).toEqual(['rrbb', 'rrbb']);
    s.undo();
    expect(s.doc.size).toBe(16);
    for (const l of s.layerRows) expect(l.pixels.width).toBe(16);
  });
  it('反転・回転（選択なし）：全レイヤー。選択があれば作業中のレイヤーの選択範囲だけ', () => {
    const s = fresh();
    dot(s, 0, 0);
    s.addLayer();
    s.setColor('primary', COLORS['b']!);
    dot(s, 1, 0);
    s.transform('flipH');
    expect(s.layerRows[0]!.pixels.data[(0 * 16 + 15) * 4 + 3]).toBe(255);
    expect(s.layerRows[1]!.pixels.data[(0 * 16 + 14) * 4 + 3]).toBe(255);
    s.undo();
    expect(s.layerRows[0]!.pixels.data[3]).toBe(255);
    // 選択あり：作業中のレイヤー（2 枚目）の選択範囲だけ
    s.selectAllPixels();
    s.transform('flipH');
    expect(s.layerRows[0]!.pixels.data[3]).toBe(255); // 下は動かない
    expect(flat(s).data[(0 * 16 + 1) * 4 + 3]).toBe(0); // 作業中の青（1,0）だけが、浮いて反対側へ動いた
    expect(flat(s).data[(0 * 16 + 14) * 4 + 3]).toBe(255);
  });
  it('余白のカット：全レイヤーの描かれた部分の和の囲みを、全レイヤーを同じだけ動かして中央へ（重なりがずれない）', () => {
    const s = fresh();
    dot(s, 0, 0);
    s.addLayer();
    s.setColor('primary', COLORS['b']!);
    dot(s, 2, 0);
    s.trimMargins();
    // 和の囲みは x 0〜2（幅 3）。16 の中央は (16-3)/2=6 → 左端が 6、右端が 8
    const lo = s.layerRows[0]!.pixels;
    const hi = s.layerRows[1]!.pixels;
    expect(getPixel(lo, 6, 7).a).toBe(255);
    expect(getPixel(hi, 8, 7).a).toBe(255);
    expect(getPixel(lo, 0, 0).a).toBe(0);
  });
  it('余白のカット：1 枚の絵は、これまでの trimToCenter と同じ', () => {
    const s = fresh();
    dot(s, 0, 0);
    s.trimMargins();
    expect(getPixel(active(s), 7, 7).a).toBe(255);
    expect(getPixel(active(s), 0, 0).a).toBe(0);
  });
  it('選択は全レイヤー共通の 1 つ。切り取り・削除は作業中のレイヤーだけ', () => {
    const s = fresh();
    dot(s, 1, 1);
    s.addLayer();
    s.setColor('primary', COLORS['b']!);
    dot(s, 1, 1);
    s.selectAllPixels();
    s.deleteSelected();
    expect(getPixel(s.layerRows[1]!.pixels, 1, 1).a).toBe(0);
    expect(getPixel(s.layerRows[0]!.pixels, 1, 1).a).toBe(255);
  });
  it('コピー（Ctrl+C）は作業中の選択範囲、Ctrl+Shift+C は見たままの合成。選択がなければどちらも合成の全体', () => {
    const s = fresh();
    dot(s, 1, 1);
    s.addLayer();
    s.setColor('primary', COLORS['b']!);
    dot(s, 2, 1);
    s.selectAllPixels();
    s.copy();
    expect(getPixel(s.clipboard!, 1, 1).a).toBe(0); // 作業中のレイヤー（青の点だけ）
    expect(getPixel(s.clipboard!, 2, 1).a).toBe(255);
    s.key(key('C', { ctrl: true, shift: true }));
    expect(getPixel(s.clipboard!, 1, 1)).toEqual(COLORS['r']);
    expect(getPixel(s.clipboard!, 2, 1)).toEqual(COLORS['b']);
    s.clearSelection();
    s.copy();
    expect(s.clipboard!.width).toBe(16);
    expect(getPixel(s.clipboard!, 1, 1)).toEqual(COLORS['r']);
  });
  it('「見たままをコピー」は選択範囲の大きさに切り出す', () => {
    const s = fresh();
    dot(s, 1, 1);
    s.addLayer();
    s.setTool('select');
    s.pointerDown(P(0, 0));
    s.pointerMove(P(2, 2));
    s.pointerUp(P(2, 2));
    s.copyVisible();
    expect(s.clipboard!.width).toBe(3);
    expect(getPixel(s.clipboard!, 1, 1)).toEqual(COLORS['r']);
  });
});

describe('レイヤーを切り替えたとき・構造を変えたときの、浮いた選択・置いているもの・プレビュー・カーソル', () => {
  it('切り替え：浮いた選択は、替える前のレイヤーに確定する（1 手）。選択範囲は残る。プレビューは捨て、カーソルは消える', () => {
    const s = fresh();
    dot(s, 1, 1);
    s.addLayer();
    s.selectLayer(0);
    s.setTool('select');
    s.pointerDown(P(0, 0));
    s.pointerMove(P(2, 2));
    s.pointerUp(P(2, 2));
    s.pointerDown(P(1, 1)); // 中を押して持ち上げる
    s.pointerMove(P(3, 3));
    s.pointerUp(P(3, 3));
    expect(s.doc.floating).not.toBeNull();
    s.key(key('ArrowRight', { ctrl: true })); // カーソルを出す
    expect(s.cursor).not.toBeNull();
    s.setPreview((px) => { px.data[0] = 9; });
    const n = s.history.count;
    s.selectLayer(1);
    expect(s.doc.floating).toBeNull();
    expect(s.cursor).toBeNull();
    expect(s.preview).toBeNull();
    expect(s.doc.selection).not.toBeNull();
    expect(getPixel(s.layerRows[0]!.pixels, 3, 3).a).toBe(255); // 下のレイヤーに確定された
    expect(getPixel(s.layerRows[1]!.pixels, 3, 3).a).toBe(0);
    expect(s.history.count).toBe(n + 1); // 確定の 1 手だけ（切り替えそのものは手にしない）
    expect(s.activeLayer).toBe(1);
  });
  it('切り替え自体は履歴を作らない。戻すと、その手を作ったときの作業中のレイヤーに戻る', () => {
    const s = fresh();
    s.addLayer();
    dot(s, 0, 0); // レイヤー 2 に描く
    s.selectLayer(0);
    const n = s.history.count;
    s.selectLayer(1);
    s.selectLayer(0);
    expect(s.history.count).toBe(n);
    s.undo();
    expect(s.activeLayer).toBe(1);
    expect(getPixel(s.layerRows[1]!.pixels, 0, 0).a).toBe(0);
  });
  it('構造を変える操作の前に、置いているものは確定される（設定どおりの置き先）。プレビューは捨てる', () => {
    const s = fresh();
    s.glyphMaker = () => null;
    const art = fromTable(['rr', 'rr']);
    s.placeStamp(art, 'a', { x: 3, y: 3 });
    expect(s.doc.placed).not.toBeNull();
    s.addLayer();
    expect(s.doc.placed).toBeNull();
    // 確定は作業中のレイヤー（設定が false）に入り、そのあとに新しいレイヤーができた
    expect(s.layerTotal).toBe(2);
    expect(s.layerRows[0]!.pixels.data.some((v, i) => i % 4 === 3 && v === 255)).toBe(true);
    expect(s.layerRows[1]!.pixels.data.some((v, i) => i % 4 === 3 && v !== 0)).toBe(false);
  });
  it('レイヤーを消す・結合するときも同じ：置いているものが先に確定される', () => {
    const s = fresh();
    s.addLayer();
    s.placeStamp(fromTable(['rr', 'rr']), 'a', { x: 3, y: 3 });
    s.mergeDownLayer();
    expect(s.doc.placed).toBeNull();
    expect(s.layerTotal).toBe(1);
    expect(flat(s).data.some((v, i) => i % 4 === 3 && v === 255)).toBe(true);
  });
  it('キーボードのカーソルは、レイヤーの操作（追加・切り替えなど）で消える', () => {
    const s = fresh();
    s.key(key('ArrowRight', { ctrl: true }));
    expect(s.cursor).not.toBeNull();
    s.addLayer();
    expect(s.cursor).toBeNull();
    s.key(key('ArrowRight', { ctrl: true }));
    s.selectLayer(0);
    expect(s.cursor).toBeNull();
  });
});

describe('ショートカット', () => {
  it('Ctrl+Shift+N で追加・Ctrl+J で複製・Ctrl+E で下と結合・Ctrl+[ ] で並べ替え・Alt+[ ] で切り替え', () => {
    const s = fresh();
    expect(s.key(key('N', { ctrl: true, shift: true }))).toBe(true);
    expect(s.layerTotal).toBe(2);
    expect(s.key(key('j', { ctrl: true }))).toBe(true);
    expect(s.layerTotal).toBe(3);
    expect(s.key(key('[', { ctrl: true }))).toBe(true);
    expect(s.activeLayer).toBe(1);
    expect(s.key(key('[', { alt: true }))).toBe(true);
    expect(s.activeLayer).toBe(0);
    expect(s.key(key(']', { alt: true }))).toBe(true);
    expect(s.activeLayer).toBe(1);
    expect(s.key(key('e', { ctrl: true }))).toBe(true);
    expect(s.layerTotal).toBe(2);
  });
  it('Alt+[ は、いちばん下で何もしない（知らせるだけ）', () => {
    const s = fresh();
    expect(s.key(key('[', { alt: true }))).toBe(true);
    expect(s.history.count).toBe(0);
  });
});

describe('縁取り・影を別のレイヤーに作る（下に）', () => {
  const sq = () => {
    const s = fresh();
    s.setTool('rect');
    s.settings.shapeFill = 'fill';
    s.pointerDown(P(5, 5));
    s.pointerMove(P(8, 8));
    s.pointerUp(P(8, 8));
    return s;
  };
  it('縁取り：作業中のレイヤーの下に「縁取り」レイヤーができる。作業中のレイヤーはそのまま。1 手', () => {
    const s = sq();
    const n = s.history.count;
    expect(s.applyEffectToNewLayer('縁取り', outlineLayer(1, 'corner', COLORS['b']!), '縁取り')).toBe(true);
    expect(names(s)).toEqual(['縁取り', 'レイヤー 1']);
    expect(s.activeLayer).toBe(1);
    expect(s.history.count).toBe(n + 1);
    expect(getPixel(s.layerRows[0]!.pixels, 4, 4)).toEqual(COLORS['b']);
    expect(getPixel(s.layerRows[0]!.pixels, 6, 6).a).toBe(0); // 中身の下は空（縁だけ）
    expect(getPixel(s.layerRows[1]!.pixels, 6, 6)).toEqual(COLORS['r']); // 元の絵は変わらない
    s.undo();
    expect(s.doc.layers).toBeUndefined();
  });
  it('新しいレイヤーの合成は、そのレイヤーの中に直接作ったとき（これまで）と同じ見た目になる（不透明な絵）', () => {
    for (const [name, op, maker] of [
      ['縁取り 1 角', outlineOp(1, 'corner', COLORS['b']!), outlineLayer(1, 'corner', COLORS['b']!)],
      ['縁取り 2 丸', outlineOp(2, 'round', COLORS['b']!), outlineLayer(2, 'round', COLORS['b']!)],
      ['影 1,1', shadowOp(1, 1, COLORS['#']!, 40, 0), shadowLayer(1, 1, COLORS['#']!, 40, 0)],
      ['影 2,-1 ぼかし 1', shadowOp(2, -1, COLORS['#']!, 60, 1), shadowLayer(2, -1, COLORS['#']!, 60, 1)],
    ] as const) {
      const a = sq();
      a.applyEffect(name, op);
      const b = sq();
      b.applyEffectToNewLayer(name, maker, name);
      expect(samePixelBytes(flat(a), flat(b)), name).toBe(true);
    }
  });
  it('選択があれば、その範囲の中身から作る。浮いた選択は先に確定する', () => {
    const s = sq();
    s.setTool('select');
    s.pointerDown(P(0, 0));
    s.pointerMove(P(6, 6));
    s.pointerUp(P(6, 6));
    s.applyEffectToNewLayer('縁取り', outlineLayer(1, 'corner', COLORS['b']!), '縁取り');
    // 選択範囲（0〜6）の中の中身（5〜6 の部分）の外側だけ
    expect(getPixel(s.layerRows[0]!.pixels, 7, 7).a).toBe(255); // 選択の外にもはみ出して付く
    expect(getPixel(s.layerRows[0]!.pixels, 4, 4).a).toBe(255);
  });
  it('中身がないときは断る（空のレイヤーを作らない）。8 枚あるときも断る。履歴は増えない', () => {
    const s = fresh();
    const n = s.history.count;
    expect(s.applyEffectToNewLayer('縁取り', outlineLayer(1, 'corner', COLORS['b']!), '縁取り')).toBe(false);
    expect(s.layerNote).toMatch(/中身がありません/);
    expect(s.history.count).toBe(n);
    expect(s.doc.layers).toBeUndefined();
    const t = sq();
    for (let i = 1; i < MAX_LAYERS; i++) t.addLayer();
    t.selectLayer(0);
    expect(t.applyEffectToNewLayer('縁取り', outlineLayer(1, 'corner', COLORS['b']!), '縁取り')).toBe(false);
    expect(t.layerNote).toMatch(/8 枚までです/);
  });
  it('プレビューは合成の段階で見せ（作業中のレイヤーの下に入れた絵）、適用で同じ絵になる。捨てると元に戻る', () => {
    const s = sq();
    const before = flat(s);
    const maker = outlineLayer(1, 'corner', COLORS['b']!);
    s.setEffectPreview(outlineOp(1, 'corner', COLORS['b']!), { make: maker, name: '縁取り' });
    const shown = s.displayPixels();
    expect(equalPixels(shown, before)).toBe(false);
    expect(s.doc.layers).toBeUndefined(); // プレビューの間は、レイヤーを作らない
    s.commitPreview('縁取り');
    expect(samePixelBytes(flat(s), shown)).toBe(true);
    expect(s.preview).toBeNull();
    expect(s.previewNew).toBeNull();
    const t = sq();
    t.setEffectPreview(outlineOp(1, 'corner', COLORS['b']!), { make: maker, name: '縁取り' });
    t.escape();
    expect(t.previewNew).toBeNull();
    expect(equalPixels(t.displayPixels(), before)).toBe(true);
  });
  it('8 枚あるときのプレビューは出さず、理由を残す', () => {
    const s = sq();
    for (let i = 1; i < MAX_LAYERS; i++) s.addLayer();
    s.setEffectPreview(outlineOp(1, 'corner', COLORS['b']!), { make: outlineLayer(1, 'corner', COLORS['b']!), name: '縁取り' });
    expect(s.preview).toBeNull();
    expect(s.layerNote).toMatch(/8 枚までです/);
  });
  it('同じ名前があれば番号を付ける', () => {
    const s = sq();
    s.applyEffectToNewLayer('縁取り', outlineLayer(1, 'corner', COLORS['b']!), '縁取り');
    s.applyEffectToNewLayer('縁取り', outlineLayer(1, 'round', COLORS['g']!), '縁取り');
    expect(names(s)).toContain('縁取り 2');
  });
});

describe('スタンプ・文字の確定の置き先', () => {
  const art = fromTable(['rr', 'rr']);
  it('既定（作業中のレイヤー）：これまでと同じ。レイヤーはできない', () => {
    const s = fresh();
    s.placeStamp(art, 'あ', { x: 5, y: 5 });
    s.commitPlaced();
    expect(s.doc.layers).toBeUndefined();
    expect(getPixel(active(s), 5, 5).a).toBe(255);
  });
  it('新しいレイヤーに置く：作業中のレイヤーの上に「スタンプ」ができて作業中になる。確定は 1 手で、戻すと置く前に戻る', () => {
    const s = fresh();
    s.placeToNewLayer = true;
    dot(s, 0, 0);
    const n = s.history.count;
    s.placeStamp(art, 'あ', { x: 5, y: 5 });
    // 置いている間の見た目は、確定後と同じ
    const shown = s.displayPixels();
    s.commitPlaced();
    expect(names(s)).toEqual(['レイヤー 1', 'スタンプ']);
    expect(s.activeLayer).toBe(1);
    expect(s.layerRows[1]!.recipe).toBeNull();
    expect(samePixelBytes(flat(s), shown)).toBe(true);
    expect(getPixel(s.layerRows[0]!.pixels, 5, 5).a).toBe(0);
    expect(s.history.count).toBe(n + 1);
    s.undo();
    expect(s.doc.layers).toBeUndefined();
    expect(s.doc.placed).toBeNull();
  });
  it('文字：名前は「文字」。内容が空・絵の外のときは、レイヤーを作らない', () => {
    const s = fresh();
    s.placeToNewLayer = true;
    s.glyphMaker = () => fromTable(['rrr', 'rrr']);
    s.startText(2, 2);
    s.editText({ text: 'あ' });
    s.commitPlaced();
    expect(names(s)).toEqual(['レイヤー 1', '文字']);
    const t = fresh();
    t.placeToNewLayer = true;
    t.startText(2, 2);
    t.commitPlaced();
    expect(t.doc.layers).toBeUndefined();
  });
  it('すき間は、下になる作業中のレイヤーを透明にする', () => {
    const s = fresh();
    s.placeToNewLayer = true;
    s.setColor('primary', COLORS['b']!);
    s.setTool('fill');
    dot(s, 0, 0); // 全体を青で塗る
    s.placeStamp(art, 'あ', { x: 10, y: 10 });
    s.setStampSize(4);
    s.setPlacedGap(1);
    const p = s.doc.placed!.p;
    s.commitPlaced();
    expect(getPixel(s.layerRows[0]!.pixels, p.x - 1, p.y - 1).a).toBe(0); // 形を 1 画素広げた輪が透明になる
    expect(getPixel(s.layerRows[0]!.pixels, p.x - 2, p.y - 2).a).toBe(255);
    expect(getPixel(s.layerRows[0]!.pixels, 0, 0).a).toBe(255);
    expect(getPixel(s.layerRows[1]!.pixels, p.x, p.y).a).toBe(255);
  });
  it('8 枚あるときは、作業中のレイヤーに確定し、理由を見える形で知らせる（状態から決まる）', () => {
    const s = fresh();
    s.placeToNewLayer = true;
    for (let i = 1; i < MAX_LAYERS; i++) s.addLayer();
    s.placeStamp(art, 'あ', { x: 5, y: 5 });
    expect(s.placedLayerNote).toMatch(/8 枚あるので/);
    s.commitPlaced();
    expect(s.layerTotal).toBe(MAX_LAYERS);
    expect(getPixel(active(s), 5, 5).a).toBe(255);
    expect(s.placedLayerNote).toBeNull();
  });
});

describe('「変わったか」（閉じる前の確認）は、レイヤーの構成も見る', () => {
  it('開いたまま何もしない・レイヤーを足して消す・同じ名前に直すだけでは、変わっていない', () => {
    const s = fresh();
    expect(s.changed).toBe(false);
    s.addLayer();
    expect(s.changed).toBe(true); // 空のレイヤーを足した（構成が違う）
    s.deleteLayer();
    expect(s.changed).toBe(false);
  });
  it('非表示のレイヤーだけを描き直しても、変わったことになる（見える絵は同じ）', () => {
    const s = new PaintSession(16, undefined, { layers: { active: 1, layers: [
      { name: '下', visible: true, opacity: 100, pixels: randomPixels(16, rng(1)), recipe: null },
      { name: '上', visible: false, opacity: 100, pixels: randomPixels(16, rng(2)), recipe: null },
    ] } });
    expect(s.changed).toBe(false);
    s.setColor('primary', COLORS['b']!);
    dot(s, 3, 3);
    expect(s.changed).toBe(true);
    s.undo();
    expect(s.changed).toBe(false);
  });
  it('不透明度だけの変更も、変わったことになる', () => {
    const s = fresh();
    s.addLayer();
    s.deleteLayer();
    s.setLayerOpacity(0, 50, true);
    expect(s.changed).toBe(true);
  });
});

describe('［完了］で返すもの（チャンクと絵が同じ状態から作られる）', () => {
  it('2 枚以上：layers の合成と pixels が 1 バイトも違わない。浮いた選択は確定した状態で両方に入る', () => {
    const s = fresh();
    dot(s, 1, 1);
    s.addLayer();
    s.setTool('select');
    s.pointerDown(P(0, 0));
    s.pointerMove(P(2, 2));
    s.pointerUp(P(2, 2));
    s.setTool('pencil');
    s.setColor('primary', COLORS['b']!);
    s.selectLayer(0);
    s.setTool('select');
    s.pointerDown(P(1, 1));
    s.pointerMove(P(4, 4));
    s.pointerUp(P(4, 4));
    expect(s.doc.floating).not.toBeNull();
    const r = s.doneResult();
    expect(r.layers).not.toBeNull();
    expect(samePixelBytes(compositeLayers(r.layers!.layers, 16, 16), r.pixels)).toBe(true);
    expect(r.layers!.active).toBe(0);
    expect(buildChunkPayload(r.layers!, 16)).not.toBeNull();
    // 画面の状態は変えない（浮いたまま。戻る＝onDone が false のときのため）
    expect(s.doc.floating).not.toBeNull();
    // 3,3 に、浮いた選択の中身が入っている（絵にも、レイヤーにも）
    expect(getPixel(r.pixels, 4, 4).a).toBe(255);
    expect(getPixel(r.layers!.layers[0]!.pixels, 4, 4).a).toBe(255);
  });
  it('レイヤーが 1 枚になったら、layers は null（チャンクを書かない）。不透明度が 100 でなければ、その見た目で出す', () => {
    const s = fresh();
    dot(s, 0, 0);
    s.addLayer();
    s.mergeAllLayers();
    expect(s.doneResult().layers).toBeNull();
    s.setLayerOpacity(0, 50, true);
    const r = s.doneResult();
    expect(r.layers).toBeNull();
    expect(getPixel(r.pixels, 0, 0).a).toBe(Math.round(255 * 0.5));
  });
  it('untouched：開いたままなら true。レイヤー構成を変えれば false（見える絵が同じでも）', () => {
    const s = new PaintSession(16, undefined, { layers: { active: 0, layers: [
      { name: '下', visible: true, opacity: 100, pixels: randomPixels(16, rng(1)), recipe: null },
      { name: '上', visible: false, opacity: 100, pixels: randomPixels(16, rng(2)), recipe: null },
    ] } });
    expect(s.doneResult().untouched).toBe(true);
    s.renameLayer(1, '別名');
    expect(s.doneResult().untouched).toBe(false);
  });
  it('レシピ：画素を描き換えたレイヤーは、書き出すときレシピが null になる。描き換えていないレイヤーは残る（画素と合わないレシピを書かない）', () => {
    const recipe = { kind: 'text', text: 'あ', font: '', px: 12, bold: false, color: '#000000', outline: { width: 0, color: '#ffffff' }, smooth: 0, gap: 0, x: 0, y: 0 } as const;
    const mk = () => new PaintSession(16, undefined, { layers: { active: 1, layers: [
      { name: '文字', visible: true, opacity: 100, pixels: randomPixels(16, rng(1)), recipe },
      { name: '上', visible: true, opacity: 100, pixels: randomPixels(16, rng(2)), recipe },
    ] } });
    const s = mk();
    expect(s.doneResult().layers!.layers.map((l) => l.recipe !== null)).toEqual([true, true]);
    dot(s, 3, 3); // 作業中（2 枚目）を描き換える
    expect(s.doneResult().layers!.layers.map((l) => l.recipe !== null)).toEqual([true, false]);
    s.undo();
    expect(s.doneResult().layers!.layers.map((l) => l.recipe !== null)).toEqual([true, true]);
    // 全レイヤーに効く操作（反転）では、両方
    s.transform('flipH');
    expect(s.doneResult().layers!.layers.map((l) => l.recipe !== null)).toEqual([false, false]);
  });
  it('開くとき：レイヤーの画素は複製して持つ（読んだ値を書き換えない）。作業中のレイヤーが選ばれている', () => {
    const lo = randomPixels(16, rng(1));
    const copy = new Uint8ClampedArray(lo.data);
    const s = new PaintSession(16, undefined, { layers: { active: 1, layers: [
      { name: '下', visible: true, opacity: 100, pixels: lo, recipe: null },
      { name: '上', visible: true, opacity: 80, pixels: randomPixels(16, rng(2)), recipe: null },
    ] } });
    s.selectLayer(0);
    s.setColor('primary', COLORS['b']!);
    dot(s, 0, 0);
    expect(lo.data).toEqual(copy);
    expect(s.layerTotal).toBe(2);
    expect(layerList(s.doc, '')[1]!.opacity).toBe(80);
  });
});

describe('置いているものがあるまま、一覧・ショートカットで操作する：利用者が選んだレイヤーに効く（確定で入る「スタンプ」で番号がずれない）', () => {
  const art = fromTable(['rr', 'rr']);
  /** 3 枚（レイヤー 1・2・3）で、レイヤー 1 を作業中にして、スタンプを置いた状態。確定すると、レイヤー 1 の上に「スタンプ」が入り、上の行の番号が 1 つずれる。 */
  const setup = () => {
    const s = fresh();
    s.placeToNewLayer = true;
    s.addLayer();
    s.addLayer();
    s.selectLayer(0);
    s.placeStamp(art, 'あ', { x: 8, y: 8 });
    expect(s.doc.placed).not.toBeNull();
    return s;
  };
  const idOf = (s: PaintSession, name: string) => s.layerRows.find((l) => l.name === name)!.id;
  const at = (s: PaintSession, name: string) => s.layerRows.findIndex((l) => l.name === name);

  it('選ぶ：「レイヤー 3」を選ぶと、作業中になるのはレイヤー 3', () => {
    const s = setup();
    s.selectLayer(2); // 確定前の番号
    expect(s.layerRows[s.activeLayer]!.name).toBe('レイヤー 3');
    expect(names(s)).toContain('スタンプ');
  });
  it('目：レイヤー 3 の表示を切り替えると、レイヤー 3 だけが非表示になる', () => {
    const s = setup();
    s.toggleLayerVisible(2);
    expect(s.layerRows.filter((l) => !l.visible).map((l) => l.name)).toEqual(['レイヤー 3']);
  });
  it('不透明度：最初の 1 目盛りも、残りも、レイヤー 3 に効く', () => {
    const s = setup();
    s.setLayerOpacity(2, 60, true); // 確定の前の番号で、レイヤー 3 へ
    expect(s.layerRows.map((l) => [l.name, l.opacity]).filter(([, o]) => o !== 100)).toEqual([['レイヤー 3', 60]]);
    // 作業中のレイヤー（レイヤー 1）の不透明度を、動かしながら（画面は、そのつど作業中の番号を渡す）
    const t = setup();
    t.setLayerOpacity(t.activeLayer, 80, false);
    t.setLayerOpacity(t.activeLayer, 60, true);
    expect(t.layerRows.map((l) => [l.name, l.opacity]).filter(([, o]) => o !== 100)).toEqual([['レイヤー 1', 60]]);
  });
  it('名前・削除：レイヤー 3 に効く', () => {
    const s = setup();
    s.renameLayer(2, 'L');
    expect(s.layerRows.map((l) => l.name)).toEqual(['レイヤー 1', 'スタンプ', 'レイヤー 2', 'L']);
    const t = setup();
    t.deleteLayer(2);
    expect(t.layerRows.map((l) => l.name)).toEqual(['レイヤー 1', 'スタンプ', 'レイヤー 2']);
  });
  it('Alt+] ：確定の前の並びで 1 つ上（レイヤー 2）に替わる。一覧の ↑ と同じ行き先で、「スタンプ」には止まらない', () => {
    const s = setup();
    s.stepLayer(1);
    expect(s.layerRows[s.activeLayer]!.name).toBe('レイヤー 2');
    const t = setup();
    t.selectLayer(1); // 一覧の ↑（確定の前の番号）
    expect(t.layerRows[t.activeLayer]!.name).toBe('レイヤー 2');
  });
  it('端での Alt+[ ／ ] は、置いているものを確定せず、知らせるだけ', () => {
    const s = fresh();
    s.placeToNewLayer = true;
    s.placeStamp(art, 'あ', { x: 8, y: 8 });
    const n = s.history.count;
    expect(s.stepLayer(1)).toBe(true);
    expect(s.stepLayer(-1)).toBe(true);
    expect(s.doc.placed).not.toBeNull();
    expect(s.history.count).toBe(n);
    expect(s.layerTotal).toBe(1);
  });
  it('下と結合・複製・並べ替え・追加は、確定の前に作業中だったレイヤー（レイヤー 1）に効く', () => {
    const a = setup();
    const id1 = idOf(a, 'レイヤー 1');
    a.duplicateLayer();
    expect(a.layerRows.find((l) => l.id === id1)).toBeDefined();
    expect(names(a)).toContain('レイヤー 1 のコピー');
    const b = setup();
    b.moveLayer(1); // レイヤー 1 を 1 つ上へ：スタンプの上へ
    expect(names(b).slice(0, 2)).toEqual(['スタンプ', 'レイヤー 1']);
    const c = setup();
    c.mergeDownLayer(); // レイヤー 1 は、いちばん下：断る
    expect(c.layerNote).toMatch(/いちばん下/);
    const d = setup();
    d.addLayer();
    expect(at(d, 'レイヤー 1')).toBeLessThan(at(d, 'レイヤー 4'));
  });
  it('文字を置いているときも同じ', () => {
    const s = fresh();
    s.placeToNewLayer = true;
    s.glyphMaker = () => fromTable(['rrr', 'rrr']);
    s.addLayer();
    s.addLayer();
    s.selectLayer(0);
    s.startText(2, 2);
    s.editText({ text: 'あ' });
    s.toggleLayerVisible(2);
    expect(s.layerRows.filter((l) => !l.visible).map((l) => l.name)).toEqual(['レイヤー 3']);
  });
});

describe('非表示のレイヤーに描く：見えないと知らせる（状態から決まる）', () => {
  const msgs = (s: PaintSession) => {
    const out: string[] = [];
    s.onAnnounce = (m) => out.push(m);
    return out;
  };
  it('描き始めに 1 回だけ。同じレイヤーで続けても出さない。表示にしたら解除、また非表示にして描けば、また出る', () => {
    const s = fresh();
    s.addLayer();
    s.toggleLayerVisible(1);
    const out = msgs(s);
    dot(s, 1, 1);
    expect(out.filter((m) => /非表示（か不透明度 0）です/.test(m)).length).toBe(1);
    dot(s, 2, 2);
    expect(out.filter((m) => /非表示（か不透明度 0）です/.test(m)).length).toBe(1);
    s.toggleLayerVisible(1);
    dot(s, 3, 3);
    expect(out.filter((m) => /非表示（か不透明度 0）です/.test(m)).length).toBe(1);
    s.toggleLayerVisible(1);
    dot(s, 4, 4);
    expect(out.filter((m) => /非表示（か不透明度 0）です/.test(m)).length).toBe(2);
  });
  it('不透明度 0 も同じ。見えているレイヤー・スポイト・選択では出ない', () => {
    const s = fresh();
    s.addLayer();
    s.setLayerOpacity(1, 0, true);
    const out = msgs(s);
    s.setTool('picker');
    dot(s, 1, 1);
    s.setTool('select');
    dot(s, 1, 1);
    expect(out.some((m) => /描いても見えません/.test(m))).toBe(false);
    s.setTool('fill');
    dot(s, 1, 1);
    expect(out.some((m) => /描いても見えません/.test(m))).toBe(true);
    expect(s.activeInvisible).toBe(true);
  });
  it('置き先の注意：8 枚で作業中が非表示なら、確定しても見えないと出る', () => {
    const s = fresh();
    s.placeToNewLayer = true;
    for (let i = 1; i < MAX_LAYERS; i++) s.addLayer();
    s.toggleLayerVisible(s.activeLayer);
    s.placeStamp(fromTable(['rr', 'rr']), 'あ', { x: 8, y: 8 });
    expect(s.placedLayerNote).toMatch(/8 枚/);
    expect(s.placedLayerNote).toMatch(/非表示/);
    const t = fresh();
    t.placeToNewLayer = true;
    for (let i = 1; i < MAX_LAYERS; i++) t.addLayer();
    t.placeStamp(fromTable(['rr', 'rr']), 'あ', { x: 8, y: 8 });
    expect(t.placedLayerNote).toMatch(/8 枚/);
    expect(t.placedLayerNote).not.toMatch(/非表示/);
  });
});

describe('不透明度の途中の手が、ほかの手のあとで余分な 1 手を積まない', () => {
  it('動かして元の値に戻し、離す前に置いているものを動かしても、「レイヤーの不透明度」の手は 1 つだけ（積まれるなら変わっている場合だけ）', () => {
    const s = fresh();
    s.addLayer();
    s.placeStamp(fromTable(['rr', 'rr']), 'あ', { x: 8, y: 8 });
    s.setLayerOpacity(1, 50, false);
    s.setLayerOpacity(1, 100, false); // 元の値に戻した（change が出ない）
    const n = s.history.count;
    s.nudgePlaced(1, 0);
    s.commitPlaced();
    const labels: string[] = [];
    for (let i = 0; i < 6 && s.history.canUndo; i++) {
      labels.push(s.history.undoLabel!);
      s.undo();
    }
    expect(labels.filter((l) => /不透明度/.test(l)).length).toBe(0);
    expect(n).toBeGreaterThan(0);
  });
  it('動かして別の値のまま、矢印キーで選択を動かすと、不透明度の手が先に積まれ、その手は正しい前の状態を持つ', () => {
    const s = fresh();
    s.addLayer();
    s.setTool('select');
    s.pointerDown(P(0, 0));
    s.pointerMove(P(3, 3));
    s.pointerUp(P(3, 3));
    s.setLayerOpacity(1, 40, false);
    s.key(key('ArrowRight'));
    expect(s.layerRows[1]!.opacity).toBe(40);
    s.undo(); // 選択の移動
    expect(s.layerRows[1]!.opacity).toBe(40);
    s.undo(); // 不透明度
    expect(s.layerRows[1]!.opacity).toBe(100);
  });
});

describe('非表示のレイヤーに描く知らせ：誤報と取りこぼし（見直し 2 回目）', () => {
  const lastMsgs = (s: PaintSession) => {
    const out: string[] = [];
    s.onAnnounce = (m) => out.push(m);
    return out;
  };
  const hiddenNote = (out: string[]) => out.filter((m) => /描いても見えません/.test(m)).length;
  const art2 = fromTable(['rr', 'rr']);
  it('置き先がオンなら、スタンプは見える新しいレイヤーに入る：非表示の作業中のレイヤーでも「描いても見えません」は出さず、印も使い切らない', () => {
    const s = fresh();
    s.addLayer();
    s.toggleLayerVisible(1);
    s.placeToNewLayer = true;
    const out = lastMsgs(s);
    s.placeStamp(art2, 'あ', { x: 8, y: 8 });
    expect(hiddenNote(out)).toBe(0);
    expect(out.some((m) => /確定しても見えません/.test(m))).toBe(false);
    s.commitPlaced();
    // 確定した「スタンプ」は見える。続けて鉛筆で描いても、見えるレイヤーなので出ない
    s.setTool('pencil');
    dot(s, 1, 1);
    expect(hiddenNote(out)).toBe(0);
  });
  it('置き先がオフで非表示のレイヤーに焼き込むときは、置くときの読み上げに添える（上書きされない）。そのあと鉛筆で描けば、知らせが 1 回届く', () => {
    const s = fresh();
    s.addLayer();
    s.toggleLayerVisible(1);
    s.placeToNewLayer = false;
    const out = lastMsgs(s);
    s.placeStamp(art2, 'あ', { x: 8, y: 8 });
    expect(out.at(-1)).toMatch(/置きました.*確定しても見えません/);
    s.commitPlaced();
    s.setTool('pencil');
    dot(s, 1, 1);
    expect(hiddenNote(out)).toBe(1);
  });
  it('元に戻す・やり直すで、印が解除される：同じ状況をやり直して描けば、また知らせる', () => {
    const s = fresh();
    s.addLayer();
    s.toggleLayerVisible(1);
    const out = lastMsgs(s);
    dot(s, 1, 1);
    expect(hiddenNote(out)).toBe(1);
    s.undo();
    s.undo();
    s.redo();
    dot(s, 2, 2);
    expect(hiddenNote(out)).toBe(2);
  });
});

describe('不透明度の途中の手と、置く操作・削除の確認（見直し 2 回目）', () => {
  it('不透明度を動かしている途中で、スタンプを置くと、先に不透明度の手が積まれる（置く手のあとに、前の状態の古い手が積まれない）', () => {
    const s = fresh();
    s.addLayer();
    s.setLayerOpacity(1, 50, false);
    expect(s.opacityPending).toBe(true);
    const n = s.history.count;
    s.placeStamp(fromTable(['rr', 'rr']), 'あ', { x: 8, y: 8 });
    expect(s.opacityPending).toBe(false);
    expect(s.history.count).toBe(n + 2);
    s.undo();
    expect(s.doc.placed).toBeNull();
    expect(s.layerRows[1]!.opacity).toBe(50);
    s.undo();
    expect(s.layerRows[1]!.opacity).toBe(100);
  });
  it('削除の確認の前に、置いているものを確定する：空のレイヤーに置いたものは、確定のあとは中身になる（確認が出る）', () => {
    const s = fresh();
    s.placeToNewLayer = false;
    s.addLayer();
    s.placeStamp(fromTable(['rr', 'rr']), 'あ', { x: 8, y: 8 });
    expect(s.isLayerBlank(s.activeLayer)).toBe(true); // 確定の前は、まだ空
    s.commitPending();
    expect(s.doc.placed).toBeNull();
    expect(s.isLayerBlank(s.activeLayer)).toBe(false);
  });
});
