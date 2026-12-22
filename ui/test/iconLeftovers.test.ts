import { beforeEach, describe, expect, it, vi } from 'vitest';

// 画面の批評の 3 本目の残り：取り込んだときの題、画像を選ぶまで隠す設定、選んだチップは畳んでも残る
const { invoke, paint } = vi.hoisted(() => ({ invoke: vi.fn(), paint: vi.fn() }));
vi.mock('../src/bridge', async (o) => ({ ...(await o<object>()), invoke }));
vi.mock('../src/icon/paint/paintDialog', async (o) => ({ ...(await o<object>()), openPaintDialog: paint }));

import { app } from '../src/app';
import { openFluentPicker } from '../src/fluent/fluentDialog';
import { openIconDialog } from '../src/icon/iconDialog';
import { importMsoAndEdit } from '../src/icon/paint/embeddedEdit';
import { createPixels } from '../src/icon/paint/pixels';
import { encodePng } from '../src/icon/paint/png';
import { allElements, pathOf } from '../src/model';

const XML = '<customUI xmlns="http://schemas.microsoft.com/office/2009/07/customui"><ribbon><tabs><tab id="t" label="T"><group id="g" label="G"><button id="btnA" label="集計する" imageMso="Copy"/></group></tab></tabs></ribbon></customUI>';

describe('アイコンの画面の残り', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    invoke.mockReset();
    invoke.mockResolvedValue({ status: 'ok', icons: [], modules: [] });
    paint.mockReset();
    app.open({ path: 'C:\\book.xlsm', parts: [{ version: 'office2010', xml: XML, images: [] }], fingerprint: null } as never);
  });

  it('組み込みアイコンを取り込むと、題は要素のラベル。画像の名前は変わらない', async () => {
    const bytes = encodePng(createPixels(32, 32));
    invoke.mockResolvedValue({ Copy: btoa(String.fromCharCode(...bytes)) });
    const el = allElements(app.store!.doc).find((e) => e.getAttribute('id') === 'btnA')!;
    await importMsoAndEdit('Copy', pathOf(el));
    expect(paint).toHaveBeenCalledTimes(1);
    expect(paint.mock.calls[0]![0]).toMatchObject({ title: '集計する', name: 'Copy' });
  });

  it('画像を選ぶまでは、加工の設定を隠して案内を出す', () => {
    openIconDialog(null);
    const note = document.querySelector<HTMLElement>('.icon-no-source')!;
    expect(note.hidden).toBe(false);
    expect((note.nextElementSibling as HTMLElement).hidden).toBe(true);
    document.querySelector<HTMLButtonElement>('.modal-close')!.click();
  });

  it('選んだカテゴリのチップは、畳んでも出たまま', async () => {
    await openFluentPicker(() => undefined);
    const chips = () => [...document.querySelectorAll<HTMLButtonElement>('button.fluent-chip')];
    const more = () => chips().find((c) => c.hasAttribute('aria-expanded'))!;
    await vi.waitFor(() => expect(more().hidden).toBe(false));
    more().click();
    const picked = chips().filter((c) => !c.hidden && !c.hasAttribute('aria-expanded')).at(-1)!;
    const id = picked.textContent;
    picked.click();
    await vi.waitFor(() => expect(more().getAttribute('aria-expanded')).toBe('true'));
    more().click();
    const still = chips().find((c) => c.classList.contains('active'))!;
    expect(still.hidden).toBe(false);
    expect(still.textContent!.replace(/\d+$/, '')).toBe(id!.replace(/\d+$/, ''));
  });
});
