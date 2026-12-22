import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// レシピの VBA の挿入。同じ名前の Sub を 2 つ入れない・黙って入れないままにしない。

const invoke = vi.fn();
const ask = vi.fn();
vi.mock('../src/bridge', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('../src/dialogs/modal', async (orig) => ({ ...(await orig<object>()), ask: (...a: unknown[]) => ask(...a) }));

const { app } = await import('../src/app');
const { vba } = await import('../src/callbacks');
const { applyRecipe } = await import('../src/dialogs/recipeDialog');

const NS = 'http://schemas.microsoft.com/office/2009/07/customui';
const XML = `<customUI xmlns="${NS}"><ribbon><tabs><tab id="t" label="T"><group id="g" label="G"><button id="a" label="A"/></group></tab></tabs></ribbon></customUI>`;
const RECIPE = {
  id: 'x', title: 'x', description: '', kind: 'tab', needsRibbon: true,
  xml: '<tab id="tabR" label="R"><group id="grpR" label="G"><button id="btnR" label="B" onAction="Ribbon_btnR_onAction"/></group></tab>',
  vba: 'Public Sub Ribbon_btnR_onAction(control As IRibbonControl)\r\nEnd Sub',
  workbookVba: 'Private Sub Workbook_SheetActivate(ByVal Sh As Object)\r\nEnd Sub',
} as never;

let std = '';
let book = '';
let host: Promise<unknown> = Promise.resolve();
const count = (code: string, name: string) => code.match(new RegExp(`Sub ${name}\\(`, 'g'))?.length ?? 0;

beforeEach(async () => {
  invoke.mockReset();
  ask.mockReset();
  ask.mockResolvedValue('insert');
  std = '';
  book = '';
  invoke.mockImplementation((type: string, p: { code?: string; documentModule?: boolean }) => {
    const next = host.then(async () => {
      await new Promise((r) => setTimeout(r, 2));
      if (type === 'vba.read') return { status: 'ok', modules: [{ name: 'modRibbon', type: 1, code: std }, { name: 'ThisWorkbook', type: 100, code: book }] };
      if (type === 'vba.insert') {
        if (p.documentModule) book += `\r\n${p.code}`;
        else std += `\r\n${p.code}`;
      }
      return true;
    });
    host = next.catch(() => undefined);
    return next;
  });
  app.info.excelInstalled = true;
  app.settings.autoRecovery = false;
  app.close();
  app.open({ path: 'C:\\book.xlsm', parts: [{ version: 'office2010', xml: XML, images: [] }], fingerprint: null } as never);
  await vi.waitFor(() => expect(vba.modules).not.toBeNull());
});
afterEach(() => document.body.replaceChildren());

describe('レシピの VBA の挿入', () => {
  it('元に戻して入れ直しても、VBA が入り、onLoad の Sub は 1 つ', async () => {
    await applyRecipe(RECIPE);
    app.store!.undo();
    await applyRecipe(RECIPE);
    expect(count(std, 'Ribbon_onLoad')).toBe(1);
    expect(count(std, 'Ribbon_btnR_onAction')).toBe(1);
    expect(count(std, 'Ribbon_btnR2_onAction')).toBe(1);
  });

  it('VBE で書き足されたイベントや、続けての挿入でも、同じ Sub は 2 つ入らない', async () => {
    book = 'Private Sub Workbook_SheetActivate(ByVal Sh As Object)\r\nEnd Sub';
    await Promise.all([applyRecipe(RECIPE), applyRecipe(RECIPE)]);
    expect(count(book, 'Workbook_SheetActivate')).toBe(1);
    expect(count(std, 'Ribbon_btnR_onAction')).toBe(1);
    expect(count(std, 'Ribbon_btnR2_onAction')).toBe(1);
  });

  it('確認の画面を閉じたら、XML にも VBA にも入れない', async () => {
    ask.mockResolvedValue(null);
    await applyRecipe(RECIPE);
    expect(app.store!.doc.querySelector('[id="btnR"]')).toBeNull();
    expect(std).toBe('');
  });

  const copied = () => vi.mocked(navigator.clipboard.writeText).mock.calls.at(-1)?.[0] ?? '';
  const failOn = (match: (type: string, p: { documentModule?: boolean }) => boolean) => {
    const base = invoke.getMockImplementation()!;
    invoke.mockImplementation((type: string, p: { documentModule?: boolean }) => (match(type, p ?? {}) ? Promise.reject(new Error('失敗')) : base(type, p)));
  };

  it('入れ直しで VBA を読めなくても、もうある Sub と同じ名前はコピーしない', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockResolvedValue(undefined) } });
    await applyRecipe(RECIPE);
    app.store!.undo();
    failOn((type) => type === 'vba.read');
    expect(await applyRecipe(RECIPE)).toBe('');
    expect(copied()).not.toMatch(/Sub Ribbon_onLoad\(/);
    expect(copied()).not.toMatch(/Sub Ribbon_btnR_onAction\(/);
  });

  it('ThisWorkbook への挿入だけ失敗したら、その分だけをコピーし、成功の通知にしない', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockResolvedValue(undefined) } });
    failOn((type, p) => type === 'vba.insert' && p.documentModule === true);
    expect(await applyRecipe(RECIPE)).toBe('');
    expect(copied()).toContain('Workbook_SheetActivate');
    expect(copied()).not.toContain('Ribbon_btnR_onAction');
    expect(document.querySelector('.toast.warning')).not.toBeNull();
  });
});
