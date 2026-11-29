// スタンプの絵を選ぶ部品（stampPick.ts）：同じ選ぶ画面がすでに開いているときは、待ち続けずに断る。
// 開く関数は、すでに開いていると何もせず結果も返さないので、先に断らないと、ペイント画面の「選ぶ」ボタンが二度と効かなくなる。
import { afterEach, describe, expect, it } from 'vitest';
import { pickStamp } from '../src/icon/stampPick';

afterEach(() => {
  document.body.replaceChildren();
});

describe('スタンプの絵を選ぶ：すでに開いているとき', () => {
  it('ライブラリの選ぶ画面（.library-grid）が開いていたら、null を返し、ダイアログを増やさない', async () => {
    const grid = document.createElement('div');
    grid.className = 'library-grid';
    document.body.append(grid);
    await expect(pickStamp('library')).resolves.toBeNull();
    expect(document.querySelectorAll('.modal').length).toBe(0);
  });

  it('アイコン集の選ぶ画面（.fluent-picker）が開いていたら、null を返す', async () => {
    const picker = document.createElement('div');
    picker.className = 'fluent-picker';
    document.body.append(picker);
    await expect(pickStamp('icons')).resolves.toBeNull();
  });

  it('断ったことは、見える通知で知らせる', async () => {
    const grid = document.createElement('div');
    grid.className = 'library-grid';
    document.body.append(grid);
    await pickStamp('library');
    expect(document.body.textContent).toContain('すでに開いています');
  });
});
