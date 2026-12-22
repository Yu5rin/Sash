import { beforeEach, describe, expect, it, vi } from 'vitest';

// 配布前チェックからのまとめて挿入：書けるときだけ出て、二度押しで 2 回書かず、失敗は知らせる
const { insertStubs, targets, canWrite } = vi.hoisted(() => ({ insertStubs: vi.fn(), targets: { n: 2 }, canWrite: { v: true } }));
vi.mock('../src/callbacks', async (o) => {
  const real = await o<typeof import('../src/callbacks')>();
  Object.defineProperty(real.vba, 'canWrite', { configurable: true, get: () => canWrite.v });
  return { ...real, insertStubs, stubTargets: () => ({ targets: Array(targets.n).fill({}), skipped: 0 }) };
});

import { app } from '../src/app';
import { vba } from '../src/callbacks';
import { openDistributionCheck } from '../src/dialogs/distributionDialog';

const bulk = () => document.querySelector<HTMLButtonElement>('.dist-bulk')!;
const open = () => openDistributionCheck({ onNavigate: () => undefined });

describe('配布前チェックからのまとめて挿入', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    insertStubs.mockReset();
    targets.n = 2;
    canWrite.v = true;
    const xml = '<customUI xmlns="http://schemas.microsoft.com/office/2009/07/customui"/>';
    app.open({ path: 'C:\\book.xlsm', parts: [{ version: 'office2010', xml, images: [] }], fingerprint: null } as never);
  });

  it('書き込めないときは出さない', () => {
    canWrite.v = false;
    open();
    expect(bulk().hidden).toBe(true);
    document.querySelector<HTMLButtonElement>('.modal-close')!.click();
  });

  it('二度押しても 1 回だけ挿入し、なくなれば隠す', async () => {
    let done!: (m: string) => void;
    insertStubs.mockReturnValue(new Promise<string>((r) => (done = r)));
    open();
    expect(bulk().textContent).toContain('2');
    bulk().click();
    bulk().click();
    expect(insertStubs).toHaveBeenCalledTimes(1);
    expect(bulk().disabled).toBe(true);
    targets.n = 0;
    done('挿入しました');
    await vi.waitFor(() => expect(bulk().hidden).toBe(true));
    document.querySelector<HTMLButtonElement>('.modal-close')!.click();
  });

  it('失敗は知らせて、もう一度押せる', async () => {
    insertStubs.mockRejectedValue(new Error('書けません'));
    open();
    bulk().click();
    await vi.waitFor(() => expect(document.querySelector('.toast.error')?.textContent).toContain('書けません'));
    expect(bulk().disabled).toBe(false);
    document.querySelector<HTMLButtonElement>('.modal-close')!.click();
  });

  it('構文エラー中は「配ってよい」と出さず、挿入もさせない', () => {
    app.store!.syncError = { message: '閉じタグがありません', line: 3 };
    open();
    expect(document.querySelector('.dist-check')!.textContent).toContain('閉じタグがありません');
    expect(document.querySelector('.dist-check')!.textContent).not.toContain('配ってよい状態です');
    expect(bulk().hidden).toBe(true);
    document.querySelector<HTMLButtonElement>('.modal-close')!.click();
  });

  it('編集していないパーツの不足も、一覧と見出しに出す', () => {
    const xml = (a: string) => `<customUI xmlns="http://schemas.microsoft.com/office/2009/07/customui"><ribbon><tabs><tab id="t" label="T"><group id="g" label="G"><button id="b" label="B"${a}/></group></tab></tabs></ribbon></customUI>`;
    app.open({ path: 'C:\\two.xlsm', parts: [{ version: 'office2010', xml: xml(''), images: [] }, { version: 'office2007', xml: xml(' onAction="OnlyOld"'), images: [] }], fingerprint: null } as never);
    vba.status = 'ok';
    vba.modules = [];
    open();
    const text = document.querySelector('.dist-check')!.textContent!;
    expect(text).toContain('OnlyOld');
    expect(text).toContain('customUI.xml');
    expect(text).not.toContain('配ってよい状態です');
    document.querySelector<HTMLButtonElement>('.modal-close')!.click();
  });

  it('照合できていないときも、編集していないパーツのコールバックを未確認に数える', () => {
    const ns = 'http://schemas.microsoft.com/office/2009/07/customui';
    app.open({ path: 'C:\\two.xlsm', parts: [{ version: 'office2010', xml: `<customUI xmlns="${ns}"/>`, images: [] }, { version: 'office2007', xml: `<customUI xmlns="${ns}" onLoad="OnlyOld"/>`, images: [] }], fingerprint: null } as never);
    vba.status = 'notOpen';
    open();
    expect(document.querySelector('.dist-check')!.textContent).not.toContain('配ってよい状態です');
    document.querySelector<HTMLButtonElement>('.modal-close')!.click();
  });
});
