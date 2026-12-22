import { describe, expect, it, vi } from 'vitest';

// 配布前チェックのまとめて挿入を、実物の照合・挿入の関数で通す（ホストだけを状態を持つ偽物にする）
let std = '';
const invoke = vi.fn(async (type: string, p?: { code?: string }) => {
  if (type === 'vba.read') return { status: 'ok', modules: [{ name: 'modRibbon', type: 1, code: std }] };
  if (type === 'vba.insert') std += `\r\n${p!.code}`;
  return { status: 'ok' };
});
vi.mock('../src/bridge', () => ({ invoke: (...a: unknown[]) => invoke(...(a as [string, { code?: string }])) }));

const { app } = await import('../src/app');
const { vba } = await import('../src/callbacks');
const { openDistributionCheck } = await import('../src/dialogs/distributionDialog');

const xml = (a: string) => `<customUI xmlns="http://schemas.microsoft.com/office/2009/07/customui"><ribbon><tabs><tab id="t" label="T"><group id="g" label="G"><button id="b" label="B" onAction="${a}"/></group></tab></tabs></ribbon></customUI>`;

describe('配布前チェックからのまとめて挿入（実物の経路）', () => {
  it('2 つのパーツの不足が 1 回ずつ入り、一覧とボタンが更新される', async () => {
    app.info.excelInstalled = true;
    app.open({ path: 'C:\\book.xlsm', parts: [{ version: 'office2010', xml: xml('NewSub'), images: [] }, { version: 'office2007', xml: xml('OldSub'), images: [] }], fingerprint: null } as never);
    await vba.refresh();
    openDistributionCheck({ onNavigate: () => undefined });
    const bulk = document.querySelector<HTMLButtonElement>('.dist-bulk')!;
    expect(bulk.textContent).toContain('2');
    bulk.click();
    await vi.waitFor(() => expect(bulk.hidden).toBe(true));
    expect(std.match(/Sub NewSub\(/g)).toHaveLength(1);
    expect(std.match(/Sub OldSub\(/g)).toHaveLength(1);
    await vi.waitFor(() => expect(document.querySelector('.dist-check')!.textContent).not.toContain('VBA にありません'));
  });
});
