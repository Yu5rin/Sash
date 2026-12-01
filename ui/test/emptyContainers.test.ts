// 空だと Excel が読み込めない入れ物（contextMenus・tabs・contextualTabs・commands）が、出力に残らないことのテスト（0.5.4）。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { copy, cut, paste, removeSelected } from '../src/clipboard';
import { drop, endDrag, startDrag } from '../src/dnd';
import { lint, type LintContext } from '../src/lint';
import { elementAt, emptyContainers, parseXml, pathOf, pruneEmptyContainers, type Path } from '../src/model';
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

describe('2007 形式の文書には、2010 以降だけの入れ物を作らない', () => {
  const NS07 = 'http://schemas.microsoft.com/office/2006/01/customui';
  const open07 = () => app.open({ path: 'old.xlam', parts: [{ version: 'office2007', xml: `<customUI xmlns="${NS07}"><ribbon><tabs><tab id="t1" label="T1" /></tabs></ribbon></customUI>`, images: [] }] });

  it('2010 形式でコピーした右クリックメニューは、貼り付けを断る（文書は変わらない）', () => {
    store().select(at('[idMso="ContextMenuCell"]'), 'tree');
    expect(copy()).toBe(true);
    open07();
    const before = store().text;
    store().select([], 'tree');
    expect(paste()).toBe(false);
    expect(store().text).toBe(before);
    expect(store().text).not.toContain('contextMenus');
  });

  it('右クリックメニューの一覧へのドロップも、Backstage へのドロップも、文書を変えない', () => {
    open07();
    const before = store().text;
    startDrag({ dataTransfer: null } as unknown as DragEvent, { kind: 'new', tag: 'contextMenu' });
    drop('contextMenus', 0, 'palette' as never);
    startDrag({ dataTransfer: null } as unknown as DragEvent, { kind: 'new', tag: 'backstage' });
    drop('backstage', 0, 'canvas');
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
