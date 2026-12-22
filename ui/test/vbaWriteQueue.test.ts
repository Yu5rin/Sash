import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// VBA への挿入は 1 件ずつ行う。「読む→書く」が重なると、同じ名前の Sub が 2 つ入り、モジュールがコンパイルできなくなる。

const invoke = vi.fn();
vi.mock('../src/bridge', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const { app } = await import('../src/app');
const { vba, insertStubs, assignMacro } = await import('../src/callbacks');
const { clearToasts } = await import('../src/shell/toast');

const NS = 'http://schemas.microsoft.com/office/2009/07/customui';
const XML = `<customUI xmlns="${NS}"><ribbon><tabs><tab id="t"><group id="g"><button id="a" label="A" onAction="Ribbon_a_onAction"/></group></tab></tabs></ribbon></customUI>`;
const MACRO = { name: 'Main', module: 'Module1' } as never;

let code = '';
// ホストは要求を 1 件ずつ、時間をかけて処理する
let host: Promise<unknown> = Promise.resolve();
const subs = (name: string) => code.match(new RegExp(`Sub ${name}\\(`, 'g'))?.length ?? 0;
const target = [{ path: [0, 0, 0, 0, 0], attr: 'onAction' }];

beforeEach(async () => {
  invoke.mockReset();
  code = 'Public Sub Main()\r\nEnd Sub';
  invoke.mockImplementation((type: string, payload: { code?: string }) => {
    const next = host.then(async () => {
      await new Promise((r) => setTimeout(r, 5));
      if (type === 'vba.read') return { status: 'ok', modules: [{ name: 'Module1', type: 1, code }] };
      if (type === 'vba.insert') code += `\r\n${payload.code}`;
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
afterEach(() => {
  clearToasts();
  document.body.replaceChildren();
});

describe('VBA への挿入の順番待ち', () => {
  it('呼び出し用の Sub を続けて 2 回作っても、Sub は 1 つで、2 回目は書かずに断る', async () => {
    // マクロ名を直接書いたコールバックを直す場面（1 回目で属性が変わる）
    app.store!.edit('inspector', (doc) => {
      doc.querySelector('[id="a"]')!.setAttribute('onAction', 'Main');
      return undefined;
    }, '準備');
    const r = await Promise.allSettled([assignMacro(target, MACRO), assignMacro(target, MACRO)]);
    expect(subs('Ribbon_a_onAction')).toBe(1);
    expect(r.map((x) => x.status)).toEqual(['fulfilled', 'rejected']);
  });

  it('雛形の挿入とマクロの割り当てが重なっても、同じ名前の Sub は 2 つ入らない', async () => {
    const st = vba.statuses();
    const stubs = insertStubs(st);
    // 雛形の挿入が VBA を読み始めてから割り当てる
    await new Promise((r) => setTimeout(r, 0));
    await Promise.allSettled([stubs, assignMacro(target, MACRO)]);
    expect(subs('Ribbon_a_onAction')).toBe(1);
  });
});
