import { describe, expect, it, vi } from 'vitest';

// 構文エラー中は、どの入口からでも VBA に書かない
const invoke = vi.fn(async (_type: string) => ({ status: 'ok', modules: [] }));
vi.mock('../src/bridge', () => ({ invoke: (...a: unknown[]) => invoke(...(a as [string])) }));

const { app } = await import('../src/app');
const { insertStubs, vba } = await import('../src/callbacks');

describe('構文エラー中の雛形の挿入', () => {
  it('断って、何も書かない', async () => {
    const xml = '<customUI xmlns="http://schemas.microsoft.com/office/2009/07/customui" onLoad="Loaded"/>';
    app.info.excelInstalled = true;
    app.open({ path: 'C:\\book.xlsm', parts: [{ version: 'office2010', xml, images: [] }], fingerprint: null } as never);
    await vba.refresh();
    const statuses = vba.statuses();
    app.store!.syncError = { message: 'x' };
    await expect(insertStubs(statuses)).rejects.toThrow('構文エラー');
    expect(invoke.mock.calls.filter((c) => c[0] === 'vba.insert')).toHaveLength(0);
  });
});
