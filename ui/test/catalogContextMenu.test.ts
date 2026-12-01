// idMso を選ぶ画面の、右クリックメニュー（0.5.4）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app';
import { contextMenuCoverage, contextMenusOf, inContextMenu } from '../src/catalog/contextMenuIndex';
import * as bridge from '../src/bridge';
import { CONTEXT_MENU_JA, catalog, FALLBACK_LABELS, knownIdMso, labelOf, labels, search } from '../src/catalog/catalog';
import { ensureLabels } from '../src/catalog/catalog';
import { CONTEXT_ITEMS, labelNotice, openCatalog } from '../src/dialogs/catalogDialog';

describe('右クリックメニューの中のコントロール', () => {
  it('Cut・Copy・PasteGalleryMini は、右クリックメニューの中のコントロールとして見つかる（Paste は一覧の右クリックメニューには載っていない）', () => {
    expect(inContextMenu('Paste')).toBe(false);
    for (const id of ['Cut', 'Copy', 'PasteGalleryMini']) {
      expect(inContextMenu(id)).toBe(true);
      expect(contextMenusOf(id).length).toBeGreaterThan(0);
      const hit = search(id, (c) => inContextMenu(c.id)).map((c) => c.id);
      expect(hit[0]).toBe(id);
    }
  });

  it('一覧のコントロールは、すべてカタログ（既知の idMso）にある。メニュー名もカタログの右クリックメニューにある', () => {
    const menus = new Set(catalog.filter((c) => c.type === 'contextMenu').map((c) => c.id));
    const cov = contextMenuCoverage();
    expect(cov.total).toBe(menus.size);
    expect(cov.listed).toBeGreaterThan(0);
    expect(cov.listed).toBeLessThan(cov.total); // セルなど、中身が一覧にないメニューがある
    for (const c of catalog) for (const m of contextMenusOf(c.id)) expect(menus.has(m)).toBe(true);
    expect(knownIdMso.has('Cut')).toBe(true);
  });

  it('セル（ContextMenuCell）などの中身は一覧にない（推測で足していない）', () => {
    expect(catalog.some((c) => c.id === 'ContextMenuCell' && c.type === 'contextMenu')).toBe(true);
    expect(contextMenusOf('Cut')).not.toContain('ContextMenuCell');
  });

  it('右クリックメニューの説明は、カタログにあるメニューだけに付く', () => {
    const menus = new Set(catalog.filter((c) => c.type === 'contextMenu').map((c) => c.id));
    // ContextMenuPly は、キャンバスの表にもともとあった名前で、カタログにあるのは ContextMenuWorkbookPly
    for (const id of Object.keys(CONTEXT_MENU_JA).filter((k) => k !== 'ContextMenuPly')) expect(menus.has(id)).toBe(true);
    // 説明で検索できる
    expect(search('グラフの軸', (c) => c.type === 'contextMenu').map((c) => c.id)).toContain('ContextMenuChartAxis');
  });
});

describe('日本語名', () => {
  afterEach(() => labels.clear());

  it('Excel から取れた名前を優先し、取れないときは確実な代わりの名前を返す', () => {
    expect(labelOf('Cut')).toBe(FALLBACK_LABELS['Cut']);
    expect(labelOf('Cut')).toBe('切り取り');
    labels.set('Cut', 'カット');
    expect(labelOf('Cut')).toBe('カット');
    expect(labelOf('ContextMenuCell')).toBeUndefined();
  });

  it('日本語が出ない理由を、状態ごとに出す', () => {
    expect(labelNotice('noExcel', 5, 5)).toContain('Excel が見つからない');
    expect(labelNotice('loading', 5, 5)).toContain('取得しています');
    expect(labelNotice('failed', 5, 5)).toContain('取得できませんでした');
    expect(labelNotice('ok', 3, 10)).toContain('Excel から名前が届いていません');
    expect(labelNotice('ok', 3, 10)).toContain('3 件 / 10 件');
    expect(labelNotice('ok', 0, 10)).toBeNull();
  });
});

describe('画面', () => {
  beforeEach(() => {
    app.info = { ...app.info, excelInstalled: false };
  });
  afterEach(() => {
    // 開いたままの画面を閉じる（同じカタログを二重に開かないため、次の試験で開き直せなくなる）
    for (let i = 0; i < 3; i++) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  const open = async (prefer: string) => {
    openCatalog('idMso', '', () => undefined, prefer);
    await vi.waitFor(() => expect(document.body.querySelector('.catalog-item')).not.toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    return document.body;
  };

  it('「右クリックの中の項目」で絞ると Cut が出て、入っている右クリックメニューも見える', async () => {
    const body = await open(CONTEXT_ITEMS);
    const ids = Array.from(body.querySelectorAll<HTMLElement>('.catalog-item')).map((e) => e.dataset['id']);
    expect(ids).toContain('Cut');
    expect(body.querySelector('.catalog-item[data-id="Cut"] .catalog-menus')?.textContent).toMatch(/ContextMenu/);
    expect(body.querySelector('.catalog-item[data-id="Cut"] .catalog-label')?.textContent).toBe('切り取り');
    expect(body.textContent).toContain('従来型のメニューの中身は一覧になく');
  });

  it('右クリックメニューで絞ると、Excel がないときは日本語名がない理由と説明が出る', async () => {
    const body = await open('contextMenu');
    const cell = body.querySelector('.catalog-item[data-id="ContextMenuCell"]');
    expect(cell?.querySelector('.catalog-label')?.textContent).toBe('（セル）');
    const other = body.querySelector('.catalog-item[data-id="ContextMenuCellLayout"]');
    expect(other?.querySelector('.catalog-label')?.textContent).toBe('日本語名なし');
    expect(body.querySelector('.catalog-status')?.textContent).toContain('Excel が見つからないため取得できません');
  });
});

describe('日本語名の取得（空の結果・失敗）', () => {
  afterEach(() => {
    for (let i = 0; i < 3; i++) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.body.replaceChildren();
    labels.clear();
    vi.restoreAllMocks();
  });

  it('1 件も取れなかったときは「取得できませんでした」と出し、「取得しています」のまま止まらない。次に開くと取り直す', async () => {
    app.info = { ...app.info, excelInstalled: true };
    const spy = vi.spyOn(bridge, 'invoke').mockResolvedValue({} as never);
    for (let n = 1; n <= 2; n++) {
      openCatalog('idMso', '', () => undefined, 'contextMenu');
      await new Promise((r) => setTimeout(r, 50));
      const status = document.querySelector('.catalog-status')?.textContent ?? '';
      expect(status).toContain('取得できませんでした');
      expect(status).not.toContain('取得しています');
      expect(spy).toHaveBeenCalledTimes(n);
      for (let i = 0; i < 3; i++) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      document.body.replaceChildren();
    }
  });

  it('通信が失敗しても同じ（取り直せる）', async () => {
    const spy = vi.spyOn(bridge, 'invoke').mockRejectedValue(new Error('x'));
    await ensureLabels(true);
    await ensureLabels(true);
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe('絞り込みで見つからないとき', () => {
  afterEach(() => {
    for (let i = 0; i < 3; i++) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.body.replaceChildren();
  });

  it('「右クリックの中の項目」で PasteSpecialDialog が見つからないとき、「すべて」なら何件あるかを出す', async () => {
    app.info = { ...app.info, excelInstalled: false };
    openCatalog('idMso', 'PasteSpecialDialog', () => undefined, CONTEXT_ITEMS);
    await vi.waitFor(() => expect(document.querySelector('.panel-empty')?.textContent ?? '').toContain('「すべて」の絞り込みなら'));
    expect(document.body.textContent).toContain('見つからないときは「すべて」で探せます');
  });
});
