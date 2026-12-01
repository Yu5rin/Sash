import { describe, expect, it } from 'vitest';
import { buildSvg, type FluentVariant } from '../src/fluent/fluent';
import type { CanvasSize } from '../src/icon/paint/doc';
import { buildChunkPayload, carriedFromRead, chunkForPicture, cleanLayerName, parseChunkPayload, readLayers, type ChunkLayers } from '../src/icon/paint/layerChunk';
import { checkPngRef, checkSvg, sanitizeRecipe } from '../src/icon/paint/layerRecipe';
import { compositeLayers, samePixelBytes } from '../src/icon/paint/layers';
import { loadSourceLayers, paintSourceBytes } from '../src/icon/paint/paintSource';
import { createPixels, clonePixels } from '../src/icon/paint/pixels';
import { decodePng, encodePng, readSaShChunk } from '../src/icon/paint/png';
import { recoverFromSource } from '../src/icon/paint/transform';
import { allIcons } from './helpers/allIcons';
import { chunkAt, chunkTypes, crc32, flatOf, layer, payloadOf, plainSource, randomPixels, renameChunk, rewriteJson, rng, sampleLayers, SVG, sourceWithLayers, withPayload, withVersion } from './helpers/layerFixtures';

function expectLayers(r: ReturnType<typeof readLayers>): ChunkLayers {
  if (r.kind !== 'layers') throw new Error(`レイヤーが読めない：${JSON.stringify(r)}`);
  return r.value;
}

describe('保存形式：チャンクの置き場所と並び', () => {
  it('saSH は IHDR の直後・IDAT の前に 1 つ。CRC つき。中身は 版 1・JSON の長さ 4・JSON・各レイヤーの RGBA（下から順）', () => {
    const l = sampleLayers(16, 3);
    const { bytes } = sourceWithLayers(l, 16, 2);
    expect(chunkTypes(bytes)).toEqual(['IHDR', 'saSH', 'IDAT', 'IEND']);
    const p = payloadOf(bytes);
    expect(p[0]).toBe(1);
    const jsonLen = new DataView(p.buffer, p.byteOffset).getUint32(1);
    expect(p.length).toBe(5 + jsonLen + 3 * 16 * 16 * 4);
    const meta = JSON.parse(new TextDecoder().decode(p.subarray(5, 5 + jsonLen))) as { canvas: number; active: number; layers: unknown[] };
    expect(meta.canvas).toBe(16);
    expect(meta.active).toBe(2);
    expect(meta.layers).toHaveLength(3);
    // 画素は、下から順にそのまま
    expect([...p.subarray(5 + jsonLen, 5 + jsonLen + 16 * 16 * 4)]).toEqual([...l.layers[0]!.pixels.data]);
    // CRC：種類とデータにかかる
    const at = chunkAt(bytes, 'saSH');
    const v = new DataView(bytes.buffer, bytes.byteOffset);
    expect(v.getUint32(at + 8 + p.length)).toBe(crc32(bytes.subarray(at + 4, at + 8 + p.length)));
  });
  it('チャンクを渡さない encodePng は、これまでと 1 バイトも違わない（出力の PNG・レイヤーのない元画像）', async () => {
    const old = await import('./fixtures/old-v041/png');
    const px = randomPixels(16, rng(2));
    expect([...encodePng(px)]).toEqual([...old.encodePng(px)]);
    expect([...encodePng(px, { saSH: null })]).toEqual([...old.encodePng(px)]);
    expect(chunkTypes(encodePng(px))).toEqual(['IHDR', 'IDAT', 'IEND']);
  });
  it('1・2・4 倍の元画像、16・32・64 のキャンバス、1〜8 枚の往復で、名前・表示・不透明度・レシピ・画素・active がそのまま戻る', () => {
    for (const canvas of [16, 32, 64] as CanvasSize[]) {
      for (const scale of [1, 2, 4]) {
        for (const n of [1, 2, 4, 8]) {
          const l = sampleLayers(canvas, n, canvas + scale + n);
          const { bytes, flat } = sourceWithLayers(l, canvas, scale);
          const back = expectLayers(readLayers(bytes, canvas));
          expect(back.active).toBe(l.active);
          expect(back.layers).toHaveLength(n);
          back.layers.forEach((b, i) => {
            const o = l.layers[i]!;
            expect([b.name, b.visible, b.opacity]).toEqual([o.name, o.visible, o.opacity]);
            expect(b.recipe).toEqual(o.recipe);
            expect(samePixelBytes(b.pixels, o.pixels)).toBe(true);
          });
          // 不変条件 1：見える絵は元画像から戻した絵と同じ
          expect(samePixelBytes(compositeLayers(back.layers, canvas, canvas), recoverFromSource(decodePng(bytes)!, canvas)!)).toBe(true);
          expect(samePixelBytes(flat, recoverFromSource(decodePng(bytes)!, canvas)!)).toBe(true);
        }
      }
    }
  });
  it('チャンクがなければ none（旧版の絵）', () => {
    const l = sampleLayers(16, 2);
    expect(readLayers(plainSource(flatOf(l, 16)), 16)).toEqual({ kind: 'none' });
    expect(readSaShChunk(new Uint8Array(0))).toEqual({ kind: 'none' });
    expect(readSaShChunk(new Uint8Array(100))).toEqual({ kind: 'none' });
  });
});

describe('読むときの検査：どれに通らなくても、例外なしで「1 枚の絵として開く」（rejected）になる', () => {
  const canvas: CanvasSize = 16;
  const base = () => sourceWithLayers(sampleLayers(canvas, 3, 11), canvas, 2).bytes;
  const rejected = (bytes: Uint8Array, c: CanvasSize = canvas) => {
    const r = readLayers(bytes, c);
    expect(r.kind).toBe('rejected');
    return r;
  };
  /** 検査の対象にだけ当てる（CRC を付け直したもの）。 */
  const mut = (edit: (meta: Record<string, unknown>) => void) => withPayload(base(), rewriteJson(payloadOf(base()), edit));

  it('元の（壊していない）ものは通る', () => {
    expect(readLayers(base(), canvas).kind).toBe('layers');
  });
  it('長さが合わない：データが 1 バイト足りない・多い', () => {
    const p = payloadOf(base());
    rejected(withPayload(base(), p.subarray(0, p.length - 1)));
    const more = new Uint8Array(p.length + 1);
    more.set(p);
    rejected(withPayload(base(), more));
  });
  it('チャンクの長さの欄が、ファイルより大きい・1MB を超える', () => {
    const b = new Uint8Array(base());
    const at = chunkAt(b, 'saSH');
    new DataView(b.buffer).setUint32(at, b.length);
    expect(readLayers(b, canvas).kind).toBe('rejected');
    const b2 = new Uint8Array(base());
    new DataView(b2.buffer).setUint32(at, 0xffffffff);
    expect(readLayers(b2, canvas).kind).toBe('rejected');
  });
  it('CRC 違い（データの 1 バイト・CRC 自身）', () => {
    const b = new Uint8Array(base());
    const at = chunkAt(b, 'saSH');
    b[at + 8 + 20] = b[at + 8 + 20]! ^ 1;
    expect(rejected(b)).toEqual({ kind: 'rejected', reason: 'broken' });
    const c = new Uint8Array(base());
    const len = new DataView(c.buffer).getUint32(at);
    c[at + 8 + len] = c[at + 8 + len]! ^ 0x80;
    expect(rejected(c)).toEqual({ kind: 'rejected', reason: 'broken' });
  });
  it('JSON が壊れている（途中で切れる・記号が違う・UTF-8 として正しくない・オブジェクトでない）', () => {
    const p = payloadOf(base());
    const jsonLen = new DataView(p.buffer, p.byteOffset).getUint32(1);
    const cut = new Uint8Array(p);
    cut.fill(0x7b, 5 + jsonLen - 3, 5 + jsonLen); // 終わりを { で潰す
    rejected(withPayload(base(), cut));
    const bad = new Uint8Array(p);
    bad[5 + 4] = 0xff; // 0xff は UTF-8 に現れない
    rejected(withPayload(base(), bad));
    for (const text of ['[]', 'null', '123', '"x"', '{', '']) {
      const json = new TextEncoder().encode(text);
      const q = new Uint8Array(5 + json.length + 3 * 1024);
      q[0] = 1;
      new DataView(q.buffer).setUint32(1, json.length);
      q.set(json, 5);
      rejected(withPayload(base(), q));
    }
  });
  it('レイヤーが 9 枚・0 枚・配列でない', () => {
    // 9 枚：JSON は 9 枚分、画素も 9 枚分そろえて、枚数の上限だけに引っかかるようにする
    const p = payloadOf(base());
    const jsonLen = new DataView(p.buffer, p.byteOffset).getUint32(1);
    const one = JSON.parse(new TextDecoder().decode(p.subarray(5, 5 + jsonLen))) as { layers: unknown[] };
    const meta = { canvas: 16, active: 0, layers: Array.from({ length: 9 }, () => one.layers[0]) };
    const json = new TextEncoder().encode(JSON.stringify(meta));
    const q = new Uint8Array(5 + json.length + 9 * 1024);
    q[0] = 1;
    new DataView(q.buffer).setUint32(1, json.length);
    q.set(json, 5);
    rejected(withPayload(base(), q));
    // 8 枚なら、同じ作りで通る形になる（枚数だけが理由であることの確かめ。画素が合わないので mismatch まで進む）
    const meta8 = { ...meta, layers: meta.layers.slice(0, 8) };
    const json8 = new TextEncoder().encode(JSON.stringify(meta8));
    const q8 = new Uint8Array(5 + json8.length + 8 * 1024);
    q8[0] = 1;
    new DataView(q8.buffer).setUint32(1, json8.length);
    q8.set(json8, 5);
    expect(rejected(withPayload(base(), q8))).toEqual({ kind: 'rejected', reason: 'mismatch' });
    rejected(mut((m) => (m['layers'] = [])));
    rejected(mut((m) => (m['layers'] = {})));
    rejected(mut((m) => delete m['layers']));
  });
  it('画素のバイト数が違う（JSON の枚数と画素の量が合わない）', () => {
    rejected(mut((m) => ((m['layers'] as unknown[]).pop())));
  });
  it('canvas が違う（JSON の値・呼び出し側の値）', () => {
    rejected(mut((m) => (m['canvas'] = 32)));
    rejected(mut((m) => (m['canvas'] = '16')));
    rejected(mut((m) => delete m['canvas']));
    expect(readLayers(base(), 32).kind).toBe('rejected');
    expect(readLayers(base(), 64).kind).toBe('rejected');
  });
  it('不透明度が範囲外・整数でない・数でない', () => {
    for (const v of [101, -1, 50.5, '50', null, true, 1e9, Number.MAX_SAFE_INTEGER]) rejected(mut((m) => (((m['layers'] as Record<string, unknown>[])[1]!)['opacity'] = v)));
  });
  it('表示が真偽でない・名前が長い／制御文字／文字でない', () => {
    rejected(mut((m) => (((m['layers'] as Record<string, unknown>[])[0]!)['visible'] = 1)));
    rejected(mut((m) => (((m['layers'] as Record<string, unknown>[])[0]!)['name'] = 'あ'.repeat(65))));
    rejected(mut((m) => (((m['layers'] as Record<string, unknown>[])[0]!)['name'] = 'a\nb')));
    rejected(mut((m) => (((m['layers'] as Record<string, unknown>[])[0]!)['name'] = 'a\u0000b')));
    rejected(mut((m) => (((m['layers'] as Record<string, unknown>[])[0]!)['name'] = 123)));
    // 64 文字ちょうどは通る（絵文字などの対は 1 文字と数える）
    expect(readLayers(mut((m) => (((m['layers'] as Record<string, unknown>[])[0]!)['name'] = '😀'.repeat(64))), canvas).kind).toBe('layers');
    expect(readLayers(mut((m) => (((m['layers'] as Record<string, unknown>[])[0]!)['name'] = '')), canvas).kind).toBe('layers');
    // 対にならないサロゲート（JSON のエスケープで書ける）
    const p = payloadOf(base());
    const text = new TextDecoder().decode(p.subarray(5, 5 + new DataView(p.buffer, p.byteOffset).getUint32(1))).replace('"下絵"', '"\\ud800"');
    const json = new TextEncoder().encode(text);
    const q = new Uint8Array(5 + json.length + 3 * 1024);
    q.set(p.subarray(0, 1));
    new DataView(q.buffer).setUint32(1, json.length);
    q.set(json, 5);
    q.set(p.subarray(5 + new DataView(p.buffer, p.byteOffset).getUint32(1)), 5 + json.length);
    rejected(withPayload(base(), q));
  });
  it('版が 0・active が範囲外', () => {
    const p = new Uint8Array(payloadOf(base()));
    for (const v of [0]) { // 版 0 は壊れている（2 以上は newer。拡張の規則の試験を見る）
      const q = new Uint8Array(p);
      q[0] = v;
      rejected(withPayload(base(), q));
    }
    for (const v of [-1, 3, 1.5, '0', null]) rejected(mut((m) => (m['active'] = v)));
  });
  it('JSON が 256KB を超える・チャンクが 1MB を超える', () => {
    const big = mut((m) => (m['pad'] = 'x'.repeat(256 * 1024)));
    rejected(big);
    const p = payloadOf(base());
    const huge = new Uint8Array(1024 * 1024 + 1);
    huge.set(p);
    rejected(withPayload(base(), huge));
  });
  it('チャンクが 2 つ・IDAT のあと・先頭が IHDR でないものは、使わない', () => {
    const b = base();
    const at = chunkAt(b, 'saSH');
    const len = new DataView(b.buffer, b.byteOffset).getUint32(at);
    const chunk = b.slice(at, at + 12 + len);
    const twice = new Uint8Array(b.length + chunk.length);
    twice.set(b.subarray(0, at + chunk.length));
    twice.set(chunk, at + chunk.length);
    twice.set(b.subarray(at + chunk.length), at + 2 * chunk.length);
    expect(chunkTypes(twice)).toEqual(['IHDR', 'saSH', 'saSH', 'IDAT', 'IEND']);
    expect(rejected(twice)).toEqual({ kind: 'rejected', reason: 'broken' });
    // IDAT のあと（IEND の前）
    const after = new Uint8Array(b.length);
    const without = new Uint8Array(b.length - chunk.length);
    without.set(b.subarray(0, at));
    without.set(b.subarray(at + chunk.length), at);
    after.set(without.subarray(0, without.length - 12));
    after.set(chunk, without.length - 12);
    after.set(without.subarray(without.length - 12), without.length - 12 + chunk.length);
    expect(chunkTypes(after)).toEqual(['IHDR', 'IDAT', 'saSH', 'IEND']);
    expect(rejected(after).kind).toBe('rejected');
  });
  it('絵が違う：古いチャンクが残ったまま、新しい絵に差し替わった（不変条件 2）', () => {
    const oldPic = sourceWithLayers(sampleLayers(canvas, 3, 11), canvas, 2).bytes;
    const newFlat = randomPixels(canvas, rng(99));
    // 新しい絵の PNG に、古いチャンクをそのまま入れる
    const stale = encodePng(
      (() => {
        const px = createPixels(32, 32);
        for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) px.data.set(newFlat.data.subarray(((y >> 1) * 16 + (x >> 1)) * 4, ((y >> 1) * 16 + (x >> 1)) * 4 + 4), (y * 32 + x) * 4);
        return px;
      })(),
      { saSH: payloadOf(oldPic) },
    );
    expect(readSaShChunk(stale).kind).toBe('ok'); // チャンクそのものは壊れていない
    expect(rejected(stale)).toEqual({ kind: 'rejected', reason: 'mismatch' });
    // 画素を 1 つだけ（アルファ 1 だけ）変えても弾く
    const flat = flatOf(sampleLayers(canvas, 3, 11), canvas);
    const near = clonePixels(flat);
    near.data[3] = near.data[3]! === 255 ? 254 : near.data[3]! + 1;
    const nearPng = paintSourceBytes(near, canvas, 32, null).bytes;
    const spliced = withPayload(encodePng(decodePng(nearPng)!, { saSH: new Uint8Array(8) }), payloadOf(oldPic));
    expect(rejected(spliced)).toEqual({ kind: 'rejected', reason: 'mismatch' });
  });
  it('表示の切り替え・不透明度・並びを変えて合成が変わると、弾く（絵と合わない）', () => {
    expect(rejected(mut((m) => (((m['layers'] as Record<string, unknown>[])[0]!)['visible'] = false)))).toEqual({ kind: 'rejected', reason: 'mismatch' });
    expect(rejected(mut((m) => (((m['layers'] as Record<string, unknown>[])[0]!)['opacity'] = 40)))).toEqual({ kind: 'rejected', reason: 'mismatch' });
    expect(rejected(mut((m) => (m['layers'] as unknown[]).reverse()))).toEqual({ kind: 'rejected', reason: 'mismatch' });
  });
  it('レシピだけが不正なものは、チャンクごと捨てずに、そのレイヤーのレシピだけ null にする', () => {
    const r = expectLayers(readLayers(mut((m) => (((m['layers'] as Record<string, unknown>[])[1]!)['recipe'] = { kind: 'stamp', ref: { svg: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' } })), canvas));
    expect(r.layers[1]!.recipe).toBeNull();
    expect(r.layers[3 - 1]!.pixels.data.length).toBe(1024);
    for (const junk of [5, 'x', [], true, { kind: 'zzz' }]) {
      const rr = expectLayers(readLayers(mut((m) => (((m['layers'] as Record<string, unknown>[])[1]!)['recipe'] = junk)), canvas));
      expect(rr.layers[1]!.recipe).toBeNull();
    }
  });
  it('未知の鍵は読まない（捨てる）', () => {
    const r = expectLayers(readLayers(mut((m) => {
      m['evil'] = 1;
      ((m['layers'] as Record<string, unknown>[])[0]!)['evil'] = { a: 1 };
      const rec = ((m['layers'] as Record<string, unknown>[])[1]!)['recipe'] as Record<string, unknown>;
      rec['evil'] = 'x';
    }), canvas));
    expect(JSON.stringify(r)).not.toContain('evil');
    expect(r.layers[1]!.recipe).not.toBeNull();
  });
  it('IDAT を圧縮し直された PNG（decodePng が読めない）は、チャンクが残っていても使わない', async () => {
    const b = base();
    // IDAT の中身を、zlib で圧縮したものに入れ替える（画像編集ソフトが書き直した形）
    const px = decodePng(b)!;
    const raw = new Uint8Array((px.width * 4 + 1) * px.height);
    for (let y = 0; y < px.height; y++) raw.set(px.data.subarray(y * px.width * 4, (y + 1) * px.width * 4), y * (px.width * 4 + 1) + 1);
    // @ts-expect-error node:zlib の型がない
    const { deflateSync } = (await import('node:zlib')) as { deflateSync: (b: Uint8Array) => Uint8Array };
    const z = new Uint8Array(deflateSync(raw));
    const at = chunkAt(b, 'IDAT');
    const oldLen = new DataView(b.buffer, b.byteOffset).getUint32(at);
    const chunk = new Uint8Array(12 + z.length);
    new DataView(chunk.buffer).setUint32(0, z.length);
    chunk.set([0x49, 0x44, 0x41, 0x54], 4);
    chunk.set(z, 8);
    new DataView(chunk.buffer).setUint32(8 + z.length, crc32(chunk.subarray(4, 8 + z.length)));
    const out = new Uint8Array(b.length - (12 + oldLen) + chunk.length);
    out.set(b.subarray(0, at));
    out.set(chunk, at);
    out.set(b.subarray(at + 12 + oldLen), at + chunk.length);
    expect(decodePng(out)).toBeNull();
    expect(readSaShChunk(out).kind).toBe('ok');
    expect(readLayers(out, canvas)).toEqual({ kind: 'rejected', reason: 'mismatch' });
  });
  it('元画像が、キャンバスの 1・2・4 倍のブロックそろいでない（普通の画像）ときは使わない', () => {
    const flat = flatOf(sampleLayers(canvas, 3, 11), canvas);
    const payload = payloadOf(base());
    const photo = encodePng(randomPixels(32, rng(5)), { saSH: payload });
    expect(readLayers(photo, canvas)).toEqual({ kind: 'rejected', reason: 'mismatch' });
    const odd = encodePng(randomPixels(24, rng(5)), { saSH: payload });
    expect(readLayers(odd, canvas)).toEqual({ kind: 'rejected', reason: 'mismatch' });
    expect(flat.width).toBe(16);
  });
});

describe('書く側の備え：合わないチャンクを書く経路を作らない', () => {
  const canvas: CanvasSize = 16;
  it('枚数が 0・9・active が範囲外・画素の大きさが合わないときは、チャンクを作らない（例外にしない）', () => {
    const ok = sampleLayers(canvas, 2);
    expect(buildChunkPayload(ok, canvas)).not.toBeNull();
    expect(buildChunkPayload({ active: 0, layers: [] }, canvas)).toBeNull();
    expect(buildChunkPayload(sampleLayers(canvas, 9), canvas)).toBeNull();
    expect(buildChunkPayload(sampleLayers(canvas, 8), canvas)).not.toBeNull();
    expect(buildChunkPayload({ ...ok, active: 2 }, canvas)).toBeNull();
    expect(buildChunkPayload({ ...ok, active: -1 }, canvas)).toBeNull();
    expect(buildChunkPayload({ active: 0, layers: [layer(createPixels(8, 8))] }, canvas)).toBeNull();
    // 不透明度が整数でない・範囲外は、読む側が弾くので書かない
    expect(buildChunkPayload({ active: 0, layers: [layer(createPixels(16, 16), { opacity: 50.5 })] }, canvas)).toBeNull();
    expect(buildChunkPayload({ active: 0, layers: [layer(createPixels(16, 16), { opacity: 101 })] }, canvas)).toBeNull();
  });
  it('JSON が 256KB を超える・1MB を超えるものは書かない', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><path d="${'M0 0 '.repeat(12000)}"/></svg>`;
    expect(svg.length).toBeLessThan(64 * 1024);
    const recipe = { kind: 'stamp' as const, ref: { svg }, x: 0, y: 0, size: 8, angle: 0, tint: null, smooth: 0 as const, gap: 0 as const };
    const mk = (n: number): ChunkLayers => ({ active: 0, layers: Array.from({ length: n }, () => layer(createPixels(16, 16), { recipe })) });
    expect(buildChunkPayload(mk(3), canvas)).not.toBeNull();
    // JSON が 256KB を超えるときは、大きいレシピから null にして、画素は残す（チャンクごと落とさない）
    const five = buildChunkPayload(mk(5), canvas)!;
    expect(five).not.toBeNull();
    const back = parseChunkPayload(five, canvas)!;
    expect(back.layers).toHaveLength(5);
    expect(back.layers.filter((x) => x.recipe === null).length).toBeGreaterThan(0);
    expect(back.layers.filter((x) => x.recipe !== null).length).toBeGreaterThan(0); // 収まるぶんは残す
    expect(new DataView(five.buffer, five.byteOffset).getUint32(1)).toBeLessThanOrEqual(256 * 1024);
    for (const x of back.layers) expect(samePixelBytes(x.pixels, createPixels(16, 16))).toBe(true);
    // 64px・8 枚の画素は 128KB で、1MB に収まる
    expect(buildChunkPayload(sampleLayers(64, 8), 64)).not.toBeNull();
  });
  it('名前は、制御文字を空白に・64 文字（コードポイント）に切って書く。レシピが不正なら、レシピだけ null にして書く', () => {
    expect(cleanLayerName('a\nb\tc')).toBe('a b c');
    expect(Array.from(cleanLayerName('あ'.repeat(100)))).toHaveLength(64);
    expect(cleanLayerName('\ud800')).toBe('�');
    const l: ChunkLayers = { active: 0, layers: [layer(createPixels(16, 16), { name: `x\ny${'あ'.repeat(80)}`, recipe: { kind: 'text', text: 'a'.repeat(40), font: '', px: 12, bold: false, color: '#000000', outline: { width: 0, color: '#ffffff' }, smooth: 0, gap: 0, x: 0, y: 0 } })] };
    const p = buildChunkPayload(l, canvas)!;
    const back = parseChunkPayload(p, canvas)!;
    expect(Array.from(back.layers[0]!.name)).toHaveLength(64);
    expect(back.layers[0]!.name.startsWith('x y')).toBe(true);
    expect(back.layers[0]!.recipe).toBeNull();
  });
  it('chunkForPicture：レイヤーの合成が絵と 1 バイトでも違えば書かない（古いレイヤーと新しい絵）', () => {
    const l = sampleLayers(canvas, 3, 4);
    const flat = flatOf(l, canvas);
    expect(chunkForPicture(l, canvas, flat)).not.toBeNull();
    const other = clonePixels(flat);
    other.data[0] = other.data[0]! ^ 1;
    other.data[3] = 255; // 1 画素だけ違う
    if (samePixelBytes(other, flat)) other.data[1] = other.data[1]! ^ 1;
    expect(chunkForPicture(l, canvas, other)).toBeNull();
    expect(chunkForPicture(null, canvas, flat)).toBeNull();
    expect(chunkForPicture(l, canvas, createPixels(32, 32))).toBeNull();
  });
  it('paintSourceBytes：合うときだけ saSH を書き、合わないときは 1 枚の絵（チャンクなし）で書く', () => {
    const l = sampleLayers(canvas, 3, 4);
    const flat = flatOf(l, canvas);
    const good = paintSourceBytes(flat, canvas, 32, l);
    expect(chunkTypes(good.bytes)).toContain('saSH');
    expect(good.carried?.layers?.layers).toHaveLength(3);
    expect([...good.carried!.raw]).toEqual([...payloadOf(good.bytes)]);
    expect(readLayers(good.bytes, canvas).kind).toBe('layers');
    const stale = clonePixels(flat);
    stale.data[3] = stale.data[3]! === 255 ? 254 : 255;
    const bad = paintSourceBytes(stale, canvas, 32, l);
    expect(chunkTypes(bad.bytes)).not.toContain('saSH');
    expect(bad.carried).toBeNull();
    expect(readLayers(bad.bytes, canvas)).toEqual({ kind: 'none' });
    expect(samePixelBytes(recoverFromSource(decodePng(bad.bytes)!, canvas)!, stale)).toBe(true);
    const none = paintSourceBytes(flat, canvas, 64, null);
    expect(chunkTypes(none.bytes)).not.toContain('saSH');
    expect(none.width).toBe(64);
  });
});

describe('レシピの検査', () => {
  const stamp = (over: Record<string, unknown> = {}) => ({ kind: 'stamp', ref: { svg: SVG }, x: 14, y: 14, size: 18, angle: 0, tint: '#0f6cbd', smooth: 0, gap: 1, ...over });
  const text = (over: Record<string, unknown> = {}) => ({ kind: 'text', text: '済', font: 'Yu Gothic UI', px: 14, bold: true, color: '#c42b1c', outline: { width: 1, color: '#ffffff' }, smooth: 0, gap: 0, x: 2, y: 1, ...over });
  const tinyPng = btoa(String.fromCharCode(...encodePng(createPixels(4, 4))));

  it('正しいレシピは、そのまま（知っている鍵だけ）通る', () => {
    expect(sanitizeRecipe(stamp(), 32)).toEqual(stamp());
    expect(sanitizeRecipe(stamp({ ref: { png: tinyPng }, tint: null }), 32)).toEqual(stamp({ ref: { png: tinyPng }, tint: null }));
    expect(sanitizeRecipe(text(), 32)).toEqual(text());
    expect(sanitizeRecipe(text({ font: '' }), 16)).not.toBeNull();
  });
  it('文字は 32 文字まで（コードポイント）・空は不可・制御文字は不可', () => {
    expect(sanitizeRecipe(text({ text: 'あ'.repeat(32) }), 32)).not.toBeNull();
    expect(sanitizeRecipe(text({ text: 'あ'.repeat(33) }), 32)).toBeNull();
    expect(sanitizeRecipe(text({ text: '😀'.repeat(32) }), 32)).not.toBeNull();
    expect(sanitizeRecipe(text({ text: '' }), 32)).toBeNull();
    expect(sanitizeRecipe(text({ text: 'a\nb' }), 32)).toBeNull();
    expect(sanitizeRecipe(text({ font: 'x'.repeat(65) }), 32)).toBeNull();
  });
  it('数値・列挙の範囲：大きさ・角度・なめらか・すき間・縁取り・文字の大きさ・色・座標', () => {
    const bad = [
      stamp({ size: 1 }), stamp({ size: 65 }), stamp({ angle: 181 }), stamp({ angle: -180 }), stamp({ smooth: 4 }), stamp({ gap: 2 }), stamp({ tint: 'red' }), stamp({ tint: '#12345' }),
      stamp({ x: '1' }), stamp({ x: 99999 }), stamp({ y: null }), stamp({ ref: null }), stamp({ ref: {} }), stamp({ ref: { svg: SVG, png: tinyPng } }), stamp({ ref: 'x' }),
      text({ px: 5 }), text({ px: 33 }), text({ px: 12.5 }), text({ outline: { width: 3, color: '#ffffff' } }), text({ outline: null }), text({ outline: { width: 1, color: 'white' } }),
      text({ bold: 1 }), text({ color: '#fff' }), text({ smooth: -1 }), text({ gap: true }), { kind: 'zzz' }, { kind: 'text' }, null, 5, 'stamp', [],
    ];
    for (const b of bad) expect(sanitizeRecipe(b, 32), JSON.stringify(b)).toBeNull();
    expect(sanitizeRecipe(stamp({ size: 64 }), 32)).not.toBeNull(); // キャンバスの 2 倍まで
    expect(sanitizeRecipe(text({ px: 6 }), 32)).not.toBeNull();
    expect(sanitizeRecipe(text({ px: 12 }), 16)).not.toBeNull();
    expect(sanitizeRecipe(text({ px: 17 }), 16)).toBeNull();
    expect(sanitizeRecipe(stamp({ tint: '#0f6cbd80' }), 32)).not.toBeNull();
  });
  it('PNG の参照：署名・IHDR・64px 以下・64KB 以下・base64', () => {
    expect(checkPngRef(tinyPng)).toBe(true);
    expect(checkPngRef(btoa(String.fromCharCode(...encodePng(createPixels(65, 1)))))).toBe(false);
    expect(checkPngRef(btoa(String.fromCharCode(...encodePng(createPixels(64, 64)))))).toBe(true);
    expect(checkPngRef(btoa('not a png at all, definitely not a png at all, no')) ).toBe(false);
    expect(checkPngRef('')).toBe(false);
    expect(checkPngRef('***')).toBe(false);
    expect(checkPngRef(tinyPng + '!')).toBe(false);
    expect(checkPngRef('A'.repeat(100_000))).toBe(false);
  });
  it('SVG：64KB を超えるもの・script・foreignObject・on*・外部の参照・style の url()・data:・許可リストにない要素・DOCTYPE・壊れた XML は断る', () => {
    const wrap = (inner: string, attrs = '') => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${inner}</svg>`;
    const bad = [
      wrap('<script>alert(1)</script>'),
      wrap('<foreignObject><div/></foreignObject>'),
      wrap('<path d="M0 0" onclick="x()"/>'),
      wrap('<path d="M0 0" onload="x()"/>', 'onload="x()"'),
      wrap('<use href="http://example.com/a.svg#x"/>'),
      wrap('<use xlink:href="https://example.com/a.svg#x"/>', 'xmlns:xlink="http://www.w3.org/1999/xlink"'),
      wrap('<use href="a.svg#x"/>'),
      wrap('<image href="data:image/png;base64,AAAA"/>'),
      wrap('<path d="M0 0" style="fill:url(http://example.com/x)"/>'),
      wrap('<path d="M0 0" fill="url(https://example.com/x#a)"/>'),
      wrap('<path d="M0 0" style="background:url(\'data:image/png;base64,AA\')"/>'),
      wrap('<style>path{fill:red}</style>'),
      wrap('<path d="M0 0" style="@import \'x.css\'"/>'),
      wrap('<path d="M0 0" style="width:expression(alert(1))"/>'),
      wrap('<a href="javascript:alert(1)"><path d="M0 0"/></a>'),
      wrap('<animate attributeName="href" to="javascript:alert(1)"/>'),
      wrap('<set attributeName="onclick" to="x()"/>'),
      wrap('<iframe src="x"/>'),
      wrap('<switch><path d="M0 0"/></switch>'),
      wrap('<path d="M0 0" fill="javascript:alert(1)"/>'),
      wrap('<path d="M0 0" fill="data:text/html,x"/>'),
      '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0" id="&x;"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"></svg>',
      '<html><body/></html>',
      '<svg><path d="M0 0"/></svg>', // 名前空間がない
      '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>' + ' '.repeat(64 * 1024),
      wrap('<path d="M0 0" style="fill:red"/>'),
      wrap('<path d="M0 0" style="fill:u\\72l(//evil.example/x)"/>'),
      wrap('<path d="M0 0" fill="u\\72l(//evil.example/x)"/>'),
      wrap('<path d="M0 0" style="background:image-set(\'x.png\' 1x)"/>'),
      wrap('<path d="M0 0" fill="url(//evil.example/x#a)"/>'),
      wrap('<path d="M0 0" class="x"/>'),
      wrap('<path d="M0 0"/>', 'xml:base="http://evil.example/"'),
      '',
    ];
    for (const s of bad) expect(checkSvg(s), s.slice(0, 80)).toBe(false);
    // 通るもの：局所の参照（url(#id)・href="#id"）・グラデーション・クリップ
    expect(checkSvg(wrap('<defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient><clipPath id="c"><rect width="4" height="4"/></clipPath></defs><path d="M0 0h4v4z" fill="url(#g)" clip-path="url(#c)"/><use href="#c"/>'))).toBe(true);
    expect(checkSvg(wrap('<path d="M0 0"/>', 'width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2"'))).toBe(true);
    expect(checkSvg(SVG)).toBe(true);
  });
  it('スタンプに実際に使うアイコン集の SVG（buildSvg が作る形）は、全 4 集から 1/20 を抜いて、すべて通る', () => {
    let checked = 0;
    const failed: string[] = [];
    for (let i = 0; i < allIcons.length; i += 20) {
      const icon = allIcons[i]!;
      for (const v of ['regular', 'filled'] as FluentVariant[]) {
        const svg = buildSvg(icon, v, '#0f6cbd');
        if (!svg) continue;
        checked++;
        if (!checkSvg(svg)) failed.push(`${icon.name}/${v}`);
      }
    }
    expect(checked).toBeGreaterThan(300);
    expect(failed).toEqual([]);
  });
});

describe('ファジング：ランダムに壊した入力で、例外が出ない・通ったものは不変条件 1 を満たす', () => {
  const canvas: CanvasSize = 16;
  const seeds = [sourceWithLayers(sampleLayers(canvas, 1, 1), canvas, 1).bytes, sourceWithLayers(sampleLayers(canvas, 4, 2), canvas, 2).bytes, sourceWithLayers(sampleLayers(canvas, 8, 3), canvas, 4).bytes];

  /** 通ったときは、レイヤーの合成が、元画像から戻した絵と 1 バイトも違わないことを、別の経路（decodePng・recoverFromSource）で確かめる。 */
  function check(bytes: Uint8Array): 'layers' | 'other' {
    const r = readLayers(bytes, canvas);
    if (r.kind !== 'layers') return 'other';
    const flat = recoverFromSource(decodePng(bytes)!, canvas)!;
    expect(samePixelBytes(compositeLayers(r.value.layers, canvas, canvas), flat)).toBe(true);
    expect(r.value.layers.length).toBeGreaterThanOrEqual(1);
    expect(r.value.layers.length).toBeLessThanOrEqual(8);
    for (const l of r.value.layers) {
      expect(Number.isInteger(l.opacity) && l.opacity >= 0 && l.opacity <= 100).toBe(true);
      expect(Array.from(l.name).length).toBeLessThanOrEqual(64);
    }
    return 'layers';
  }

  it('ファイル全体への壊し方 600 通り（ビット反転・切り詰め・挿入・削除・上書き・別の絵のチャンクの移植）', () => {
    const rnd = rng(12345);
    let layered = 0;
    for (let i = 0; i < 600; i++) {
      const src = seeds[i % seeds.length]!;
      let b: Uint8Array = new Uint8Array(src);
      const kind = Math.floor(rnd() * 7);
      const at = Math.floor(rnd() * b.length);
      if (kind === 0) b[at] = b[at]! ^ (1 << Math.floor(rnd() * 8));
      else if (kind === 1) b = b.slice(0, at);
      else if (kind === 2) b = new Uint8Array([...b.slice(0, at), Math.floor(rnd() * 256), ...b.slice(at)]);
      else if (kind === 3) b = new Uint8Array([...b.slice(0, at), ...b.slice(at + 1 + Math.floor(rnd() * 8))]);
      else if (kind === 4) for (let k = 0; k < 1 + Math.floor(rnd() * 16); k++) b[Math.floor(rnd() * b.length)] = Math.floor(rnd() * 256);
      else if (kind === 5) b = withPayload(b, payloadOf(seeds[(i + 1) % seeds.length]!));
      else b = new Uint8Array([...b, ...Array.from({ length: 1 + Math.floor(rnd() * 20) }, () => Math.floor(rnd() * 256))]); // IEND のあとのごみ（通る）
      expect(() => readLayers(b, canvas)).not.toThrow();
      expect(() => readSaShChunk(b)).not.toThrow();
      if (check(b) === 'layers') layered++;
    }
    // 壊さなかったものは通る（ファジングが、全部を弾く検査になっていないことの確かめ）
    for (const s of seeds) expect(check(s)).toBe('layers');
    expect(layered).toBeGreaterThan(30);
  });
  it('チャンクの中身（CRC を付け直して検査へ通す）への壊し方 600 通り', () => {
    const rnd = rng(777);
    for (let i = 0; i < 600; i++) {
      const src = seeds[i % seeds.length]!;
      const p = new Uint8Array(payloadOf(src));
      let q: Uint8Array = p;
      const kind = Math.floor(rnd() * 5);
      if (kind === 0) {
        q = new Uint8Array(p);
        for (let k = 0; k < 1 + Math.floor(rnd() * 6); k++) q[Math.floor(rnd() * Math.min(q.length, 400))] = Math.floor(rnd() * 256);
      } else if (kind === 1) q = p.slice(0, Math.floor(rnd() * p.length));
      else if (kind === 2) {
        // JSON の値を、型の違う値・極端な値・長い文字列に差し替える
        const junk: unknown[] = [null, true, -1, 0, 1, 99, 1e308, NaN, 'x', 'あ'.repeat(70), [], {}, [1], { a: 1 }, '\ud800', -0.5];
        q = rewriteJson(p, (m) => {
          const pick = (o: Record<string, unknown>) => {
            const keys = Object.keys(o);
            const k = keys[Math.floor(rnd() * keys.length)]!;
            o[k] = junk[Math.floor(rnd() * junk.length)];
          };
          pick(m);
          const layers = m['layers'];
          if (Array.isArray(layers) && layers.length > 0) {
            const l = layers[Math.floor(rnd() * layers.length)] as Record<string, unknown>;
            if (l && typeof l === 'object') {
              pick(l);
              if (l['recipe'] && typeof l['recipe'] === 'object') pick(l['recipe'] as Record<string, unknown>);
            }
          }
        });
      } else if (kind === 3) {
        q = new Uint8Array(p.length + 8);
        q.set(p);
        q[Math.floor(rnd() * 5)] = Math.floor(rnd() * 256);
      } else {
        q = new Uint8Array(Math.floor(rnd() * 64));
        for (let k = 0; k < q.length; k++) q[k] = Math.floor(rnd() * 256);
      }
      expect(() => parseChunkPayload(q, canvas)).not.toThrow();
      expect(() => parseChunkPayload(q, 32)).not.toThrow();
      check(withPayload(src, q));
    }
  });
  it('JSON の入れ子が極端に深い・巨大な数字・特殊な値でも、例外が出ない（スタックを使い切る形）', () => {
    const seed = seeds[0]!;
    for (const text of ['['.repeat(200_000), '{"a":'.repeat(50_000), '['.repeat(100_000) + ']'.repeat(100_000), '{"canvas":16,"active":0,"layers":' + '['.repeat(100_000)]) {
      const json = new TextEncoder().encode(text.slice(0, 250_000));
      const q = new Uint8Array(5 + json.length);
      q[0] = 1;
      new DataView(q.buffer).setUint32(1, json.length);
      q.set(json, 5);
      expect(() => parseChunkPayload(q, 16)).not.toThrow();
      expect(parseChunkPayload(q, 16)).toBeNull();
      expect(readLayers(withPayload(seed, q), 16).kind).toBe('rejected');
    }
  });
  it('サイズの境界：キャンバス 64・8 枚（チャンク 140KB）を壊しても、例外が出ない', () => {
    const big = sourceWithLayers(sampleLayers(64, 8, 5), 64, 1).bytes;
    expect(chunkTypes(big)).toContain('saSH');
    const rnd = rng(31337);
    for (let i = 0; i < 100; i++) {
      const b = new Uint8Array(big);
      for (let k = 0; k < 1 + (i % 5); k++) b[Math.floor(rnd() * b.length)] = Math.floor(rnd() * 256);
      expect(() => readLayers(b, 64)).not.toThrow();
    }
    expect(readLayers(big, 64).kind).toBe('layers');
  });
});

describe('拡張の規則（SPEC §31.2）：旧名・新しい版・知らない鍵・知らない種類のレシピ', () => {
  const canvas: CanvasSize = 16;
  const src = () => sourceWithLayers(sampleLayers(canvas, 3, 21), canvas, 2).bytes;

  it('旧名 saSh（4 文字目が小文字）のチャンクは、読まない（none）', () => {
    const old = renameChunk(src(), 'saSH', 'saSh');
    expect(chunkTypes(old)).toContain('saSh');
    expect(readSaShChunk(old)).toEqual({ kind: 'none' });
    expect(readLayers(old, canvas)).toEqual({ kind: 'none' });
  });
  it('版が 1 より大きいチャンクは、newer（壊れている・絵と合わない、とは別）。バイト列を持つ。版 0 は壊れている', () => {
    for (const v of [2, 3, 255]) {
      const png = withPayload(src(), withVersion(payloadOf(src()), v));
      const r = readLayers(png, canvas);
      expect(r.kind).toBe('newer');
      if (r.kind === 'newer') {
        expect(r.version).toBe(v);
        expect([...r.raw]).toEqual([...withVersion(payloadOf(src()), v)]);
      }
      const loaded = loadSourceLayers(png, canvas);
      expect(loaded.carried?.layers).toBeNull();
      expect(loaded.notice).toMatch(/新しい版の Sash で作られた/);
      expect(loaded.notice).not.toMatch(/絵と合わない/);
    }
    expect(readLayers(withPayload(src(), withVersion(payloadOf(src()), 0)), canvas)).toEqual({ kind: 'rejected', reason: 'broken' });
    // 壊れた・絵と合わないものの知らせは、別の文
    const stale = withPayload(encodePng(createPixels(32, 32), { saSH: new Uint8Array(8) }), payloadOf(src()));
    expect(loadSourceLayers(stale, canvas).notice).toMatch(/絵と合わない/);
    expect(loadSourceLayers(src(), canvas).notice).toBeNull();
    expect(loadSourceLayers(plainSource(flatOf(sampleLayers(canvas, 3, 21), canvas)), canvas)).toEqual({ carried: null, notice: null });
  });
  it('新しい版のチャンクは、絵が変わらない書き直しでバイト列がそのまま残り、絵を変えると落ちる', () => {
    const png = withPayload(src(), withVersion(payloadOf(src()), 2));
    const carried = carriedFromRead(readLayers(png, canvas))!;
    const px = recoverFromSource(decodePng(png)!, canvas)!;
    for (const out of [16, 32, 64]) {
      const same = paintSourceBytes(px, canvas, out, carried);
      expect([...payloadOf(same.bytes)]).toEqual([...carried.raw]);
      expect(readLayers(same.bytes, canvas).kind).toBe('newer');
    }
    const changed = clonePixels(px);
    changed.data[3] = changed.data[3] === 255 ? 254 : 255;
    const dropped = paintSourceBytes(changed, canvas, 32, carried);
    expect(dropped.carried).toBeNull();
    expect(chunkTypes(dropped.bytes)).not.toContain('saSH');
  });
  it('知らない鍵・知らない種類のレシピがあるチャンクは、絵が変わらない書き直しで、バイト列がそのまま残る（解析した値から書き直さない）', () => {
    const base = src();
    const edited = withPayload(base, rewriteJson(payloadOf(base), (m) => {
      m['future'] = { a: [1, 2, 3] };
      const ls = m['layers'] as Record<string, unknown>[];
      ls[0]!['extra'] = 'x';
      ls[1]!['recipe'] = { kind: 'hologram', depth: 9 };
    }));
    const r = readLayers(edited, canvas);
    expect(r.kind).toBe('layers');
    if (r.kind !== 'layers') return;
    expect(r.value.layers[1]!.recipe).toBeNull(); // 解析した値では、知らない種類は null
    const carried = carriedFromRead(r)!;
    const px = recoverFromSource(decodePng(edited)!, canvas)!;
    const re = paintSourceBytes(px, canvas, 64, carried);
    expect([...payloadOf(re.bytes)]).toEqual([...payloadOf(edited)]); // 知らない鍵も、知らない種類のレシピも、消えない
    expect(new TextDecoder().decode(payloadOf(re.bytes))).toContain('hologram');
    expect(readLayers(re.bytes, canvas).kind).toBe('layers');
    // 絵が 1 画素でも違えば、書き写さない
    const changed = clonePixels(px);
    changed.data[3] = changed.data[3] === 255 ? 254 : 255;
    expect(paintSourceBytes(changed, canvas, 32, carried).carried).toBeNull();
  });
  it('版 1 を書き写すときも、解析した値の合成が絵と違えば書かない（古いバイト列を、別の絵に付けない）', () => {
    const png = src();
    const carried = carriedFromRead(readLayers(png, canvas))!;
    const px = recoverFromSource(decodePng(png)!, canvas)!;
    // carried.flat と絵は同じだが、layers の合成が違う（壊れた carried）ものは、書かない
    const broken = { ...carried, layers: { ...carried.layers!, layers: carried.layers!.layers.map((l) => ({ ...l, visible: false })) } };
    expect(paintSourceBytes(px, canvas, 32, broken).carried).toBeNull();
  });
});

describe('ファジング（書き写しの経路・新しい版）：壊した入力でも、例外が出ず、新旧どちらで読んでも絵が合う', () => {
  const canvas: CanvasSize = 16;
  const v1 = sourceWithLayers(sampleLayers(canvas, 4, 41), canvas, 2).bytes;
  const v2 = withPayload(v1, withVersion(payloadOf(v1), 2));

  /** 壊した入力 b に、読む→持ち運ぶ→書き写す→読み直す、を通して、不変条件を確かめる。 */
  async function through(b: Uint8Array): Promise<'layers' | 'newer' | 'other'> {
    const old = await import('./fixtures/old-v041/png');
    const oldT = await import('./fixtures/old-v041/transform');
    const r = readLayers(b, canvas);
    const px = decodePng(b);
    const flat = px ? recoverFromSource(px, canvas) : null;
    if (r.kind === 'layers') {
      expect(flat && samePixelBytes(compositeLayers(r.value.layers, canvas, canvas), flat)).toBe(true);
    }
    const carried = carriedFromRead(r);
    if (!carried || !flat) return 'other';
    // 同じ絵の書き直し（出力の大きさを変えても）：バイト列がそのまま残る。旧版で読んでも、絵が同じ
    for (const out of [16, 32, 64]) {
      const same = paintSourceBytes(flat, canvas, out, carried);
      expect([...payloadOf(same.bytes)]).toEqual([...carried.raw]);
      const back = readLayers(same.bytes, canvas);
      expect(back.kind).toBe(r.kind);
      const oldPx = old.decodePng(same.bytes);
      expect(oldPx && samePixelBytes(oldT.recoverFromSource(oldPx, canvas)!, flat)).toBe(true);
    }
    // 1 画素違う絵には、書き写さない
    const diff = clonePixels(flat);
    diff.data[3] = diff.data[3] === 255 ? 254 : 255;
    const dropped = paintSourceBytes(diff, canvas, 32, carried);
    expect(dropped.carried).toBeNull();
    expect(chunkTypes(dropped.bytes)).not.toContain('saSH');
    return r.kind === 'layers' ? 'layers' : 'newer';
  }

  it('種 版 1・版 2 × 壊し方（ファイルのビット反転・CRC を付け直したチャンクの中身・IDAT の画素の変更）400 通り', async () => {
    const rnd = rng(2024);
    let passed = 0;
    for (let i = 0; i < 400; i++) {
      const seed = i % 2 === 0 ? v1 : v2;
      let b: Uint8Array = new Uint8Array(seed);
      const kind = i % 4;
      if (kind === 0) b[Math.floor(rnd() * b.length)] ^= 1 << Math.floor(rnd() * 8);
      else if (kind === 1) {
        const p = new Uint8Array(payloadOf(seed));
        for (let k = 0; k < 1 + Math.floor(rnd() * 4); k++) p[Math.floor(rnd() * Math.min(p.length, 300))] = Math.floor(rnd() * 256);
        b = withPayload(seed, p);
      } else if (kind === 2) {
        // IDAT の画素を変える（ブロックの中で一様に変えて、絵として読める形を保つ）。チャンクは古いまま
        const px = decodePng(seed)!;
        const changed = clonePixels(px);
        const at = Math.floor(rnd() * (changed.width * changed.height)) * 4;
        changed.data[at + 3] = changed.data[at + 3] === 255 ? 200 : 255;
        b = encodePng(changed, { saSH: payloadOf(seed) });
      } else b = withPayload(seed, rewriteJson(payloadOf(seed), (m) => { m['future'] = i; }));
      expect(() => readLayers(b, canvas)).not.toThrow();
      const res = await through(b);
      if (res !== 'other') passed++;
    }
    expect(passed).toBeGreaterThan(50); // 壊し方の一部は、通る形のまま（IEND のあとのごみ・未知の鍵など）。全部が弾かれる検査になっていないこと
  });
  it('キャンバスの大きさが違う絵には、書き写さない（レイヤーは落ちる）', () => {
    const carried = carriedFromRead(readLayers(v1, canvas))!;
    expect(paintSourceBytes(createPixels(32, 32), 32, 32, carried).carried).toBeNull();
  });
});
