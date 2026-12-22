import { beforeEach, describe, expect, it, vi } from 'vitest';
import { analyzePixels, sinkOfColor } from '../src/imageStats';

// 画面の批評の 3 本目：暗いテーマの判定と、ライブラリを開けないときのやり直し
const { invoke, ask } = vi.hoisted(() => ({ invoke: vi.fn(), ask: vi.fn() }));
vi.mock('../src/bridge', async (o) => ({ ...(await o<object>()), invoke }));
vi.mock('../src/dialogs/modal', async (o) => ({ ...(await o<object>()), ask }));

import { openLibrary } from '../src/dialogs/libraryDialog';

describe('暗いテーマで沈む色', () => {
  it('背景とのコントラストが 2:1 未満を沈むとする', () => {
    expect(sinkOfColor('#424242')).toBe('dark');
    expect(sinkOfColor('#217346')).toBeNull();
    expect(sinkOfColor('#ff0000')).toBeNull();
  });

  it('暗い画素が多い画像は、少し白が混じっても沈むと数える', () => {
    const px = new Uint8ClampedArray(100 * 4);
    for (let i = 0; i < 100; i++) px.set(i < 90 ? [0, 0, 0, 255] : [255, 255, 255, 255], i * 4);
    expect(analyzePixels(px, 10, 10).darkShare).toBeGreaterThanOrEqual(0.85);
  });
});

describe('アイコンライブラリを開けないとき', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    invoke.mockReset();
    ask.mockReset();
  });

  it('再試行で開けたら、閉じた扱いにしない', async () => {
    let calls = 0;
    invoke.mockImplementation((type: string) => (type === 'library.list' && calls++ === 0 ? Promise.reject(new Error('つながりません')) : Promise.resolve({ root: 'x', icons: [] })));
    ask.mockResolvedValue('retry');
    const onClose = vi.fn();
    await openLibrary(undefined, undefined, { onClose });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.modal .library-grid')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('保存先の選択を取り消したら案内に戻り、閉じたら onClose は 1 回', async () => {
    invoke.mockImplementation((type: string) => (type === 'library.list' ? Promise.reject(new Error('つながりません')) : Promise.resolve(null)));
    ask.mockResolvedValueOnce('folder').mockResolvedValueOnce('close');
    const onClose = vi.fn();
    await openLibrary(undefined, undefined, { onClose });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.modal .library-grid')).toBeNull();
  });
});
