import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 反映の前の、VBA にないコールバックの確認。VBA へ書き込むので、守る条件を先に固定する（仕様書 §8.2 の追記）。

const invoke = vi.fn();
const ask = vi.fn();
vi.mock('../src/bridge', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('../src/dialogs/modal', async (orig) => ({ ...(await orig<object>()), ask: (...a: unknown[]) => ask(...a) }));
vi.mock('../src/dialogs/externalChangeDialog', () => ({ askExternalChange: vi.fn(), openExternalDiff: vi.fn() }));
vi.mock('../src/dialogs/recoveryDialog', () => ({ askRecovery: vi.fn(), formatWhen: (s: string) => s, openRecoveryDiff: vi.fn() }));

const { app } = await import('../src/app');
const { vba } = await import('../src/callbacks');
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
});
