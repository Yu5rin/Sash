import { describe, expect, it } from 'vitest';
import type { LibraryIconDetail, LibraryReplaceResult } from '../src/bridge';
import { decodePng, encodePng } from '../src/icon/paint/png';
import { createPixels, getPixel, setPixel, type Pixels } from '../src/icon/paint/pixels';
import { upscaleNearest } from '../src/icon/paint/transform';
import {
  applyRecolor, base64ToBytes, bytesToBase64, isNoopOp, mapHex, overLimit, planApply, prepare, RECOLOR_LIMIT, recolorIcon, summarize, undoRecolor,
  type RecolorEnv, type RecolorHost, type RecolorOp, type SaveStyle,
} from '../src/icon/recolor';
import type { IconOptions } from '../src/icon/render';
import { keyOutColor, monochrome, parseHex, replaceColor } from '../src/icon/process';
import { applyOp } from '../src/icon/recolor';

// canvas に頼る部分（出力の PNG を作る・出力の PNG を読む）は、差し替える。出力を作る関数は、元画像（1 倍・2 倍・4 倍）を
// 最近傍で出力の大きさに縮める簡単なもの（本物の process() は、ブラウザで verify-paint.mjs が確かめる）。

interface Call { size: number; mono: boolean; monoColor: string; replaceFrom: string; replaceTo: string; key: unknown; crop: unknown; padding: number; badgeColor: string }

function fakeEnv(outputs: Record<string, Pixels> = {}): RecolorEnv & { calls: Call[]; released: number } {
  const calls: Call[] = [];
  const env = {
    calls,
    released: 0,
    async readSource(bytes: Uint8Array) {
      return decodePng(bytes);
    },
    async readOutput(b64: string) {
      return outputs[b64] ?? null;
    },
    async toSource(png: Uint8Array) {
      const px = decodePng(png)!;
      return { image: { png } as unknown as ImageBitmap, isSvg: false, width: px.width, height: px.height };
    },
    render(src: { image: unknown; width: number }, o: IconOptions) {
      calls.push({ size: o.size, mono: o.mono, monoColor: o.monoColor, replaceFrom: o.replaceFrom, replaceTo: o.replaceTo, key: o.transparent ? o.key : null, crop: o.crop, padding: o.padding, badgeColor: o.badgeColor });
      const px = decodePng((src.image as { png: Uint8Array }).png)!;
      // 本物の process() と同じ順：透過する色を抜く → 縮める → 単色。出力は、読み戻せるよう、outputs に覚える
      if (o.transparent) keyOutColor(px, o.key, o.tolerance);
      const k = px.width / o.size;
      const out = createPixels(o.size, o.size);
      for (let y = 0; y < o.size; y++) for (let x = 0; x < o.size; x++) out.data.set(px.data.subarray(((y * k) * px.width + x * k) * 4, ((y * k) * px.width + x * k) * 4 + 4), (y * o.size + x) * 4);
      if (o.mono) monochrome(out, parseHex(o.monoColor));
      if (o.replace) replaceColor(out, parseHex(o.replaceFrom), parseHex(o.replaceTo), 25);
      const b64 = bytesToBase64(encodePng(out));
      outputs[b64] = out;
      return b64;
    },
    release() {
      env.released++;
    },
  };
  return env;
}

const RED = { r: 200, g: 40, b: 40, a: 255 };
const GREY = { r: 128, g: 128, b: 128, a: 255 };

/** 16×16 の絵（左上に赤、右下に灰色の半透明）。 */
function picture(): Pixels {
  const px = createPixels(16, 16);
  for (let y = 2; y < 8; y++) for (let x = 2; x < 8; x++) setPixel(px, x, y, RED);
  for (let y = 9; y < 14; y++) for (let x = 9; x < 14; x++) setPixel(px, x, y, { ...GREY, a: 128 });
  return px;
}

function detail(id: string, over: Partial<LibraryIconDetail> = {}): LibraryIconDetail {
  return { id, name: `アイコン${id}`, tags: ['t'], png: 'png-' + id, source: null, sourceName: null, sourceContentType: null, options: null, revision: 'r1', hasPrevious: false, ...over };
}

/** 描いた絵（16 → 出力 32。元画像は 2 倍）として保存されたアイコン。 */
function paintedDetail(id: string, options: Partial<IconOptions> & Record<string, unknown> = {}): LibraryIconDetail {
  const src = encodePng(upscaleNearest(picture(), 2));
  return detail(id, {
    source: bytesToBase64(src),
    sourceName: `${id}.png`,
    sourceContentType: 'image/png',
    options: { size: 32, padding: 4, trim: false, crop: null, transparent: false, key: { r: 255, g: 255, b: 255 }, tolerance: 12, mono: false, monoColor: '#1e7145', replace: false, replaceFrom: '#000000', replaceTo: '#1e7145', brightness: 0, shape: 'none', radius: 20, badge: 'plus', badgeColor: '#c42b1c', sharpen: 0, paint: { v: 1, canvas: 16 }, ...options },
  });
}

const COLORIZE_BLUE: RecolorOp = { kind: 'colorize', color: '#0000ff', lightness: 0 };

describe('焼き直しの 3 経路の選び分け（prepare）', () => {
  it('描いた絵（options.paint が通り、元画像がブロックそろい）は、描いた絵の経路', async () => {
    const p = await prepare(paintedDetail('a'), fakeEnv());
    expect(p.route).toBe('paint');
    if (p.route === 'paint') expect(p.canvas).toBe(16);
  });
  it('SVG（paint なし）は、今の出力から描いた絵にする経路', async () => {
    const out = createPixels(32, 32);
    const p = await prepare(detail('s', { source: bytesToBase64(new TextEncoder().encode('<svg/>')), sourceName: 's.svg', options: { size: 32, padding: 8 } }), fakeEnv({ 'png-s': out }));
    expect(p.route).toBe('flatten');
  });
  it('写真（paint なし）・元画像なし・ICO も、出力から描いた絵にする経路', async () => {
    const out = createPixels(32, 32);
    const env = fakeEnv({ 'png-p': out, 'png-n': out, 'png-i': out });
    expect((await prepare(detail('p', { source: bytesToBase64(encodePng(createPixels(40, 30))), options: { size: 32 } }), env)).route).toBe('flatten');
    expect((await prepare(detail('n'), env)).route).toBe('flatten');
    expect((await prepare(detail('i', { source: 'AAAA', sourceName: 'x.ico', options: {} }), env)).route).toBe('flatten');
  });
  it('写真に paint が付いたまま保存されたもの（ブロックがそろわない・大きさが合わない）は、描いた絵にしない', async () => {
    const photo = createPixels(32, 32);
    for (let i = 0; i < 32 * 32; i++) photo.data.set([i % 256, (i * 7) % 256, (i * 13) % 256, 255], i * 4);
    const d = detail('x', { source: bytesToBase64(encodePng(photo)), options: { size: 32, paint: { v: 1, canvas: 16 } } });
    expect((await prepare(d, fakeEnv({ 'png-x': createPixels(32, 32) }))).route).toBe('flatten');
    const wrong = detail('y', { source: bytesToBase64(encodePng(createPixels(30, 30))), options: { size: 32, paint: { v: 1, canvas: 16 } } });
    expect((await prepare(wrong, fakeEnv({ 'png-y': createPixels(32, 32) }))).route).toBe('flatten');
  });
  it('もっと新しい版の形式（paint.v が 2 以上）は、断る', async () => {
    const d = paintedDetail('n', { paint: { v: 2, canvas: 16 } as never });
    expect(await prepare(d, fakeEnv())).toEqual({ route: 'refuse', reason: 'newer' });
  });
  it('出力が 32 / 64 の正方形でない・読めないものは、断る', async () => {
    expect(await prepare(detail('a'), fakeEnv({ 'png-a': createPixels(48, 48) }))).toEqual({ route: 'refuse', reason: 'size' });
    expect(await prepare(detail('b'), fakeEnv({ 'png-b': createPixels(32, 16) }))).toEqual({ route: 'refuse', reason: 'size' });
    expect(await prepare(detail('c'), fakeEnv())).toEqual({ route: 'refuse', reason: 'unreadable' });
  });
});

describe('描いた絵の焼き直し', () => {
  it('絵に変えがかかり、元画像は絵の 2 倍の PNG で、仕上げの設定とバッジの色は変わらない', async () => {
    const env = fakeEnv();
    const o = await recolorIcon(paintedDetail('a'), COLORIZE_BLUE, env);
    expect(o.ok).toBe(true);
    if (!o.ok) return;
    expect(o.route).toBe('paint');
    expect(o.unchanged).toBe(false);
    const src = decodePng(base64ToBytes(o.source))!;
    expect(src.width).toBe(32);
    // 赤（2〜7）が青系になり、アルファは保たれ、透明な所は透明のまま
    const red = getPixel(src, 6, 6);
    expect(red.b).toBeGreaterThan(red.r + 50);
    expect(red.a).toBe(255);
    expect(getPixel(src, 0, 0).a).toBe(0);
    expect(getPixel(src, 20, 20).a).toBe(128);
    // 出力は、同じ仕上げ（padding 4・バッジ plus・バッジの色）で作る
    // 呼び出しは 3 回：変える前（バッジなし）・変えたあとの出力・変えたあと（バッジなし。絵が消えていないかの比べ）
    expect(env.calls).toHaveLength(3);
    expect(env.calls[1]).toMatchObject({ size: 32, padding: 4, badgeColor: '#c42b1c' });
    expect(o.options['paint']).toEqual({ v: 1, canvas: 16 });
    expect(o.options['badge']).toBe('plus');
    // 作った元画像は解放する
    expect(env.released).toBe(2); // 変える前の出力（バッジなし）を作った元画像と、新しい元画像
  });
  it('単色の設定があるときは、単色の色にも同じ変えをかける（絵の変えは、出力に出ないため）', async () => {
    const env = fakeEnv();
    const d = paintedDetail('m', { mono: true, monoColor: '#808080' });
    const o = await recolorIcon(d, COLORIZE_BLUE, env);
    expect(o.ok && o.mono).toBe(true);
    expect(env.calls[1]!.monoColor).toBe(mapHex('#808080', COLORIZE_BLUE));
    expect(env.calls[1]!.monoColor).not.toBe('#808080');
    // 単色が効いていないものは、monoColor を触らない
    const e2 = fakeEnv();
    await recolorIcon(paintedDetail('m2', { mono: false, monoColor: '#808080' }), COLORIZE_BLUE, e2);
    expect(e2.calls[1]!.monoColor).toBe('#808080');
  });
  it('色の置き換えが効いている描いた絵は、描いた絵の経路に回さず、今の出力から保存し直す（絵と設定に同じ変えをかけると、別の色が塗り替わるため）', async () => {
    const env = fakeEnv({ 'png-r': createPixels(32, 32) });
    const p = await prepare(paintedDetail('r', { replace: true, replaceFrom: '#c82828', replaceTo: '#00aa00' }), env);
    expect(p.route).toBe('flatten');
    if (p.route === 'flatten') expect(p.why).toBe('replace');
  });
  it('出力の大きさが変わるもの（元画像が 1 倍で、出力が 32）は、切り抜きの範囲を外す', async () => {
    const src = encodePng(picture()); // 16px の元画像（1 倍）
    const d = detail('c', { source: bytesToBase64(src), options: { size: 32, crop: { x: 2, y: 2, width: 8, height: 8 }, paint: { v: 1, canvas: 16 } } });
    const o = await recolorIcon(d, COLORIZE_BLUE, fakeEnv());
    expect(o.ok && o.options['crop']).toBeNull();
  });
  it('何も変わらない変え（色を置き換える元の色が絵にない）は、unchanged', async () => {
    const o = await recolorIcon(paintedDetail('u'), { kind: 'replace', from: '#00ff00', to: '#ff00ff', tolerance: 5 }, fakeEnv());
    expect(o.ok && o.unchanged).toBe(true);
  });
});

describe('描いた絵でないアイコンの焼き直し（今の出力に変えをかけて、描いた絵として保存し直す）', () => {
  const outputOf = (w: number) => {
    const px = createPixels(w, w);
    for (let y = 4; y < 12; y++) for (let x = 4; x < 12; x++) setPixel(px, x, y, RED);
    return px;
  };
  it('中立の設定の描いた絵になり、元画像は出力の画素そのもの、出力は 1:1 で写る', async () => {
    const env = fakeEnv({ 'png-s': outputOf(32) });
    const d = detail('s', { source: bytesToBase64(new TextEncoder().encode('<svg/>')), sourceName: 's.svg', sourceContentType: 'image/svg+xml', options: { size: 32, padding: 12, badge: 'check', mono: true, replace: true } });
    const o = await recolorIcon(d, COLORIZE_BLUE, env);
    expect(o.ok).toBe(true);
    if (!o.ok) return;
    expect(o.route).toBe('flatten');
    expect(o.sourceName).toBe('s.png');
    expect(o.sourceContentType).toBe('image/png');
    expect(o.options).toMatchObject({ size: 32, padding: 0, trim: false, crop: null, transparent: false, mono: false, replace: false, brightness: 0, shape: 'none', badge: 'none', sharpen: 0, paint: { v: 1, canvas: 32 } });
    const src = decodePng(base64ToBytes(o.source))!;
    expect(src.width).toBe(32);
    const px = getPixel(src, 6, 6);
    expect(px.b).toBeGreaterThan(px.r + 50);
    expect(getPixel(src, 0, 0).a).toBe(0);
    // 出力 = 元画像（1:1）
    expect(decodePng(base64ToBytes(o.png))).toEqual(src);
  });
  it('64 の出力は、キャンバス 64 で、元画像も 64（1 倍）', async () => {
    const o = await recolorIcon(detail('b'), COLORIZE_BLUE, fakeEnv({ 'png-b': outputOf(64) }));
    expect(o.ok && o.options['paint']).toEqual({ v: 1, canvas: 64 });
    expect(o.ok && o.options['size']).toBe(64);
    expect(decodePng(base64ToBytes((o as { source: string }).source))!.width).toBe(64);
  });
  it('変わらないときは unchanged（SVG を、何も変わらないのに描いた絵にしない）', async () => {
    const o = await recolorIcon(detail('g'), { kind: 'gray' }, fakeEnv({ 'png-g': (() => { const p = createPixels(32, 32); setPixel(p, 3, 3, GREY); return p; })() }));
    expect(o.ok && o.unchanged).toBe(true);
  });
  it('単色にする（mono）は、全体が 1 色になり、アルファは保つ', async () => {
    const o = await recolorIcon(detail('m'), { kind: 'mono', color: '#00ff00' }, fakeEnv({ 'png-m': outputOf(32) }));
    if (!o.ok) throw new Error('失敗');
    const src = decodePng(base64ToBytes(o.source))!;
    expect(getPixel(src, 6, 6)).toEqual({ r: 0, g: 255, b: 0, a: 255 });
    expect(getPixel(src, 0, 0).a).toBe(0);
  });
});

describe('変え方', () => {
  it('何も変えない設定を見分ける', () => {
    expect(isNoopOp({ kind: 'hsl', hue: 0, saturation: 0, lightness: 0 })).toBe(true);
    expect(isNoopOp({ kind: 'hsl', hue: 10, saturation: 0, lightness: 0 })).toBe(false);
    expect(isNoopOp({ kind: 'replace', from: '#AABBCC', to: '#aabbcc', tolerance: 10 })).toBe(true);
    expect(isNoopOp({ kind: 'gray' })).toBe(false);
  });
  it('件数の上限は 200（200 は通り、201 は超える）', () => {
    expect(RECOLOR_LIMIT).toBe(200);
    expect(overLimit(200)).toBe(false);
    expect(overLimit(201)).toBe(true);
  });
});

// ---- 適用・元に戻す（ホストの代わりに、メモリの上のライブラリ） ----

interface Entry { d: LibraryIconDetail; rev: number }

function fakeHost(entries: LibraryIconDetail[], hooks: { replaceResult?: (id: string) => LibraryReplaceResult | 'throw' | null; afterGet?: (id: string) => void } = {}) {
  const lib = new Map<string, Entry>(entries.map((d) => [d.id, { d, rev: 1 }]));
  const calls: string[] = [];
  const host: RecolorHost = {
    async get(id) {
      calls.push(`get:${id}`);
      const e = lib.get(id);
      if (!e) return null;
      const out = { ...e.d, revision: `r${e.rev}` };
      hooks.afterGet?.(id);
      return out;
    },
    async replace(req) {
      calls.push(`replace:${req.id}`);
      const e = lib.get(req.id);
      if (!e) return { ok: false, reason: 'notFound' };
      const forced = hooks.replaceResult?.(req.id);
      if (forced === 'throw') throw new Error('共有フォルダにつながりません');
      if (forced) return forced;
      if (`r${e.rev}` !== req.revision) return { ok: false, reason: 'conflict' };
      e.rev++;
      e.d = { ...e.d, png: req.png, source: req.source ?? null, sourceName: req.source ? (req.sourceName ?? null) : null, sourceContentType: req.source ? (req.sourceContentType ?? null) : null, options: (req.options as Record<string, unknown> | undefined) ?? null };
      return { ok: true, revision: `r${e.rev}` };
    },
    async save(req) {
      calls.push(`save:${req.name}`);
      const id = `new-${lib.size}`;
      lib.set(id, { d: detail(id, { name: req.name, tags: req.tags, png: req.png, source: req.source ?? null, options: (req.options as Record<string, unknown>) ?? null }), rev: 1 });
      return { id, revision: 'r1' };
    },
    async nextFrame() {
      calls.push('frame');
    },
  };
  return { host, lib, calls, touch: (id: string) => { lib.get(id)!.rev++; } };
}

const items = (ds: LibraryIconDetail[], withRev = true) => ds.map((d) => ({ id: d.id, name: d.name, revision: withRev ? d.revision : null }));

describe('適用（applyRecolor）', () => {
  it('1 件ずつ、フレームを挟んで、get → replace の順に行い、名前とタグは送らない', async () => {
    const ds = [paintedDetail('a'), paintedDetail('b')];
    const f = fakeHost(ds);
    const r = await applyRecolor(items(ds), COLORIZE_BLUE, 'overwrite', fakeEnv(), f.host);
    expect(r.written.map((w) => w.id)).toEqual(['a', 'b']);
    expect(r.skipped).toEqual([]);
    expect(f.calls).toEqual(['frame', 'get:a', 'replace:a', 'frame', 'get:b', 'replace:b']);
    // 元の中身を、元に戻すために手元に持つ
    expect(r.written[0]!.before!.png).toBe('png-a');
    expect(r.written[0]!.revision).toBe('r2');
    expect(f.lib.get('a')!.d.png).not.toBe('png-a');
  });
  it('プレビューのあとに、ほかの人が変えていたら、書かずに飛ばす（見せた中身と違うものを上書きしない）', async () => {
    const ds = [paintedDetail('a'), paintedDetail('b')];
    const f = fakeHost(ds);
    const shown = items(ds);
    f.touch('a'); // プレビューを見たあとに、ほかの人が変えた
    const r = await applyRecolor(shown, COLORIZE_BLUE, 'overwrite', fakeEnv(), f.host);
    expect(r.written.map((w) => w.id)).toEqual(['b']);
    expect(r.skipped).toEqual([{ id: 'a', name: 'アイコンa', reason: 'conflict' }]);
    expect(f.calls).not.toContain('replace:a');
  });
  it('get と replace の間に変えられたとき（ホストが衝突を返す）も、飛ばして次へ進む', async () => {
    const ds = [paintedDetail('a'), paintedDetail('b')];
    const f = fakeHost(ds, { replaceResult: (id) => (id === 'a' ? { ok: false, reason: 'conflict' } : null) });
    const r = await applyRecolor(items(ds), COLORIZE_BLUE, 'overwrite', fakeEnv(), f.host);
    expect(r.written.map((w) => w.id)).toEqual(['b']);
    expect(r.skipped.map((s) => [s.id, s.reason])).toEqual([['a', 'conflict']]);
  });
  it('回復待ち・保存中・書き込めない（権限）・消えた・例外を、理由別に飛ばし、成功の件数に数えない', async () => {
    const ds = [paintedDetail('p', { }), paintedDetail('bz'), paintedDetail('w'), paintedDetail('g'), paintedDetail('x'), paintedDetail('ok')];
    const f = fakeHost(ds, {
      replaceResult: (id) => (id === 'w' ? { ok: false, reason: 'denied' } : id === 'x' ? 'throw' : id === 'g' ? { ok: false, reason: 'notFound' } : null),
    });
    f.lib.get('p')!.d = { ...f.lib.get('p')!.d, pending: true };
    f.lib.get('bz')!.d = { ...f.lib.get('bz')!.d, busy: true };
    const r = await applyRecolor(items(ds, false), COLORIZE_BLUE, 'overwrite', fakeEnv(), f.host);
    expect(r.written.map((w) => w.id)).toEqual(['ok']);
    const by = Object.fromEntries(r.skipped.map((s) => [s.id, s.reason]));
    expect(by).toEqual({ p: 'pending', bz: 'busy', w: 'blocked', g: 'gone', x: 'error' });
    expect(r.skipped.find((s) => s.id === 'x')!.message).toContain('つながりません');
    const sum = summarize(r);
    expect(sum.changed).toBe(1);
    expect(sum.skippedTotal).toBe(5);
    expect(Object.keys(sum.skipped).sort()).toEqual(['blocked', 'busy', 'error', 'gone', 'pending']);
  });
  it('途中で例外が出ても、書いた分は残る（元に戻せる）', async () => {
    const ds = [paintedDetail('a'), paintedDetail('b'), paintedDetail('c')];
    const f = fakeHost(ds, { replaceResult: (id) => (id === 'b' ? 'throw' : null) });
    const r = await applyRecolor(items(ds), COLORIZE_BLUE, 'overwrite', fakeEnv(), f.host);
    expect(r.written.map((w) => w.id)).toEqual(['a', 'c']);
    const u = await undoRecolor(r.written, f.host);
    expect(u.restored).toEqual(['a', 'c']);
    expect(f.lib.get('a')!.d.png).toBe('png-a');
  });
  it('変わらないものと、断ったもの（もっと新しい版）は、書かずに飛ばす', async () => {
    const ds = [paintedDetail('u'), paintedDetail('n', { paint: { v: 2, canvas: 16 } as never })];
    const f = fakeHost(ds);
    const r = await applyRecolor(items(ds), { kind: 'replace', from: '#00ff00', to: '#ff00ff', tolerance: 5 }, 'overwrite', fakeEnv(), f.host);
    expect(r.skipped.map((s) => [s.id, s.reason])).toEqual([['u', 'unchanged'], ['n', 'newer']]);
    expect(f.calls.filter((c) => c.startsWith('replace'))).toEqual([]);
  });
  it('中止（signal）：いまの 1 件を終えて止まり、残りは notRun。書いた分は元に戻せる', async () => {
    const ds = [paintedDetail('a'), paintedDetail('b'), paintedDetail('c')];
    const f = fakeHost(ds);
    const signal = { aborted: false };
    const r = await applyRecolor(items(ds), COLORIZE_BLUE, 'overwrite', fakeEnv(), f.host, { signal, onProgress: (done) => { if (done === 1) signal.aborted = true; } });
    expect(r.aborted).toBe(true);
    // b を始めるところ（onProgress(1)）で中止を押した：b は始めてしまったので終え、c から先は行わない
    expect(r.written.map((w) => w.id)).toEqual(['a', 'b']);
    expect(r.skipped.map((s) => [s.id, s.reason])).toEqual([['c', 'notRun']]);
  });
  it('書けたのに revision が返らなかったときは、書いたものとして数え、元に戻すでは上書きしない（安全な側）', async () => {
    const ds = [paintedDetail('a')];
    const f = fakeHost(ds, { replaceResult: () => ({ ok: true }) });
    const r = await applyRecolor(items(ds), COLORIZE_BLUE, 'overwrite', fakeEnv(), f.host);
    expect(r.written.map((w) => w.id)).toEqual(['a']);
    expect(r.skipped).toEqual([]);
    const u = await undoRecolor(r.written, f.host);
    expect(u.restored).toEqual([]);
    expect(u.skipped.map((s) => s.reason)).toEqual(['conflict']);
  });
  it('「元を残して新しいアイコンとして保存」：replace を呼ばず、元のアイコンは変わらず、新しいものに名前の印を付ける', async () => {
    const ds = [paintedDetail('a')];
    const f = fakeHost(ds);
    const style: SaveStyle = 'new';
    const r = await applyRecolor(items(ds), COLORIZE_BLUE, style, fakeEnv(), f.host, { newNameSuffix: '（色違い）' });
    expect(f.calls.filter((c) => c.startsWith('replace'))).toEqual([]);
    expect(f.calls).toContain('save:アイコンa（色違い）');
    expect(f.lib.get('a')!.d.png).toBe('png-a');
    expect(r.written[0]!.newId).toBe('new-1');
    expect(r.written[0]!.before).toBeNull();
    expect(f.lib.get('new-1')!.d.tags).toEqual(['t']);
  });
});

describe('元に戻す（undoRecolor）', () => {
  it('手元の前の中身で書き直す。source がなかったものは、source を送らない', async () => {
    const withSource = paintedDetail('a');
    const noSource = detail('n', { options: null });
    const f = fakeHost([withSource, noSource]);
    const r = await applyRecolor(items([withSource, noSource]), COLORIZE_BLUE, 'overwrite', fakeEnv({ 'png-n': (() => { const p = createPixels(32, 32); setPixel(p, 3, 3, RED); return p; })() }), f.host);
    expect(r.written).toHaveLength(2);
    expect(f.lib.get('n')!.d.source).not.toBeNull(); // 描いた絵として保存し直した
    const u = await undoRecolor(r.written, f.host);
    expect(u.restored).toEqual(['a', 'n']);
    expect(u.skipped).toEqual([]);
    expect(f.lib.get('a')!.d.png).toBe('png-a');
    expect(f.lib.get('a')!.d.source).toBe(withSource.source);
    expect(f.lib.get('n')!.d.source).toBeNull();
    expect(f.lib.get('n')!.d.options).toBeNull();
  });
  it('書いたあとに、ほかの人が変えたものは、上書きせず飛ばす', async () => {
    const ds = [paintedDetail('a'), paintedDetail('b')];
    const f = fakeHost(ds);
    const r = await applyRecolor(items(ds), COLORIZE_BLUE, 'overwrite', fakeEnv(), f.host);
    f.touch('a');
    const u = await undoRecolor(r.written, f.host);
    expect(u.restored).toEqual(['b']);
    expect(u.skipped.map((s) => [s.id, s.reason])).toEqual([['a', 'conflict']]);
    expect(f.lib.get('a')!.d.png).not.toBe('png-a');
  });
  it('新しいアイコンとして保存したものは、戻す対象にならない（元は変わっていない）', async () => {
    const ds = [paintedDetail('a')];
    const f = fakeHost(ds);
    const r = await applyRecolor(items(ds), COLORIZE_BLUE, 'new', fakeEnv(), f.host);
    const u = await undoRecolor(r.written, f.host);
    expect(u).toEqual({ restored: [], skipped: [] });
  });
});

describe('書き込みの対象（planApply）：プレビューで「変える」と見せたものだけ', () => {
  const ok = { ok: true as const, route: 'paint' as const, unchanged: false, png: 'p', source: 's', sourceName: 'n', sourceContentType: 'image/png' as const, options: {}, mono: false };
  it('変えると見せたものだけを対象にし、ほかは、ホストを呼ばずに、プレビューで見せた理由のまま飛ばす', () => {
    const plan = planApply([
      { id: 'a', name: 'A', state: 'ready', revision: 'r1', outcome: ok },
      { id: 'b', name: 'B', state: 'busy', revision: null },
      { id: 'c', name: 'C', state: 'pending', revision: null },
      { id: 'd', name: 'D', state: 'gone', revision: null },
      { id: 'e', name: 'E', state: 'error', revision: null, message: '読めない' },
      { id: 'f', name: 'F', state: 'ready', revision: 'r1', outcome: { ok: false, reason: 'newer' } },
      { id: 'g', name: 'G', state: 'ready', revision: 'r1', outcome: { ...ok, unchanged: true } },
      { id: 'h', name: 'H', state: 'ready', revision: 'r2', outcome: ok },
    ]);
    expect(plan.items).toEqual([{ id: 'a', name: 'A', revision: 'r1' }, { id: 'h', name: 'H', revision: 'r2' }]);
    expect(plan.skipped.map((s) => [s.id, s.reason])).toEqual([['b', 'busy'], ['c', 'pending'], ['d', 'gone'], ['e', 'error'], ['f', 'newer'], ['g', 'unchanged']]);
    expect(plan.skipped.find((s) => s.id === 'e')!.message).toBe('読めない');
  });
  it('プレビューのとき保存中・回復待ちだったものは、そのあと使える状態に戻っても、対象にならない（revision を持たず、衝突の確かめなしに書いてしまうため）', () => {
    const plan = planApply([{ id: 'b', name: 'B', state: 'busy', revision: null }]);
    expect(plan.items).toEqual([]);
  });
  it('revision が取れていない行は、ready でも対象にしない', () => {
    expect(planApply([{ id: 'a', name: 'A', state: 'ready', revision: null, outcome: ok }]).items).toEqual([]);
  });
});

describe('透過する色が効いている描いた絵（変えたあとの出力で、絵が消えない）', () => {
  /** 白地に赤と青の絵（16×16）。options は透過する色 key（既定は白）を効かせる。 */
  function keyed(key = { r: 255, g: 255, b: 255 }): LibraryIconDetail {
    const px = createPixels(16, 16);
    for (let i = 0; i < 256; i++) px.data.set([255, 255, 255, 255], i * 4);
    for (let y = 2; y < 8; y++) for (let x = 2; x < 8; x++) setPixel(px, x, y, { r: 220, g: 30, b: 30, a: 255 });
    for (let y = 9; y < 14; y++) for (let x = 9; x < 14; x++) setPixel(px, x, y, { r: 30, g: 30, b: 220, a: 255 });
    const src = encodePng(upscaleNearest(px, 2));
    return detail('k', {
      source: bytesToBase64(src), sourceName: 'k.png', sourceContentType: 'image/png',
      options: { size: 32, padding: 0, trim: false, crop: null, transparent: true, key, tolerance: 12, mono: false, monoColor: '#1e7145', replace: false, replaceFrom: '#000000', replaceTo: '#1e7145', brightness: 0, shape: 'none', radius: 20, badge: 'none', badgeColor: '#c42b1c', sharpen: 0, paint: { v: 1, canvas: 16 } },
    });
  }
  /** いまの設定で出力を作って、png に入れる（本物のライブラリのアイコンと同じ状態）。 */
  async function withOutput(d: LibraryIconDetail, env: RecolorEnv): Promise<LibraryIconDetail> {
    const image = await env.toSource(base64ToBytes(d.source!));
    return { ...d, png: env.render(image, d.options as unknown as IconOptions) };
  }
  const opaque = (b64: string, outputs: Record<string, Pixels>) => outputs[b64]!.data.filter((_, i) => i % 4 === 3 && outputs[b64]!.data[i]! >= 128).length;

  it.each<[string, RecolorOp]>([
    ['単色にする', { kind: 'mono', color: '#00aa00' }],
    ['色調をそろえる', { kind: 'colorize', color: '#1e7145', lightness: 0 }],
    ['グレースケール', { kind: 'gray' }],
    ['彩度 −100', { kind: 'hsl', hue: 0, saturation: -100, lightness: 0 }],
  ])('白を key にした絵に「%s」をかけても、不透明な画素の数が保たれる', async (_n, op) => {
    const outputs: Record<string, Pixels> = {};
    const env = fakeEnv(outputs);
    const d = await withOutput(keyed(), env);
    const before = opaque(d.png, outputs);
    expect(before).toBeGreaterThan(0);
    const o = await recolorIcon(d, op, env);
    expect(o.ok).toBe(true);
    if (!o.ok) return;
    expect(opaque(o.png, outputs)).toBe(before);
    // 抜いた白は、絵のアルファに焼き込まれ、出力でもう一度抜かない
    expect(o.options['transparent']).toBe(false);
    expect(getPixel(decodePng(base64ToBytes(o.source))!, 0, 0).a).toBe(0);
  });
  it('key を絵の中の色（赤）にして色調をそろえても、変えたあとの色が抜かれて減らない', async () => {
    const outputs: Record<string, Pixels> = {};
    const env = fakeEnv(outputs);
    const d = await withOutput(keyed({ r: 220, g: 30, b: 30 }), env);
    const before = opaque(d.png, outputs);
    const o = await recolorIcon(d, { kind: 'colorize', color: '#1e7145', lightness: 0 }, env);
    expect(o.ok && opaque(o.png, outputs)).toBe(before);
  });
  it('単色の設定と透過する色の両方が効いていても、不透明な画素の数が保たれる', async () => {
    const outputs: Record<string, Pixels> = {};
    const env = fakeEnv(outputs);
    const d = await withOutput({ ...keyed(), options: { ...keyed().options, mono: true } }, env);
    const before = opaque(d.png, outputs);
    const o = await recolorIcon(d, { kind: 'mono', color: '#ffffff' }, env);
    expect(o.ok && opaque(o.png, outputs)).toBe(before);
  });
  it('出力の絵が半分未満になる（空になる）ものは、書かずに断る（最後の砦）', async () => {
    const outputs: Record<string, Pixels> = {};
    const env = fakeEnv(outputs);
    const d = await withOutput(keyed(), env);
    const blank = bytesToBase64(encodePng(createPixels(32, 32)));
    outputs[blank] = createPixels(32, 32);
    env.render = () => blank;
    expect(await recolorIcon(d, COLORIZE_BLUE, env)).toEqual({ ok: false, reason: 'vanish' });
  });
  it('消える変えは、適用でも「飛ばした」に数えられ、書かれない', async () => {
    const outputs: Record<string, Pixels> = {};
    const env = fakeEnv(outputs);
    const d = await withOutput(keyed(), env);
    const blank = bytesToBase64(encodePng(createPixels(32, 32)));
    outputs[blank] = createPixels(32, 32);
    env.render = () => blank;
    const f = fakeHost([d]);
    const r = await applyRecolor(items([d]), COLORIZE_BLUE, 'overwrite', env, f.host);
    expect(r.written).toEqual([]);
    expect(r.skipped.map((s) => s.reason)).toEqual(['vanish']);
    expect(f.calls.filter((c) => c.startsWith('replace'))).toEqual([]);
  });
});

describe('いまある前の版が置き換わる件数（planApply の replacesPrevious）', () => {
  const ok = { ok: true as const, route: 'paint' as const, unchanged: false, png: 'p', source: 's', sourceName: 'n', sourceContentType: 'image/png' as const, options: {}, mono: false };
  it('書くもののうち、前の版を持つものだけを数える（飛ばすものは数えない）', () => {
    const plan = planApply([
      { id: 'a', name: 'A', state: 'ready', revision: 'r', hasPrevious: true, outcome: ok },
      { id: 'b', name: 'B', state: 'ready', revision: 'r', hasPrevious: false, outcome: ok },
      { id: 'c', name: 'C', state: 'ready', revision: 'r', hasPrevious: true, outcome: { ok: false, reason: 'vanish' } },
    ]);
    expect(plan.replacesPrevious).toBe(1);
    expect(plan.skipped.map((s) => s.reason)).toEqual(['vanish']);
  });
});

describe('色の置き換えが効いている絵：「元の出力に変えを直接かけたもの」と一致する', () => {
  /** 赤・青・灰色の絵。赤→緑の置き換えが効いている（青は対象外）。 */
  function replaced(): LibraryIconDetail {
    const px = createPixels(16, 16);
    for (let y = 2; y < 7; y++) for (let x = 2; x < 7; x++) setPixel(px, x, y, { r: 200, g: 40, b: 40, a: 255 });
    for (let y = 9; y < 14; y++) for (let x = 9; x < 14; x++) setPixel(px, x, y, { r: 40, g: 40, b: 200, a: 255 });
    for (let y = 2; y < 7; y++) for (let x = 9; x < 14; x++) setPixel(px, x, y, { r: 130, g: 130, b: 130, a: 255 });
    return detail('rp', {
      source: bytesToBase64(encodePng(upscaleNearest(px, 2))), sourceName: 'r.png', sourceContentType: 'image/png',
      options: { size: 32, padding: 0, trim: false, crop: null, transparent: false, key: { r: 255, g: 255, b: 255 }, tolerance: 12, mono: false, monoColor: '#1e7145', replace: true, replaceFrom: '#c82828', replaceTo: '#00aa00', brightness: 0, shape: 'none', radius: 20, badge: 'none', badgeColor: '#c42b1c', sharpen: 0, paint: { v: 1, canvas: 16 } },
    });
  }
  it.each<[string, RecolorOp]>([
    ['グレースケール', { kind: 'gray' }],
    ['彩度 −100', { kind: 'hsl', hue: 0, saturation: -100, lightness: 0 }],
    ['色調をそろえる', { kind: 'colorize', color: '#1e7145', lightness: 0 }],
    ['色相の回転', { kind: 'hsl', hue: 90, saturation: 0, lightness: 0 }],
  ])('「%s」をかけた出力が、元の出力に変えを直接かけたものと一致する', async (_n, op) => {
    const outputs: Record<string, Pixels> = {};
    const env = fakeEnv(outputs);
    const d = replaced();
    const image = await env.toSource(base64ToBytes(d.source!));
    const orig = env.render(image, d.options as unknown as IconOptions);
    const o = await recolorIcon({ ...d, png: orig }, op, env);
    expect(o.ok && o.route).toBe('flatten');
    if (!o.ok) return;
    const want = clonePixelsForTest(outputs[orig]!);
    applyOp(want, op);
    expect(Array.from(outputs[o.png]!.data)).toEqual(Array.from(want.data));
  });
});

describe('透過する色が効いている絵の「変わらない」判定と、バッジのある絵の消える判定', () => {
  it('透過する色が効いている絵に、何も変えない変えをかけると、unchanged（焼き込む前の絵と比べない）', async () => {
    const px = createPixels(16, 16);
    for (let i = 0; i < 256; i++) px.data.set([255, 255, 255, 255], i * 4);
    setPixel(px, 4, 4, { r: 200, g: 40, b: 40, a: 255 });
    const d = detail('u2', {
      source: bytesToBase64(encodePng(upscaleNearest(px, 2))), sourceName: 'u.png', sourceContentType: 'image/png',
      options: { size: 32, padding: 0, trim: false, crop: null, transparent: true, key: { r: 255, g: 255, b: 255 }, tolerance: 12, mono: false, monoColor: '#1e7145', replace: false, replaceFrom: '#000000', replaceTo: '#1e7145', brightness: 0, shape: 'none', radius: 20, badge: 'none', badgeColor: '#c42b1c', sharpen: 0, paint: { v: 1, canvas: 16 } },
    });
    const o = await recolorIcon(d, { kind: 'hsl', hue: 0, saturation: 0, lightness: 0 }, fakeEnv({ 'png-u2': createPixels(32, 32) }));
    expect(o.ok && o.unchanged).toBe(true);
  });
  it('バッジのある細い絵が消えても、バッジを除いて数えるので見逃さない', async () => {
    const outputs: Record<string, Pixels> = {};
    const env = fakeEnv(outputs);
    const real = env.render.bind(env);
    const d = paintedDetail('bd'); // badge: 'plus'
    const blank = createPixels(32, 32);
    const badgeOnly = createPixels(32, 32);
    for (let y = 20; y < 30; y++) for (let x = 20; x < 30; x++) setPixel(badgeOnly, x, y, { r: 196, g: 43, b: 28, a: 255 });
    const bBlank = bytesToBase64(encodePng(blank));
    const bBadge = bytesToBase64(encodePng(badgeOnly));
    outputs[bBlank] = blank;
    outputs[bBadge] = badgeOnly;
    let n = 0;
    env.render = (src, o) => {
      n++;
      if (n === 1) return real(src, o); // 変える前（バッジなし）：絵がある
      return o.badge === 'none' ? bBlank : bBadge; // 変えたあと：絵は消え、バッジだけが残る
    };
    expect(await recolorIcon({ ...d, png: 'x' }, COLORIZE_BLUE, env)).toEqual({ ok: false, reason: 'vanish' });
  });
});

function clonePixelsForTest(px: Pixels): Pixels {
  return { data: new Uint8ClampedArray(px.data), width: px.width, height: px.height };
}
