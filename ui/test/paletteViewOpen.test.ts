import { beforeEach, describe, expect, it } from 'vitest';
import { mountPalette } from '../src/views/palette';

// 画面の切り替えで開く分類は一時的で、利用者の畳み開きを上書きしない
const host = document.createElement('div');
const open = (id: string) => host.querySelector(`[aria-controls="palette-cat-${id}"]`)!.getAttribute('aria-expanded');
const mode = (m: string) => window.dispatchEvent(new CustomEvent('sash:canvasmode', { detail: { mode: m } }));

describe('パレットの分類', () => {
  beforeEach(() => {
    localStorage.clear();
    mountPalette(host);
  });

  it('Backstage の画面でだけ開き、畳んだリボンの分類は開き直さない', () => {
    (host.querySelector('[aria-controls="palette-cat-ribbon"]') as HTMLButtonElement).click();
    mode('backstage');
    expect(open('backstage')).toBe('true');
    mode('ribbon');
    expect(open('backstage')).toBe('false');
    expect(open('ribbon')).toBe('false');
    expect(localStorage.getItem('sash.palette.collapsed')).toContain('backstage');
  });
});
