// 空だと Excel が読み込めない入れ物（contextMenus・tabs・contextualTabs・commands）が、出力に残らないことのテスト（0.5.4）。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { copy, cut, paste, removeSelected } from '../src/clipboard';
import { canDropInto, drop, endDrag, startDrag } from '../src/dnd';
import { lint, type LintContext } from '../src/lint';
import { allowedInsertIndex, elementAt, emptyContainers, parseXml, pathOf, pruneEmptyContainers, type Path } from '../src/model';
import { clearToasts } from '../src/shell/toast';

const NS = 'http://schemas.microsoft.com/office/2009/07/customui';
const CTX: LintContext = { version: 'office2010', imageIds: new Set(), knownIdMso: new Set(), missingImageMso: new Set() };
const XML = `<customUI xmlns="${NS}">
  <commands>
    <command idMso="Copy" enabled="false" />
  </commands>
  <ribbon>
    <tabs>
      <tab id="t1" label="T1" />
    </tabs>
    <contextualTabs>
      <tabSet idMso="TabSetChartTools">
        <tab id="t2" label="T2" />
      </tabSet>
    </contextualTabs>
  </ribbon>
  <contextMenus>
    <contextMenu idMso="ContextMenuCell">
      <button id="b1" label="B1" />
    </contextMenu>
    <contextMenu idMso="ContextMenuText">
      <button id="b2" label="B2" />
    </contextMenu>
  </contextMenus>
</customUI>
`;

const store = () => app.store!;
const at = (sel: string): Path => pathOf(store().doc.querySelector(sel)!);
const emptyLintErrors = (doc: Document) => lint(doc, CTX).filter((p) => p.fix === 'removeEmpty');
const has = (tag: string) => store().doc.getElementsByTagNameNS('*', tag).length > 0;

beforeEach(() => {
  app.open({ path: 'test.xlam', parts: [{ version: 'office2010', xml: XML, images: [] }] });
});
afterEach(() => {
  clearToasts();
  endDrag();
});

describe('空の入れ物を残さない', () => {
  it('右クリックメニューを1つずつ削除し、最後の1つで contextMenus ごと消える。選択は親（customUI）に移る', () => {
    store().select(at('[idMso="ContextMenuCell"]'), 'tree');
    removeSelected();
    expect(has('contextMenus')).toBe(true);
    store().select(at('[idMso="ContextMenuText"]'), 'tree');
    removeSelected();
    expect(has('contextMenus')).toBe(false);
    expect(store().text).not.toContain('contextMenus');
    expect(store().selectedElement?.localName).toBe('customUI');
    expect(emptyLintErrors(store().doc)).toEqual([]);
  });

  it('1手で元に戻せ、やり直しでも空が残らない', () => {
    store().select(at('[idMso="ContextMenuCell"]'), 'tree');
    removeSelected();
    store().select(at('[idMso="ContextMenuText"]'), 'tree');
    removeSelected();
    const after = store().text;
    store().undo();
    expect(store().text).toContain('ContextMenuText');
    expect(has('contextMenus')).toBe(true);
    store().redo();
    expect(store().text).toBe(after);
    expect(has('contextMenus')).toBe(false);
  });

  it('複数選択の削除でも消える', () => {
    store().select(at('[idMso="ContextMenuCell"]'), 'tree');
    store().toggleSelect(at('[idMso="ContextMenuText"]'), 'tree');
    removeSelected();
    expect(has('contextMenus')).toBe(false);
    expect(store().selectedElement?.localName).toBe('customUI');
  });

  it('切り取りでも消える（貼り付けで戻せる）', () => {
    store().select(at('[idMso="ContextMenuCell"]'), 'tree');
    store().toggleSelect(at('[idMso="ContextMenuText"]'), 'tree');
    expect(cut()).toBe(true);
    expect(has('contextMenus')).toBe(false);
    store().select([], 'tree');
    expect(paste()).toBe(true);
    expect(emptyLintErrors(store().doc)).toEqual([]);
    expect(has('contextMenu')).toBe(true);
  });

  it('最後のタブを消すと tabs が外れ、ribbon は残る', () => {
    store().select(at('[id="t2"]'), 'tree');
    store().toggleSelect(at('[id="t1"]'), 'tree');
    removeSelected();
    expect(has('tabs')).toBe(false);
    // tabSet は空でも読める（XSD で 0 個以上）ので contextualTabs は残る
    expect(has('contextualTabs')).toBe(true);
    expect(has('ribbon')).toBe(true);
    expect(emptyLintErrors(store().doc)).toEqual([]);
  });

  it('commands の最後の command を消すと commands も外れ、残った選択は同じ要素を指す', () => {
    store().select(at('command'), 'tree');
    store().toggleSelect(at('[id="b2"]'), 'tree');
    // commands が外れると、後ろにある要素のパスが 1 つ前にずれる。選択は同じ要素を指し続ける
    store().edit('other', (doc) => {
      doc.querySelector('command')!.remove();
    });
    expect(has('commands')).toBe(false);
    expect(store().selectedElement?.getAttribute('id')).toBe('b2');
  });

  it('ドロップが断られたときは、文書も contextMenus も変わらない', () => {
    // contextMenus を消してから、置けないもの（タブ）を右クリックメニューの一覧へ落とす
    store().edit('other', (doc) => {
      doc.querySelector('contextMenus')!.remove();
    });
    store().select(at('[id="t1"]'), 'tree');
    startDrag({ dataTransfer: null } as unknown as DragEvent, { kind: 'move', path: at('[id="t1"]') });
    drop('contextMenus', 0, 'tree');
    expect(has('contextMenus')).toBe(false);
  });

  it('編集の前から空だったものは、関係のない編集で勝手に消さない（Lint が知らせる）', () => {
    const r = parseXml(`<customUI xmlns="${NS}"><ribbon><tabs><tab id="t" label="T" /></tabs></ribbon><contextMenus /></customUI>`);
    if (!r.ok) throw new Error(r.message);
    app.open({ path: 'x.xlam', parts: [{ version: 'office2010', xml: `<customUI xmlns="${NS}"><ribbon><tabs><tab id="t" label="T" /></tabs></ribbon><contextMenus /></customUI>`, images: [] }] });
    store().edit('other', (doc) => {
      doc.querySelector('tab')!.setAttribute('label', 'U');
    });
    expect(has('contextMenus')).toBe(true);
    expect(emptyContainers(store().doc).size).toBe(1);
  });
});

describe('2007 形式の文書には、2010 以降だけの要素・属性を置かない', () => {
  const NS07 = 'http://schemas.microsoft.com/office/2006/01/customui';
  const open07 = (inner = '<ribbon><tabs><tab id="t1" label="T1" /></tabs></ribbon>') =>
    app.open({ path: 'old.xlam', parts: [{ version: 'office2007', xml: `<customUI xmlns="${NS07}">${inner}</customUI>`, images: [] }] });
  const open10 = (inner: string) =>
    app.open({ path: 'new.xlam', parts: [{ version: 'office2010', xml: `<customUI xmlns="${NS}">${inner}</customUI>`, images: [] }] });
  const SRC10 = '<ribbon><tabs><tab id="t1" label="T1"><group id="g1" label="G" autoScale="false"><button id="b1" label="B" /></group></tab></tabs></ribbon>'
    + '<backstage><tab id="bs1" label="情報" /></backstage>'
    + '<contextMenus><contextMenu idMso="ContextMenuCell"><button id="c1" label="C" /></contextMenu></contextMenus>';

  /** 2010 形式の文書で sel を選んでコピーし、2007 形式の文書を開いて、where を選んで貼り付ける。貼り付けの結果と、文書が変わらなかったか。 */
  const pasteInto07 = (sel: string, where: 'none' | 'root' | 'tab') => {
    open10(SRC10);
    store().select(at(sel), 'tree');
    expect(copy()).toBe(true);
    open07();
    const before = store().text;
    if (where === 'none') store().select(null, 'tree');
    else store().select(where === 'root' ? [] : at('[id="t1"]'), 'tree');
    const ok = paste();
    return { ok, same: store().text === before, text: store().text };
  };

  it.each([
    ['contextMenus 全体', 'contextMenus'],
    ['backstage', 'backstage'],
    ['contextMenu', 'contextMenu'],
  ])('2010 形式でコピーした %s は、選択なし・customUI・タブのどれを選んでも、2007 形式への貼り付けを断る（文書は変わらない）', (_n, sel) => {
    for (const where of ['none', 'root', 'tab'] as const) {
      const r = pasteInto07(sel, where);
      expect(r.ok, `${sel} / ${where}`).toBe(false);
      expect(r.same, `${sel} / ${where}`).toBe(true);
    }
  });

  it('2010 以降にしかない属性（group の autoScale）を持つグループも、2007 形式への貼り付けを断る', () => {
    const r = pasteInto07('[id="g1"]', 'tab');
    expect(r.ok).toBe(false);
    expect(r.same).toBe(true);
  });

  it('2007 形式にもあるもの（contextualTabs の tabSet）は、2007 形式でも貼り付けられる', () => {
    open07('<ribbon><contextualTabs><tabSet idMso="TabSetChartTools"><tab id="tc" label="C" /></tabSet></contextualTabs></ribbon>');
    store().select(at('tabSet'), 'tree');
    expect(copy()).toBe(true);
    expect(paste()).toBe(true);
    expect(store().doc.querySelectorAll('tabSet')).toHaveLength(2);
  });

  it('2007 形式にもある属性（dynamicMenu の invalidateContentOnDrop）は、2007 形式でもコピー・切り取りして貼り付けられ、Lint もエラーにしない', () => {
    open07('<ribbon><tabs><tab id="t1" label="T1"><group id="g1" label="G"><dynamicMenu id="d1" label="D" getContent="f" invalidateContentOnDrop="true" /></group></tab></tabs></ribbon>');
    store().select(at('dynamicMenu'), 'tree');
    expect(copy()).toBe(true);
    expect(paste()).toBe(true);
    expect(store().doc.querySelectorAll('dynamicMenu')).toHaveLength(2);
    store().select(at('dynamicMenu'), 'tree');
    expect(cut()).toBe(true);
    expect(store().doc.querySelectorAll('dynamicMenu')).toHaveLength(1);
    expect(paste()).toBe(true);
    expect(store().doc.querySelectorAll('dynamicMenu')).toHaveLength(2);
    expect(lint(store().doc, { ...CTX, version: 'office2007' }).filter((p) => p.message.includes('2010以降'))).toEqual([]);
  });

  it('allowedInsertIndex 自身も、2007 形式の文書への backstage・contextMenus を断る（canContainEl とは別の、二重の守り）', () => {
    open07();
    const root = store().doc.documentElement;
    expect(allowedInsertIndex(root, 'backstage', 0)).toBeNull();
    expect(allowedInsertIndex(root, 'contextMenus', 0)).toBeNull();
    expect(allowedInsertIndex(root, 'commands', 0)).not.toBeNull();
    open10('<ribbon />');
    expect(allowedInsertIndex(store().doc.documentElement, 'backstage', 1)).not.toBeNull();
  });

  it('2010 形式の文書では、今までどおり貼り付けられる', () => {
    open10(SRC10);
    store().select(at('contextMenu'), 'tree');
    expect(copy()).toBe(true);
    expect(paste()).toBe(true);
    expect(store().doc.querySelectorAll('contextMenu')).toHaveLength(2);
    store().select(at('[id="g1"]'), 'tree');
    expect(copy()).toBe(true);
    expect(paste()).toBe(true);
    expect(store().doc.querySelectorAll('group[autoScale]')).toHaveLength(2);
  });

  it('ドロップ：customUI の行へ Backstage・contextMenus を落とせず（canDropInto も false）、文書は変わらない。2010 形式では落とせる', () => {
    open07();
    const before = store().text;
    const root = store().doc.documentElement;
    for (const tag of ['backstage', 'contextMenus', 'contextMenu']) {
      startDrag({ dataTransfer: null } as unknown as DragEvent, { kind: 'new', tag });
      expect(canDropInto(store().doc, root), tag).toBe(false);
      drop([], 0, 'tree');
    }
    drop('contextMenus', 0, 'tree');
    drop('backstage', 0, 'tree');
    expect(store().text).toBe(before);
    open10('<ribbon><tabs><tab id="t1" label="T1" /></tabs></ribbon>');
    startDrag({ dataTransfer: null } as unknown as DragEvent, { kind: 'new', tag: 'backstage' });
    expect(canDropInto(store().doc, store().doc.documentElement)).toBe(true);
    drop([], 1, 'tree');
    expect(has('backstage')).toBe(true);
  });

  it('ドロップ（移動・まとめて移動）：2007 形式の文書で backstage・contextMenus を customUI の先頭へ動かそうとしても、動かない', () => {
    open07('<ribbon><tabs><tab id="t1" label="T1" /></tabs></ribbon><backstage /><contextMenus />');
    const before = store().text;
    startDrag({ dataTransfer: null } as unknown as DragEvent, { kind: 'move', path: at('backstage') });
    drop([], 0, 'tree');
    expect(store().text).toBe(before);
    const paths = [at('backstage'), at('contextMenus')];
    store().select(paths[0]!, 'tree');
    store().toggleSelect(paths[1]!, 'tree');
    startDrag({ dataTransfer: null } as unknown as DragEvent, { kind: 'move', path: paths[0]!, paths });
    expect(canDropInto(store().doc, store().doc.documentElement)).toBe(false);
    drop([], 0, 'tree');
    expect(store().text).toBe(before);
  });
});

describe('空の入れ物の Lint', () => {
  const run = (body: string) => {
    const r = parseXml(`<customUI xmlns="${NS}">${body}</customUI>`);
    if (!r.ok) throw new Error(r.message);
    return lint(r.doc, CTX).map((p) => `${p.severity}:${p.message}:${p.fix ?? ''}`);
  };

  it('空の contextMenus はエラーで、取り除く直し方が付く', () => {
    expect(run('<contextMenus />')).toEqual(['error:右クリックメニューの一覧が空です。Excel が読み込めません:removeEmpty']);
  });

  it('空の tabs・contextualTabs・commands もエラー', () => {
    const r = run('<commands /><ribbon><tabs /><contextualTabs /></ribbon>');
    expect(r.filter((m) => m.endsWith(':removeEmpty'))).toHaveLength(3);
  });

  it('空でも読める ribbon・qat・tab・contextMenu は何も出さない', () => {
    expect(run('<ribbon><qat /><tabs><tab id="t" label="T" /></tabs></ribbon><contextMenus><contextMenu idMso="ContextMenuCell" /></contextMenus>')).toEqual([]);
  });

  it('［取り除く］の直し方（空を外す）は pruneEmptyContainers と同じ結果になる', () => {
    const r = parseXml(`<customUI xmlns="${NS}"><contextMenus /></customUI>`);
    if (!r.ok) throw new Error(r.message);
    const removed = pruneEmptyContainers(r.doc);
    expect(removed.size).toBe(1);
    expect(elementAt(r.doc, [])!.children.length).toBe(0);
  });

  it('.sash.json の読み込み（replaceAll）で入った空の contextMenus も Lint が見つける', () => {
    app.open({ path: 'test.xlam', parts: [{ version: 'office2010', xml: XML, images: [] }] });
    store().replaceAll(`<customUI xmlns="${NS}"><contextMenus /></customUI>`, []);
    expect(emptyLintErrors(store().doc)).toHaveLength(1);
  });
});
