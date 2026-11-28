// ライブラリの登録件数と、「ライブラリから選ぶ」ボタンの有効・無効（SPEC §25.17）。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = { icons: [] as { id: string }[], fail: false };
vi.mock('../src/bridge', () => ({
  invoke: vi.fn(async (type: string) => {
    if (type !== 'library.list') throw new Error('想定外');
    if (host.fail) throw new Error('共有フォルダにつながりません');
    return { root: 'x', icons: host.icons };
  }),
}));

import { adjustLibraryCount, bindLibraryChoice, invalidateLibraryCount, libraryCount, libraryKnownEmpty, refreshLibraryCount, resetLibraryCount } from '../src/libraryCount';

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  resetLibraryCount();
  host.icons = [];
  host.fail = false;
  document.body.replaceChildren();
});

function makeButton(): HTMLButtonElement {
  const b = document.createElement('button');
  document.body.append(b);
  bindLibraryChoice(b, '選ぶ');
  return b;
}

describe('ライブラリの件数', () => {
  it('0 件と確定したときだけ無効になり、理由が title と aria-description に出る', async () => {
    const b = makeButton();
    // 取る前は分からない：有効のまま
    expect(b.disabled).toBe(false);
    await settle();
    expect(libraryCount()).toBe(0);
    expect(b.disabled).toBe(true);
    expect(b.getAttribute('aria-disabled')).toBe('true');
    expect(b.title).toContain('ライブラリにアイコンがまだありません');
    expect(b.getAttribute('aria-description')).toContain('ライブラリに保存');
  });

  it('1 件以上あれば有効', async () => {
    host.icons = [{ id: 'a' }];
    const b = makeButton();
    await settle();
    expect(libraryCount()).toBe(1);
    expect(b.disabled).toBe(false);
    expect(b.hasAttribute('aria-disabled')).toBe(false);
    expect(b.title).toBe('選ぶ');
  });

  it('取得に失敗したときは「分からない」で、無効にしない', async () => {
    host.fail = true;
    const b = makeButton();
    await settle();
    expect(libraryCount()).toBeNull();
    expect(libraryKnownEmpty()).toBe(false);
    expect(b.disabled).toBe(false);
  });

  it('保存で 0→1 になると有効になり、削除で 1→0 になると無効になる', async () => {
    const b = makeButton();
    await settle();
    expect(b.disabled).toBe(true);
    host.icons = [{ id: 'a' }];
    adjustLibraryCount(1);
    expect(b.disabled).toBe(false);
    await settle();
    expect(b.disabled).toBe(false);
    host.icons = [];
    adjustLibraryCount(-1);
    expect(b.disabled).toBe(true);
    await settle();
    expect(libraryCount()).toBe(0);
    expect(b.disabled).toBe(true);
  });

  it('保存先の変更（invalidate）で取り直す。短時間は問い合わせを使い回す', async () => {
    host.icons = [{ id: 'a' }];
    expect(await refreshLibraryCount()).toBe(1);
    host.icons = [];
    expect(await refreshLibraryCount()).toBe(1);
    invalidateLibraryCount();
    await settle();
    expect(libraryCount()).toBe(0);
  });

  it('取っている最中に捨てられた古い結果は使わない', async () => {
    host.icons = [];
    const first = refreshLibraryCount();
    host.icons = [{ id: 'a' }];
    invalidateLibraryCount();
    await first;
    await settle();
    expect(libraryCount()).toBe(1);
  });
});
