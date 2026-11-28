// ライブラリの登録件数と、「ライブラリから選ぶ」ボタンの有効・無効（SPEC §25.17）。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = { icons: [] as { id: string }[], fail: false };
vi.mock('../src/bridge', () => ({
  invoke: vi.fn(async (type: string) => {
    if (type !== 'library.count') throw new Error('想定外');
    if (host.fail) throw new Error('共有フォルダにつながりません');
    return { count: host.icons.length };
  }),
}));

const toasts: string[] = [];
vi.mock('../src/clipboard', () => ({ notify: (n: { message: string }) => toasts.push(n.message) }));

import { adjustLibraryCount, bindLibraryChoice, invalidateLibraryCount, libraryCount, libraryKnownEmpty, libraryListenerCount, refreshLibraryCount, resetLibraryCount } from '../src/libraryCount';

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  clicks = 0;
  resetLibraryCount();
  host.icons = [];
  host.fail = false;
  document.body.replaceChildren();
  toasts.length = 0;
});

let clicks = 0;
function makeButton(): HTMLButtonElement {
  const b = document.createElement('button');
  document.body.append(b);
  bindLibraryChoice(b, '選ぶ', () => {
    clicks++;
  });
  return b;
}

describe('ライブラリの件数', () => {
  it('0 件と確定したときだけ無効になり、理由が title と aria-description に出る', async () => {
    const b = makeButton();
    // 取る前は分からない：有効のまま
    expect(b.hasAttribute('aria-disabled')).toBe(false);
    await settle();
    expect(libraryCount()).toBe(0);
    // ネイティブの disabled にはしない（タブ移動で届き、理由が読まれるように）
    expect(b.disabled).toBe(false);
    expect(b.getAttribute('aria-disabled')).toBe('true');
    expect(b.title).toContain('ライブラリにアイコンがまだありません');
    expect(b.getAttribute('aria-description')).toContain('ライブラリに保存');
  });

  it('1 件以上あれば有効', async () => {
    host.icons = [{ id: 'a' }];
    const b = makeButton();
    await settle();
    expect(libraryCount()).toBe(1);
    expect(b.hasAttribute('aria-disabled')).toBe(false);
    expect(b.hasAttribute('aria-disabled')).toBe(false);
    expect(b.title).toBe('選ぶ');
  });

  it('取得に失敗したときは「分からない」で、無効にしない', async () => {
    host.fail = true;
    const b = makeButton();
    await settle();
    expect(libraryCount()).toBeNull();
    expect(libraryKnownEmpty()).toBe(false);
    expect(b.hasAttribute('aria-disabled')).toBe(false);
  });

  it('保存で 0→1 になると有効になり、削除で 1→0 になると無効になる', async () => {
    const b = makeButton();
    await settle();
    expect(b.getAttribute('aria-disabled')).toBe('true');
    host.icons = [{ id: 'a' }];
    adjustLibraryCount(1);
    expect(b.hasAttribute('aria-disabled')).toBe(false);
    await settle();
    expect(b.hasAttribute('aria-disabled')).toBe(false);
    host.icons = [];
    adjustLibraryCount(-1);
    expect(b.getAttribute('aria-disabled')).toBe('true');
    await settle();
    expect(libraryCount()).toBe(0);
    expect(b.getAttribute('aria-disabled')).toBe('true');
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

  it('0 件のときは、押すと理由を通知して元の動作をしない。1 件以上なら元の動作をする', async () => {
    const b = makeButton();
    await settle();
    b.click();
    expect(clicks).toBe(0);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toContain('ライブラリにアイコンがまだありません');
    host.icons = [{ id: 'a' }];
    adjustLibraryCount(1);
    b.click();
    expect(clicks).toBe(1);
    expect(toasts).toHaveLength(1);
  });

  it('画面から消えたボタンの登録は、通知を受けたときに外れる（描き直しで溜まらない）', async () => {
    const made: HTMLButtonElement[] = [];
    for (let i = 0; i < 50; i++) made.push(makeButton());
    expect(libraryListenerCount()).toBeGreaterThanOrEqual(50);
    // 件数が変わらないうちに、描き直しで消える
    for (const b of made) b.remove();
    await settle();
    // 件数が変わらない通知（取り直し）でも、外れる
    host.icons = [{ id: 'a' }];
    adjustLibraryCount(1);
    expect(libraryListenerCount()).toBe(0);
  });

  it('付けられなかったボタン（作っただけで画面に付けない）は、すぐ外れる', async () => {
    const before = libraryListenerCount();
    const b = document.createElement('button');
    bindLibraryChoice(b, '選ぶ', () => undefined);
    await Promise.resolve();
    expect(libraryListenerCount()).toBe(before);
  });
});
