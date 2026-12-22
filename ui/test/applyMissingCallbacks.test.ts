import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 反映の前の、VBA にないコールバックの確認。VBA へ書き込むので、守る条件を先に固定する（仕様書 §8.2 の追記）。

const invoke = vi.fn();
const ask = vi.fn();
const askExternal = vi.fn();
vi.mock('../src/bridge', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('../src/dialogs/modal', async (orig) => ({ ...(await orig<object>()), ask: (...a: unknown[]) => ask(...a) }));
vi.mock('../src/dialogs/externalChangeDialog', () => ({ askExternalChange: (...a: unknown[]) => askExternal(...a), openExternalDiff: vi.fn() }));
vi.mock('../src/dialogs/recoveryDialog', () => ({ askRecovery: vi.fn(), formatWhen: (s: string) => s, openRecoveryDiff: vi.fn() }));

const { app } = await import('../src/app');
const { vba, insertStubs } = await import('../src/callbacks');
const { applyToExcel, busyState } = await import('../src/shell/fileOps');
const { clearToasts } = await import('../src/shell/toast');

const NS = 'http://schemas.microsoft.com/office/2009/07/customui';
const XML = `<customUI xmlns="${NS}"><ribbon><tabs><tab id="t"><group id="g"><button id="a" label="A" onAction="Ribbon_a_onAction"/></group></tab></tabs></ribbon></customUI>`;
const STUB = 'Public Sub Ribbon_a_onAction(control As IRibbonControl)\r\nEnd Sub';

let code = '';
let vbaStatus = 'ok';
let applyStatus: string[] = [];
let insertFails = false;

const calls = (type: string) => invoke.mock.calls.filter((c) => c[0] === type);
const toasts = () => document.getElementById('toasts')?.textContent ?? document.body.textContent ?? '';

beforeEach(async () => {
  invoke.mockReset();
  ask.mockReset();
  askExternal.mockReset();
  code = '';
  vbaStatus = 'ok';
  applyStatus = [];
  insertFails = false;
  invoke.mockImplementation(async (type: string, payload: { code?: string }) => {
    if (type === 'vba.read') return vbaStatus === 'ok' ? { status: 'ok', modules: [{ name: 'modRibbon', kind: 'std', code }] } : { status: vbaStatus, modules: [] };
    if (type === 'vba.insert') {
      if (insertFails) throw new Error('書き込み失敗');
      code += `\r\n${payload.code}`;
      return true;
    }
    if (type === 'excel.apply') return { status: applyStatus.shift() ?? 'applied', message: '反映しました' };
    return null;
  });
  app.info.excelInstalled = true;
  app.settings.detectExternalChanges = false;
  app.settings.autoRecovery = false;
  app.close();
  app.open({ path: 'C:\\book.xlsm', parts: [{ version: 'office2010', xml: XML, images: [] }], fingerprint: null } as never);
  await vi.waitFor(() => expect(vba.loading).toBe(false));
  invoke.mockClear();
});
afterEach(() => {
  clearToasts();
  document.body.replaceChildren();
});

describe('反映の前の、VBA にないコールバックの確認', () => {
  it('キャンセルなら、VBA にもファイルにも何も書かない', async () => {
    ask.mockResolvedValue('cancel');
    await applyToExcel();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(calls('vba.insert')).toHaveLength(0);
    expect(calls('excel.apply')).toHaveLength(0);
    expect(busyState()).toBeNull();
  });

  it('閉じる（null）もキャンセルと同じ。主ボタンはキャンセルで、Enter で書き込まない', async () => {
    ask.mockResolvedValue(null);
    await applyToExcel();
    expect(calls('excel.apply')).toHaveLength(0);
    const buttons = ask.mock.calls[0]![2] as { value: string; primary?: boolean }[];
    expect(buttons.filter((b) => b.primary).map((b) => b.value)).toEqual(['cancel']);
  });

  it('「このまま反映」は、VBA に書かずに反映する', async () => {
    ask.mockResolvedValue('go');
    await applyToExcel();
    expect(calls('vba.insert')).toHaveLength(0);
    expect(calls('excel.apply')).toHaveLength(1);
  });

  it('「挿入してから反映」は、雛形を入れてから反映する。saveIfDirty は黙って true にしない', async () => {
    ask.mockResolvedValue('insert');
    await applyToExcel();
    const order = invoke.mock.calls.map((c) => c[0]).filter((t) => t === 'vba.insert' || t === 'excel.apply');
    expect(order).toEqual(['vba.insert', 'excel.apply']);
    expect((calls('excel.apply')[0]![1] as { saveIfDirty: boolean }).saveIfDirty).toBe(false);
  });

  it('挿入に失敗したら、反映しない', async () => {
    insertFails = true;
    ask.mockResolvedValue('insert');
    await applyToExcel();
    expect(calls('excel.apply')).toHaveLength(0);
    expect(toasts()).toContain('反映を中止しました');
    expect(busyState()).toBeNull();
  });

  it('挿入のあと「保存して反映」を中止したら、雛形が残ることを知らせる', async () => {
    applyStatus = ['needsSave'];
    ask.mockResolvedValueOnce('insert').mockResolvedValueOnce('cancel');
    await applyToExcel();
    expect(calls('excel.apply')).toHaveLength(1);
    expect(toasts()).toContain('追加した雛形は VBA に残っています');
  });

  it('数える前に VBA を読み直す。VBE で書き足されていたら、聞かずに反映し、二重に入れない', async () => {
    code = STUB;
    await applyToExcel();
    expect(calls('vba.read')).toHaveLength(1);
    expect(ask).not.toHaveBeenCalled();
    expect(calls('vba.insert')).toHaveLength(0);
    expect(calls('excel.apply')).toHaveLength(1);
  });

  it('VBA と照合できないとき（ブックが開かれていない等）は、「ない」とは言わない', async () => {
    vbaStatus = 'notOpen';
    await applyToExcel();
    expect(ask).not.toHaveBeenCalled();
    expect(calls('excel.apply')).toHaveLength(1);
  });

  it('Excel がない PC では、VBA を読みにいかない', async () => {
    app.info.excelInstalled = false;
    await applyToExcel();
    expect(calls('vba.read')).toHaveLength(0);
    expect(calls('excel.apply')).toHaveLength(1);
  });

  it('確認の間にファイルが閉じられたら、何も書かない', async () => {
    ask.mockImplementation(async () => {
      app.close();
      return 'insert';
    });
    await applyToExcel();
    expect(calls('vba.insert')).toHaveLength(0);
    expect(calls('excel.apply')).toHaveLength(0);
  });

  const openParts = (parts: { version: string; xml: string }[]) => {
    app.close();
    app.open({ path: 'C:\\book.xlsm', parts: parts.map((p) => ({ ...p, images: [] })), fingerprint: null } as never);
  };
  const inserted = () => code.match(/Sub \w+[ \w]*\(/g) ?? [];

  it('確認の間に VBE で書き足されたら、二重に入れない', async () => {
    ask.mockImplementation(async () => {
      code = STUB;
      return 'insert';
    });
    await applyToExcel();
    expect(calls('vba.insert')).toHaveLength(0);
    expect(calls('excel.apply')).toHaveLength(1);
  });

  it('大文字小文字と修飾だけが違う名前は 1 つの Sub にする。Sub 名にできない値は入れない', async () => {
    openParts([{ version: 'office2010', xml: XML.replace('<button id="a" label="A" onAction="Ribbon_a_onAction"/>', '<button id="a" onAction="Foo"/><button id="b" onAction="modRibbon.Foo"/><button id="c" onAction="foo"/><button id="d" onAction="Foo Bar"/>') }]);
    // 1 回目はエラーの確認（Sub 名にできない値があるため）、2 回目が VBA の確認
    ask.mockResolvedValueOnce('go').mockResolvedValueOnce('insert');
    await applyToExcel();
    expect(inserted()).toHaveLength(1);
  });

  it('編集していないほうのパーツにだけ不足があっても、確認する', async () => {
    code = STUB;
    openParts([{ version: 'office2010', xml: XML }, { version: 'office2007', xml: XML.replace('Ribbon_a_onAction', 'Only2007').replace('2009/07', '2006/01') }]);
    ask.mockResolvedValue('cancel');
    await applyToExcel();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(calls('excel.apply')).toHaveLength(0);
  });

  it('VBA の読み取りが返らなくても、待つのをやめれば「反映中」が解ける', async () => {
    vi.useFakeTimers();
    try {
      const base = invoke.getMockImplementation()!;
      invoke.mockImplementation((type: string, p: never) => (type === 'vba.read' ? new Promise(() => undefined) : base(type, p)));
      const run = applyToExcel();
      await vi.advanceTimersByTimeAsync(16000);
      const stop = [...document.querySelectorAll('button')].find((b) => b.textContent === '待つのをやめる')!;
      stop.click();
      await run;
      expect(busyState()).toBeNull();
      expect(calls('excel.apply')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('VBA の確認の間にほかで書き換えられていたら、書く前に知らせる', async () => {
    app.settings.detectExternalChanges = true;
    app.session!.fingerprint = { office2010: 'base' } as never;
    const base = invoke.getMockImplementation()!;
    invoke.mockImplementation((type: string, p: never) => (type === 'file.fingerprint' ? Promise.resolve({ fingerprint: { office2010: 'other' } }) : base(type, p)));
    ask.mockImplementation(async () => {
      app.store!.edit('inspector', (doc) => {
        doc.querySelector('[id="a"]')!.setAttribute('label', '編集');
        return undefined;
      }, '編集');
      return 'go';
    });
    askExternal.mockResolvedValue('cancel');
    await applyToExcel();
    expect(askExternal).toHaveBeenCalledTimes(1);
    expect(calls('excel.apply')).toHaveLength(0);
  });

  it('追加した雛形が反映後に消えていたら、知らせる', async () => {
    const base = invoke.getMockImplementation()!;
    invoke.mockImplementation((type: string, p: never) => {
      if (type === 'excel.apply') code = '';
      return base(type, p);
    });
    ask.mockResolvedValue('insert');
    await applyToExcel();
    await vi.waitFor(() => expect(toasts()).toContain('見当たりません'));
  });

  it('VBA の予約語や文字で始まらない名前は、雛形を作らない', async () => {
    openParts([{ version: 'office2010', xml: XML.replace('<button id="a" label="A" onAction="Ribbon_a_onAction"/>', '<button id="a" onAction="Close"/><button id="b" onAction="_foo"/>') }]);
    ask.mockResolvedValue('go');
    await applyToExcel();
    const buttons = ask.mock.calls.at(-1)![2] as { value: string }[];
    expect(buttons.map((b) => b.value)).not.toContain('insert');
    expect(calls('vba.insert')).toHaveLength(0);
  });

  it('挿入は書く直前に読み直し、すでにある Sub は入れない', async () => {
    const stale = vba.statuses();
    code = STUB;
    await insertStubs(stale);
    expect(calls('vba.insert')).toHaveLength(0);
  });

  it('作れる雛形がひとつもなければ、成功と言わない', async () => {
    openParts([{ version: 'office2010', xml: XML.replace('Ribbon_a_onAction', 'Close') }]);
    await vi.waitFor(() => expect(vba.loading).toBe(false));
    await vba.refresh();
    await expect(insertStubs(vba.statuses())).rejects.toThrow('作れません');
    expect(calls('vba.insert')).toHaveLength(0);
  });

  it('挿入を続けて 2 回呼んでも、同じ Sub は 1 つ', async () => {
    await vba.refresh();
    const st = vba.statuses();
    await Promise.all([insertStubs(st), insertStubs(st)]);
    expect(calls('vba.insert')).toHaveLength(1);
  });
});
