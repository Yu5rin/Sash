// 右クリックメニューの対応表の読み込み（0.5.4）：読み込み前・読み込み後・失敗。
import { afterEach, describe, expect, it, vi } from 'vitest';

const close = () => {
  for (let i = 0; i < 3; i++) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  document.body.replaceChildren();
};

afterEach(() => {
  close();
  vi.resetModules();
  vi.doUnmock('../src/catalog/contextMenuIndex');
});

describe('対応表の読み込み', () => {
  it('読み込み前は「読み込み中…」を出し、「見つかりませんでした」は出さない。読み込み後は一覧が出る', async () => {
    const { openCatalog, CONTEXT_ITEMS } = await import('../src/dialogs/catalogDialog');
    openCatalog('idMso', 'Cut', () => undefined, CONTEXT_ITEMS);
    // 開いた直後（読み込みが終わる前）
    expect(document.querySelector('.panel-empty')?.textContent).toBe('読み込み中…');
    expect(document.body.textContent).not.toContain('見つかりませんでした');
    await vi.waitFor(() => expect(document.querySelector('.catalog-item[data-id="Cut"]')).not.toBeNull());
    expect(document.body.textContent).not.toContain('読み込み中');
    expect(document.body.textContent).toContain('個のメニューだけ載っています');
  });

  it('読み込みに失敗したら理由を出し（0 / 0 は出さない）、開き直すともう一度読み込む', async () => {
    vi.resetModules();
    vi.doMock('../src/catalog/contextMenuIndex', () => {
      throw new Error('load failed');
    });
    const { openCatalog, CONTEXT_ITEMS } = await import('../src/dialogs/catalogDialog');
    openCatalog('idMso', 'Cut', () => undefined, CONTEXT_ITEMS);
    await vi.waitFor(() => expect(document.body.textContent).toContain('対応表を読み込めませんでした'));
    expect(document.body.textContent).not.toContain('0 / 0');
    expect(document.body.textContent).not.toContain('見つかりませんでした');
    close();
    // 失敗の記録は次に開くときに消えて、読み込みをやり直す（ここでは、また失敗する）
    openCatalog('idMso', 'Cut', () => undefined, CONTEXT_ITEMS);
    expect(document.body.textContent).toContain('読み込み中…');
    await vi.waitFor(() => expect(document.body.textContent).toContain('対応表を読み込めませんでした'));
  });
});
