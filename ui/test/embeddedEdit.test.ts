// 設定済み（埋め込み済み）のアイコンを描いて編集する入口と、その保存（SPEC §25.15）。
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { canEditIcon, editIconHint, iconEditPlan } from '../src/icon/editIcon';
import { buildEntry, dataUrlToPixels, fitToCanvas, freeImageName, nearestCanvas, usageCount } from '../src/icon/paint/embeddedEdit';
import { createPixels, getPixel, setPixel, type Pixels } from '../src/icon/paint/pixels';
import { elementAt, pathOf, setAttr } from '../src/model';
import { mountInspector } from '../src/views/inspector';
import { encodePng } from '../src/icon/paint/png';

const NS = 'http://schemas.microsoft.com/office/2009/07/customui';
const XML = `<customUI xmlns="${NS}">
  <ribbon>
    <tabs>
      <tab id="t" label="T">
        <group id="g" label="G">
          <button id="b1" label="A" image="img_a" />
          <button id="b2" label="B" image="img_a" />
          <button id="b3" label="C" imageMso="HappyFace" />
          <button id="b4" label="D" getImage="cb" />
          <button id="b5" label="E" />
          <button id="b6" label="F" image="missing" />
          <splitButton id="sp"><button id="spb" label="S" image="img_a" /><menu id="spm"><button id="spi" label="i" /></menu></splitButton>
        </group>
      </tab>
    </tabs>
  </ribbon>
</customUI>
`;

const pic = (w: number, h: number, fill = true): Pixels => {
  const px = createPixels(w, h);
  if (fill) for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) setPixel(px, x, y, { r: 200, g: 20, b: 20, a: 255 });
  return px;
};
const url = (px: Pixels) => `data:image/png;base64,${btoa(String.fromCharCode(...encodePng(px)))}`;

describe('サイズ合わせ', () => {
  it('16／32／64 の正方形は、そのまま（変えない）', () => {
    for (const n of [16, 32, 64]) {
      const f = fitToCanvas(pic(n, n));
      expect(f.resized).toBe(false);
      expect(f.canvas).toBe(n);
      expect(f.pixels.width).toBe(n);
    }
  });

  it('それ以外は、最も近いキャンバスへ（24→32、48→64、128→64、20→16）', () => {
    expect(nearestCanvas(24)).toBe(32);
    expect(nearestCanvas(20)).toBe(16);
    expect(nearestCanvas(48)).toBe(64);
    expect(nearestCanvas(128)).toBe(64);
    expect(nearestCanvas(8)).toBe(16);
    const f = fitToCanvas(pic(24, 24));
    expect(f).toMatchObject({ canvas: 32, resized: true, from: { width: 24, height: 24 } });
    expect(f.pixels.width).toBe(32);
  });

  it('整数倍に拡大するときは最近傍（ドットを保つ）、それ以外はなめらか', () => {
    expect(fitToCanvas(pic(8, 8)).mode).toBe('nearest');
    expect(fitToCanvas(pic(24, 24)).mode).toBe('smooth');
    expect(fitToCanvas(pic(128, 128)).mode).toBe('smooth');
    // 最近傍：8→16 の 2 倍で、画素が 2×2 に増えるだけ
    const px = pic(8, 8, false);
    setPixel(px, 3, 3, { r: 255, g: 0, b: 0, a: 255 });
    const f = fitToCanvas(px);
    for (const [x, y] of [[6, 6], [7, 6], [6, 7], [7, 7]] as const) expect(getPixel(f.pixels, x, y).a).toBe(255);
    expect(getPixel(f.pixels, 5, 6).a).toBe(0);
  });

  it('透明を保つ：透明の縁は透明のまま、中の不透明は不透明のまま', () => {
    const f = fitToCanvas(pic(48, 48));
    expect(getPixel(f.pixels, 0, 0).a).toBe(0);
    expect(getPixel(f.pixels, 32, 32).a).toBe(255);
    const f2 = fitToCanvas(pic(24, 24));
    expect(getPixel(f2.pixels, 0, 0).a).toBe(0);
    expect(getPixel(f2.pixels, 16, 16).a).toBe(255);
  });

  it('正方形でなければ、比を保って透明の余白で正方形にする', () => {
    const f = fitToCanvas(pic(32, 16));
    expect(f.canvas).toBe(32);
    expect(f.pixels.width).toBe(32);
    // 長い辺がすでに 32 なので、拡大縮小はなく、余白を足すだけ
    expect(f.resized).toBe(false);
    expect(f.padded).toBe(true);
    expect(getPixel(f.pixels, 16, 2).a).toBe(0);
    expect(getPixel(f.pixels, 16, 16).a).toBe(255);
  });
});

describe('サイズ合わせ：余白だけの長方形', () => {
  it('長い辺が 16／32／64 の長方形は、拡大縮小せず、余白を足すだけ（画素はそのまま）', () => {
    const px = pic(16, 8);
    setPixel(px, 3, 3, { r: 1, g: 2, b: 3, a: 255 });
    const f = fitToCanvas(px);
    expect(f).toMatchObject({ canvas: 16, resized: false, padded: true, mode: null });
    // 縦は (16-8)/2 = 4 だけ下がる
    expect(getPixel(f.pixels, 3, 7)).toEqual({ r: 1, g: 2, b: 3, a: 255 });
  });

  it('長い辺が 16／32／64 でない長方形は、拡大縮小もする（余白も足す）', () => {
    const f = fitToCanvas(pic(24, 12));
    expect(f).toMatchObject({ canvas: 32, resized: true, padded: true });
  });

  it('正方形の 16／32／64 は、余白も拡大縮小もない', () => {
    expect(fitToCanvas(pic(32, 32))).toMatchObject({ resized: false, padded: false });
  });
});

describe('構文エラー中の入口', () => {
  it('XML に構文エラーがあるときは、編集の入口を断る（理由つき）', () => {
    app.open({ path: 't.xlam', parts: [{ version: 'office2010', xml: XML, images: [{ id: 'img_a', contentType: 'image/png', base64: url(pic(16, 16)).split(',')[1]! }] }] });
    const p = pathOf(app.store!.doc.querySelector('[id="b1"]')!);
    expect(canEditIcon(p)).toBe(true);
    app.store!.setText(XML.replace('</customUI>', '<broken'));
    expect(app.store!.syncError).toBeTruthy();
    expect(canEditIcon(p)).toBe(false);
    expect(editIconHint(p)).toContain('構文エラー');
  });
});

describe('埋め込み画像の保存', () => {
  it('buildEntry：PNG を読み戻すと同じ絵。加工し直せる元画像と、描いた絵の印がつく', async () => {
    const px = pic(16, 16);
    setPixel(px, 4, 4, { r: 10, g: 20, b: 30, a: 77 });
    const e = buildEntry('img_x', px, 16);
    const back = await dataUrlToPixels(e.dataUrl);
    expect(back.width).toBe(16);
    expect(getPixel(back, 4, 4)).toEqual({ r: 10, g: 20, b: 30, a: 77 });
    expect(e.isNew).toBe(true);
    expect(e.edit!.options).toMatchObject({ paint: { v: 1, canvas: 16 }, padding: 0, shape: 'none', badge: 'none' });
    expect(e.edit!.source.size).toBeGreaterThan(0);
  });

  it('freeImageName と使用箇所の数', () => {
    expect(freeImageName('a', new Set(['a', 'a_2']))).toBe('a_3');
    expect(freeImageName('b', new Set(['a']))).toBe('b');
    const doc = new DOMParser().parseFromString(XML, 'application/xml');
    expect(usageCount(doc, 'img_a')).toBe(3);
    expect(usageCount(doc, 'none')).toBe(0);
  });

  beforeEach(() => {
    app.open({ path: 't.xlam', parts: [{ version: 'office2010', xml: XML, images: [{ id: 'img_a', contentType: 'image/png', base64: url(pic(16, 16)).split(',')[1]! }] }] });
  });

  it('上書き：同じ id の画像が置き換わり、1 回の元に戻すで前の絵に戻る（使う要素はそのまま）', () => {
    const store = app.store!;
    const before = store.images.get('img_a')!.dataUrl;
    const next = buildEntry('img_a', pic(32, 32), 32);
    store.addImage(next, '描き直す');
    expect(store.images.get('img_a')!.dataUrl).toBe(next.dataUrl);
    expect(store.images.get('img_a')!.edit).toBeDefined();
    expect(usageCount(store.doc, 'img_a')).toBe(3);
    store.undo();
    expect(store.images.get('img_a')!.dataUrl).toBe(before);
    expect(store.images.size).toBe(1);
  });

  it('別の名前で保存：新しい画像を足し、選んだ要素だけ付け替える。1 回の元に戻すで両方戻る', () => {
    const store = app.store!;
    const target = pathOf(store.doc.querySelector('[id="b1"]')!);
    const done = buildEntry('img_a_2', pic(16, 16), 16);
    const ok = store.addImageAndApply(done, (doc) => {
      const e = elementAt(doc, target)!;
      setAttr(e, 'imageMso', null);
      setAttr(e, 'image', 'img_a_2');
      return undefined;
    }, '別の名前');
    expect(ok).toBe(true);
    expect(store.doc.querySelector('[id="b1"]')!.getAttribute('image')).toBe('img_a_2');
    expect(store.doc.querySelector('[id="b2"]')!.getAttribute('image')).toBe('img_a');
    expect(store.images.has('img_a')).toBe(true);
    store.undo();
    expect(store.doc.querySelector('[id="b1"]')!.getAttribute('image')).toBe('img_a');
    expect(store.images.has('img_a_2')).toBe(false);
  });

  it('imageMso の取り込み：新しい画像を作り、imageMso が image に付け替わる（1 つの履歴）', () => {
    const store = app.store!;
    const target = pathOf(store.doc.querySelector('[id="b3"]')!);
    store.addImageAndApply(buildEntry('img_HappyFace', pic(64, 64), 64), (doc) => {
      const e = elementAt(doc, target)!;
      setAttr(e, 'imageMso', null);
      setAttr(e, 'image', 'img_HappyFace');
      return undefined;
    });
    const b3 = store.doc.querySelector('[id="b3"]')!;
    expect(b3.hasAttribute('imageMso')).toBe(false);
    expect(b3.getAttribute('image')).toBe('img_HappyFace');
    store.undo();
    expect(store.doc.querySelector('[id="b3"]')!.getAttribute('imageMso')).toBe('HappyFace');
    expect(store.images.has('img_HappyFace')).toBe(false);
  });
});

describe('編集の入口', () => {
  beforeEach(() => {
    app.open({ path: 't.xlam', parts: [{ version: 'office2010', xml: XML, images: [{ id: 'img_a', contentType: 'image/png', base64: url(pic(16, 16)).split(',')[1]! }] }] });
    app.info = { ...app.info, excelInstalled: false };
  });
  const at = (id: string) => pathOf(app.store!.doc.querySelector(`[id="${id}"]`)!);

  it('埋め込み画像（edit の有無によらず）は編集できる。分割ボタンは中のボタンの画像', () => {
    expect(app.store!.images.get('img_a')!.edit).toBeUndefined();
    expect(iconEditPlan(at('b1'))).toMatchObject({ plan: { kind: 'image', id: 'img_a' } });
    const sp = iconEditPlan(at('sp'));
    expect('plan' in sp && sp.plan.target).toEqual(at('spb'));
  });

  it('できないときは、理由が出る（アイコンなし・VBA・見つからない画像・アイコンを持てない要素・Excel なしの imageMso）', () => {
    expect(editIconHint(at('b5'))).toContain('アイコンが設定されていません');
    expect(editIconHint(at('b4'))).toContain('VBA');
    expect(editIconHint(at('b6'))).toContain('見つかりません');
    expect(editIconHint(at('t'))).toContain('アイコンを持てる');
    expect(editIconHint(at('b3'))).toContain('Excel');
    expect(canEditIcon(at('b3'))).toBe(false);
    app.info = { ...app.info, excelInstalled: true };
    expect(iconEditPlan(at('b3'))).toMatchObject({ plan: { kind: 'mso', name: 'HappyFace' } });
    expect(editIconHint(null)).toBeDefined();
  });
});

describe('インスペクタの［描いて編集…］', () => {
  let insp: HTMLElement;
  beforeAll(() => {
    insp = document.createElement('div');
    document.body.append(insp);
    mountInspector(insp, { pickIdMso: () => undefined, pickImageMso: () => undefined, editImage: () => undefined });
  });
  afterEach(() => localStorage.clear());
  beforeEach(() => {
    app.open({ path: 't.xlam', parts: [{ version: 'office2010', xml: XML, images: [{ id: 'img_a', contentType: 'image/png', base64: url(pic(16, 16)).split(',')[1]! }] }] });
  });
  const select = (id: string) => app.store!.select(pathOf(app.store!.doc.querySelector(`[id="${id}"]`)!), 'canvas');

  it('edit が無い埋め込み画像でも、［描いて編集…］と見本のボタンが出る（［加工し直す］は出ない）', () => {
    select('b1');
    expect(insp.querySelector('[data-act="paint-edit"]')).not.toBeNull();
    expect(insp.querySelector('[data-act="paint-edit-thumb"]')).not.toBeNull();
    expect([...insp.querySelectorAll('button')].some((b) => b.textContent === '加工し直す')).toBe(false);
  });

  it('edit があるときは、［加工し直す］と並べて両方出し、違いをツールチップで説明する', () => {
    const store = app.store!;
    store.addImage({ ...store.images.get('img_a')!, edit: { source: new Blob(['x']), sourceName: 'a.png', options: {} } });
    select('b1');
    const paint = insp.querySelector<HTMLButtonElement>('[data-act="paint-edit"]')!;
    const redo = [...insp.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '加工し直す')!;
    expect(paint.title).toContain('今の絵');
    expect(redo.title).toContain('元画像と設定');
  });

  it('imageMso では［画像として取り込んで編集…］が出て、Excel がなければ無効（理由つき）', () => {
    app.info = { ...app.info, excelInstalled: false };
    select('b3');
    const b = insp.querySelector<HTMLButtonElement>('[data-act="mso-paint-edit"]')!;
    expect(b).not.toBeNull();
    expect(b.disabled).toBe(true);
    expect(b.title).toContain('Excel');
  });
});

describe('いろいろな要素での入口（書き込み先の決め方は iconTarget.ts のまま）', () => {
  const X = `<customUI xmlns="${NS}">
  <ribbon>
    <tabs>
      <tab id="t" label="T">
        <group id="g" label="G">
          <menu id="m" label="M" image="img_a"><button id="mi" label="項目" image="img_a" /><toggleButton id="mt" label="トグル" image="img_a" /></menu>
          <dialogBoxLauncher><button id="dbl" /></dialogBoxLauncher>
          <splitButton id="spm"><button id="spmb" label="S" image="img_a" /><menu id="spmm"><button id="spmi" label="i" image="img_a" /></menu></splitButton>
        </group>
      </tab>
    </tabs>
  </ribbon>
  <contextMenus><contextMenu idMso="ContextMenuCell"><button id="cb" label="C" image="img_a" /><menu id="cm" label="M"><button id="cmi" label="i" image="img_a" /></menu></contextMenu></contextMenus>
  <backstage>
    <tab id="bt" label="BT"><firstColumn><group id="bg" label="BG"><primaryItem><button id="bb" label="BB" image="img_a" /></primaryItem></group></firstColumn></tab>
    <button id="bs" label="BS" image="img_a" />
  </backstage>
</customUI>
`;
  beforeEach(() => {
    app.open({ path: 't.xlam', parts: [{ version: 'office2010', xml: X, images: [{ id: 'img_a', contentType: 'image/png', base64: url(pic(16, 16)).split(',')[1]! }] }] });
  });
  const at = (id: string) => pathOf(app.store!.doc.querySelector(`[id="${id}"]`)!);

  it('image を持てる要素（メニューの中のボタン・コンテキストメニュー・Backstage のボタン）で、編集の計画が立つ', () => {
    for (const id of ['mi', 'mt', 'm', 'cb', 'cmi', 'bb', 'bs', 'spmb']) {
      expect(canEditIcon(at(id)), id).toBe(true);
    }
  });

  it('分割ボタンは中の先頭のボタンへ。dialogBoxLauncher の中のボタンは、アイコンを設定できない要素（理由が出る）', () => {
    const sp = iconEditPlan(at('spm'));
    expect('plan' in sp && sp.plan.target).toEqual(at('spmb'));
    expect(canEditIcon(at('dbl'))).toBe(false);
    expect(editIconHint(at('dbl'))).toBeDefined();
  });
});

describe('上書きした画像は、保存で書き込む対象になる', () => {
  it('ブックから読んだ画像（isNew: false）を同じ id で上書きすると、pendingImageChanges に入る。元に戻すと外れる', () => {
    app.open({ path: 't.xlam', parts: [{ version: 'office2010', xml: XML, images: [{ id: 'img_a', contentType: 'image/png', base64: url(pic(16, 16)).split(',')[1]! }] }] });
    const store = app.store!;
    expect(store.pendingImageChanges().add.map((i) => i.id)).not.toContain('img_a');
    store.addImage(buildEntry('img_a', pic(32, 32), 32), '描き直す');
    expect(store.pendingImageChanges().add.map((i) => i.id)).toContain('img_a');
    store.undo();
    expect(store.pendingImageChanges().add.map((i) => i.id)).not.toContain('img_a');
  });
});
