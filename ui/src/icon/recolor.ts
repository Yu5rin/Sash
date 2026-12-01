// ライブラリの色の一括変更（SPEC §29）：1 つのアイコンを焼き直す処理と、選んだ複数のアイコンへの適用・元に戻すこと。
// 動的 import の塊（libraryRecolor.ts → recolorDialog.ts から読む）。起動時には読まない。
//
// 焼き直し方は 3 通りで、アイコンの元画像で選ぶ（png・source・options を食い違わせないため。旧版がアイコンエディタで開き直すと、
// source と options から png を作り直すので、png だけを変えることはしない）。出力の PNG は、どの経路でも、アイコンエディタと
// 同じ render.ts の process() が作る。プレビューと書き込む中身は、同じ関数（recolorPrepared）が作るので、見えたとおりになる。
//   ① 描いた絵（options.paint が通り、元画像がブロックそろいの PNG）：絵に変更をかけ、同じ仕上げの設定で出力を作り直す
//   ② それ以外（SVG・写真・ICO・元画像なし）：今の出力の PNG に変更をかけ、描いた絵（中立の設定）として保存し直す
//   レイヤー（SPEC §31）：この処理は、レイヤーを知らない。レイヤー付きの描いた絵（元画像に saSH チャンクがあり、検査に通るもの）は、
//   レイヤーを 1 枚にまとめた絵（元画像の絵）に変えをかけて保存し、**絵が変わるときは、チャンクを書かない**（レイヤーの情報は失われる）。
//   絵が 1 バイトも変わらないとき（単色の色だけが変わる、など）は、チャンクのバイト列をそのまま書き写して残す（paintSourceBytes が照合する）。
//   失われる枚数は prepare が数えて outcome.layers に入れ、プレビューが警告として出す（黙って落とさない）。
//   ③ 断る：もっと新しい版の形式（paint.v ≥ 2）・出力が 32 / 64 の正方形でないもの

import type { LibraryIconDetail, LibraryReplaceResult } from '../bridge';
import { adjustHsl, colorize, grayscaleMasked, monochromeMasked, replaceColorMasked, rgbToHsl } from './paint/adjust';
import { isNewerPaintMeta, readPaintMeta, type CanvasSize } from './paint/doc';
import { carriedFromRead, readLayers, type CarriedLayers } from './paint/layerChunk';
import { paintSourceBytes } from './paint/paintSource';
import { decodePng, encodePng } from './paint/png';
import { clonePixels, equalPixels, type Pixels } from './paint/pixels';
import { recoverFromSource } from './paint/transform';
import { keyOutColor, parseHex, toHex, type Rgb } from './process';
import { defaultIconOptions, process as renderProcess, type IconOptions, type RenderSource } from './render';

export { RECOLOR_LIMIT, overLimit } from './recolorLimit';

// ---- 変え方 ----

export type RecolorOp =
  | { kind: 'colorize'; color: string; lightness: number }
  | { kind: 'hsl'; hue: number; saturation: number; lightness: number }
  | { kind: 'mono'; color: string }
  | { kind: 'replace'; from: string; to: string; tolerance: number }
  | { kind: 'gray' };

/** 何も変えない設定か（そろえるボタンを押せなくする）。 */
export function isNoopOp(op: RecolorOp): boolean {
  if (op.kind === 'hsl') return op.hue === 0 && op.saturation === 0 && op.lightness === 0;
  if (op.kind === 'replace') return op.from.toLowerCase() === op.to.toLowerCase();
  return false;
}

/** 絵に変えを適用する（その場で書き換える。範囲は全体）。 */
export function applyOp(px: Pixels, op: RecolorOp): void {
  switch (op.kind) {
    case 'colorize': {
      const [hue, s] = rgbToHsl(...rgbTuple(parseHex(op.color)));
      colorize(px, null, { hue, saturation: s * 100, lightness: op.lightness });
      return;
    }
    case 'hsl':
      adjustHsl(px, null, { hue: op.hue, saturation: op.saturation, lightness: op.lightness });
      return;
    case 'mono':
      monochromeMasked(px, null, parseHex(op.color));
      return;
    case 'replace':
      replaceColorMasked(px, null, parseHex(op.from), parseHex(op.to), op.tolerance);
      return;
    case 'gray':
      grayscaleMasked(px, null);
      return;
  }
}

function rgbTuple(c: Rgb): [number, number, number] {
  return [c.r, c.g, c.b];
}

/** 1 つの色に、同じ変えを適用する（単色の色・色の置き換えの色・透過する色。絵と同じ変えをかけて、設定が絵と合うままにする）。 */
export function mapRgb(c: Rgb, op: RecolorOp): Rgb {
  const px: Pixels = { data: new Uint8ClampedArray([c.r, c.g, c.b, 255]), width: 1, height: 1 };
  applyOp(px, op);
  return { r: px.data[0]!, g: px.data[1]!, b: px.data[2]! };
}

export function mapHex(hex: string, op: RecolorOp): string {
  return toHex(mapRgb(parseHex(hex), op));
}

// ---- 環境（canvas に頼る部分。テストでは差し替える） ----

export interface RecolorEnv {
  /** 元画像（PNG）の画素。Sash が書いた PNG はそのまま読み、読めなければ canvas で読む。読めなければ null。 */
  readSource(bytes: Uint8Array): Promise<Pixels | null>;
  /** 出力の PNG（base64。canvas が作ったもの）の画素。 */
  readOutput(pngBase64: string): Promise<Pixels | null>;
  /** PNG の元画像を、出力を作れる形にする。 */
  toSource(png: Uint8Array): Promise<RenderSource>;
  /** 出力を作る（base64 の PNG）。アイコンエディタと同じ process()。 */
  render(src: RenderSource, opts: IconOptions): string;
  /** toSource で作ったものを捨てる。 */
  release?(src: RenderSource): void;
}

export function base64ToBytes(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** ブラウザ（WebView2）の環境。 */
export function browserEnv(): RecolorEnv {
  const fromBitmap = (bmp: ImageBitmap): Pixels => {
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height);
    bmp.close();
    return { data: new Uint8ClampedArray(d.data), width: d.width, height: d.height };
  };
  return {
    async readSource(bytes) {
      // Sash が書いた PNG は、画素をそのまま読む（canvas を通すと、半透明の画素が乗算済みアルファで丸められてずれる）
      const exact = decodePng(bytes);
      if (exact) return exact;
      try {
        return fromBitmap(await createImageBitmap(new Blob([bytes as BlobPart], { type: 'image/png' })));
      } catch {
        return null;
      }
    },
    async readOutput(b64) {
      try {
        return fromBitmap(await createImageBitmap(new Blob([base64ToBytes(b64) as BlobPart], { type: 'image/png' })));
      } catch {
        return null;
      }
    },
    async toSource(png) {
      const bmp = await createImageBitmap(new Blob([png as BlobPart], { type: 'image/png' }));
      return { image: bmp, isSvg: false, width: bmp.width, height: bmp.height };
    },
    render(src, opts) {
      const out = document.createElement('canvas');
      renderProcess(src, opts, out);
      return out.toDataURL('image/png').split(',')[1]!;
    },
    release(src) {
      if ('close' in src.image) src.image.close();
    },
  };
}

// ---- 1 つのアイコンを焼き直す ----

/** 焼き直しの前処理の結果（変え方によらない部分。プレビューで変え方を動かすたびに、読み直さないよう取っておく）。 */
export type Prepared =
  | { route: 'paint'; canvas: CanvasSize; pic: Pixels; sourceWidth: number; options: Record<string, unknown>; /** 変える前の出力の、不透明な画素の数（読めなければ null）。絵が消える変えを断る比べに使う。 */ beforeOpaque: number | null; /** 元画像のレイヤーの枚数（検査に通った版 1 のチャンクだけ。なければ 0）。絵が変わる書き直しで失われる。 */ layers: number; /** 新しい版のレイヤー情報があるか（枚数は分からない。使わないが、絵が変わる書き直しで失われる）。 */ layersNewer: boolean; /** 持ち運ぶチャンク（絵が変わらないときだけ、そのまま書き写す）。 */ carried: CarriedLayers | null }
  | { route: 'flatten'; canvas: 32 | 64; out: Pixels; /** 描いた絵なのに、色の置き換えが効いているので、出力から保存し直す。 */ why?: 'replace'; /** 同上。 */ layers: number; layersNewer: boolean }
  | { route: 'refuse'; reason: RefuseReason };

/** 断る理由：newer＝もっと新しい版の形式（描き直しの形を壊すので触らない）、size＝出力が 32 / 64 の正方形でない、unreadable＝出力の画像を読めない、vanish＝変えると絵がほぼ消えてしまう。 */
export type RefuseReason = 'newer' | 'size' | 'unreadable' | 'vanish';

/** 不透明な（アルファ 128 以上の）画素の数。 */
export function opaqueCount(px: Pixels): number {
  let n = 0;
  for (let i = 3; i < px.data.length; i += 4) if (px.data[i]! >= 128) n++;
  return n;
}

export type RecolorRoute = 'paint' | 'flatten';

export type RecolorSource = Pick<LibraryIconDetail, 'id' | 'name' | 'png' | 'source' | 'sourceName' | 'options'> & { hasPrevious?: boolean };

/**
 * 元画像のレイヤー（options.paint が通り、saSH チャンクが検査に通るものだけ。壊れたチャンク・絵と合わないチャンクは数えない：
 * 読み込み側も、それは 1 枚の絵として開くので、失われるものがない）。新しい版のチャンクは、枚数が分からないので newer で知らせる。
 */
function layerInfo(d: RecolorSource, options: Record<string, unknown>): { layers: number; layersNewer: boolean; carried: CarriedLayers | null } {
  const none = { layers: 0, layersNewer: false, carried: null };
  try {
    if (!d.source) return none;
    const bytes = base64ToBytes(d.source);
    const px = decodePng(bytes);
    const meta = px ? readPaintMeta(options, px.width, px.height) : null;
    const r = meta ? readLayers(bytes, meta.canvas) : null;
    if (!r) return none;
    return { layers: r.kind === 'layers' ? r.value.layers.length : 0, layersNewer: r.kind === 'newer', carried: carriedFromRead(r) };
  } catch {
    return none;
  }
}

export async function prepare(d: RecolorSource, env: RecolorEnv): Promise<Prepared> {
  const options = (d.options ?? {}) as Record<string, unknown>;
  // もっと新しい版の形式は、描き直せる形を知らないので触らない（普通の画像として描いた絵に変えると、新しい版の絵が壊れる）
  if (isNewerPaintMeta(options)) return { route: 'refuse', reason: 'newer' };
  // 描いた絵か：options.paint の形（共有フォルダの値は信用しない）と、元画像の画素のブロックで確かめる
  const mark = options['paint'] as { v?: unknown } | undefined;
  // 色の置き換え（options.replace）が効いている描いた絵は、経路②に回す：絵と置き換えの設定に同じ変えをかけると、色の幅をつぶす変え
  // （グレースケール・色調・彩度 −100）で、もともと対象外だった別の色が、変えた「元の色」の許容差に入り、「今の見た目に変えをかけたもの」と違う色になる
  const replacing = options['replace'] === true;
  if (!replacing && d.source && mark && typeof mark === 'object' && mark.v === 1) {
    const px = await env.readSource(base64ToBytes(d.source));
    const meta = px ? readPaintMeta(options, px.width, px.height) : null;
    const pic = px && meta ? recoverFromSource(px, meta.canvas) : null;
    if (px && meta && pic) {
      // 絵の部分の不透明な画素の数（バッジを除く。細い絵にバッジがあると、絵が消えても出力全体では数が減らないため）
      const base = { ...defaultIconOptions(sizeOf(options)), ...options } as unknown as IconOptions;
      let before: Pixels | null;
      if (base.badge === 'none') before = await env.readOutput(d.png);
      else {
        const src = await env.toSource(base64ToBytes(d.source));
        try {
          before = await env.readOutput(env.render(src, { ...base, badge: 'none' }));
        } finally {
          env.release?.(src);
        }
      }
      return { route: 'paint', canvas: meta.canvas, pic, sourceWidth: px.width, options, beforeOpaque: before ? opaqueCount(before) : null, ...layerInfo(d, options) };
    }
  }
  // それ以外は、今の出力の PNG を元にする
  const out = await env.readOutput(d.png);
  if (!out) return { route: 'refuse', reason: 'unreadable' };
  if (out.width !== out.height || (out.width !== 32 && out.width !== 64)) return { route: 'refuse', reason: 'size' };
  return { route: 'flatten', canvas: out.width, out, ...(mark && typeof mark === 'object' && mark.v === 1 ? (({ layers, layersNewer }) => ({ layers, layersNewer }))(layerInfo(d, options)) : { layers: 0, layersNewer: false }), ...(replacing ? { why: 'replace' as const } : {}) };
}

export type RecolorOutcome =
  | { ok: false; reason: RefuseReason }
  | {
    ok: true;
    route: RecolorRoute;
    /** 絵も設定も変わらないか（変わらないものは書かない。SVG を、何も変わらないのに描いた絵にしてしまわないため）。 */
    unchanged: boolean;
    /** 書き込む中身（png・source は base64）。 */
    png: string;
    source: string;
    sourceName: string;
    sourceContentType: 'image/png';
    options: Record<string, unknown>;
    /** 単色の設定があり、絵の色の変更が出力に出ない（単色の色を変えた）。 */
    mono: boolean;
    /** 描いた絵なのに出力から保存し直した理由（色の置き換えが効いている）。 */
    why?: 'replace';
    /** 書くと失われる、元画像のレイヤーの枚数（ないとき・0 のとき以外が、警告の対象）。チャンクは書かない。 */
    layers?: number;
    /** 同上（新しい版のレイヤー情報。枚数は分からない）。 */
    layersNewer?: boolean;
  };

/** 前処理の結果に変えをかけて、書き込む中身を作る。プレビューも、書き込みも、この関数。 */
export async function recolorPrepared(d: RecolorSource, p: Prepared, op: RecolorOp, env: RecolorEnv): Promise<RecolorOutcome> {
  if (p.route === 'refuse') return { ok: false, reason: p.reason };
  const sourceName = d.sourceName ?? `${d.id}.png`;
  if (p.route === 'paint') {
    const base = { ...defaultIconOptions(sizeOf(p.options)), ...p.options } as unknown as IconOptions;
    // 「透過する色」が効いている絵は、変えをかける前に、その色を透明にして絵のアルファへ焼き込む（アイコンエディタの出力と同じ順）。
    // そうしないと、変えたあとの絵の別の色が、変えたあとの透過する色に近づき、出力で透明になって絵が消える
    const prior = clonePixels(p.pic);
    if (base.transparent) keyOutColor(prior, base.key, base.tolerance);
    const pic = clonePixels(prior);
    applyOp(pic, op);
    // 仕上げの設定のうち、色を持つものにも、同じ変えをかける（そうしないと、単色が、変えた絵と合わなくなる。色の置き換えが効いている絵は、ここへ来ない）。
    // バッジの色は変えない（バッジは仕上げで描く）。効いていない設定（mono が false のときの monoColor など）は触らない
    const next: IconOptions = { ...base, paint: { v: 1, canvas: p.canvas } };
    if (base.mono) next.monoColor = mapHex(base.monoColor, op);
    if (base.transparent) next.transparent = false; // 焼き込んだので、出力でもう一度抜かない（key は効かなくなる）
    // 絵が元画像の絵と 1 バイトも変わらないときだけ、レイヤーのチャンクを、バイト列のまま書き写す（paintSourceBytes が照合する）
    const made = paintSourceBytes(pic, p.canvas, next.size, p.carried);
    // 元画像の大きさが変わると、切り抜きの範囲（元画像の画素の座標）が合わなくなるので外す（アイコンエディタの rebuildPaintSource と同じ）
    if (made.width !== p.sourceWidth) next.crop = null;
    const png = made.bytes;
    const lost = p.carried !== null && made.carried === null;
    const src = await env.toSource(png);
    try {
      const out = env.render(src, next);
      // 最後の砦：変えると出力の絵が半分未満になる（空になる）ものは、書かない
      if (p.beforeOpaque !== null && p.beforeOpaque > 0) {
        const after = await env.readOutput(next.badge === 'none' ? out : env.render(src, { ...next, badge: 'none' }));
        if (after && opaqueCount(after) * 2 < p.beforeOpaque) return { ok: false, reason: 'vanish' };
      }
      const unchanged = equalPixels(pic, prior) && JSON.stringify(settingsOf(next)) === JSON.stringify(settingsOf(base));
      return { ok: true, route: 'paint', unchanged, png: out, source: bytesToBase64(png), sourceName, sourceContentType: 'image/png', options: { ...next }, mono: base.mono, layers: lost ? p.layers : 0, layersNewer: lost && p.layersNewer };
    } finally {
      env.release?.(src);
    }
  }
  // 今の出力に変えをかけて、描いた絵として保存し直す（元の SVG・写真と、余白・バッジなどの設定は、前の版に残る）
  const out = clonePixels(p.out);
  applyOp(out, op);
  const next: IconOptions = {
    ...defaultIconOptions(p.canvas),
    // 中立の設定（アイコンエディタの installPainted と同じ。1:1 で写す）
    padding: 0, trim: false, crop: null, transparent: false, mono: false, replace: false, brightness: 0, shape: 'none', badge: 'none', sharpen: 0,
    paint: { v: 1, canvas: p.canvas },
  };
  const png = encodePng(out);
  const src = await env.toSource(png);
  try {
    const rendered = env.render(src, next);
    return { ok: true, route: 'flatten', unchanged: equalPixels(out, p.out), png: rendered, source: bytesToBase64(png), sourceName: `${d.id}.png`, sourceContentType: 'image/png', options: { ...next }, mono: false, layers: p.layers, layersNewer: p.layersNewer, ...(p.why ? { why: p.why } : {}) };
  } finally {
    env.release?.(src);
  }
}

export async function recolorIcon(d: RecolorSource, op: RecolorOp, env: RecolorEnv): Promise<RecolorOutcome> {
  return recolorPrepared(d, await prepare(d, env), op, env);
}

function sizeOf(options: Record<string, unknown>): 32 | 64 {
  return options['size'] === 64 ? 64 : 32;
}

/** 変わったかの比較に使う、色を持つ設定。 */
function settingsOf(o: IconOptions): unknown[] {
  return [o.mono ? o.monoColor : null, o.replace ? [o.replaceFrom, o.replaceTo] : null];
}

// ---- 選んだ複数のアイコンへの適用・元に戻す ----

/** ホストへの呼び出し（テストでは差し替える）。書き込みは、これだけを通す。 */
export interface RecolorHost {
  get(id: string): Promise<LibraryIconDetail | null>;
  replace(req: { id: string; revision: string; png: string; source?: string; sourceName?: string; sourceContentType?: string; options?: unknown }): Promise<LibraryReplaceResult>;
  save(req: { name: string; tags: string[]; png: string; source?: string; sourceName?: string; sourceContentType?: string; options?: unknown }): Promise<{ id: string; revision: string }>;
  /** 1 件ごとに画面へ制御を返す（requestAnimationFrame）。 */
  nextFrame(): Promise<void>;
}

/** 飛ばした理由。conflict＝先に変えられた（プレビューのあと、または書く直前）、blocked＝書き込めない（権限・つながらない・パスが長い）、pending＝前の保存が途中で止まっている、busy＝ほかで保存中、gone＝消えた・壊れた、newer・size・unreadable＝断った（RefuseReason）、unchanged＝変わらない、error＝想定外の失敗。 */
export type SkipReason = 'conflict' | 'blocked' | 'pending' | 'busy' | 'gone' | RefuseReason | 'unchanged' | 'error' | 'notRun';

export interface Skipped {
  id: string;
  name: string;
  reason: SkipReason;
  /** error のときの、ホストのメッセージ。 */
  message?: string;
}

export interface Written {
  id: string;
  name: string;
  route: RecolorRoute;
  /** 書く前の中身（元に戻すために手元に持つ）。上書きのときだけ。 */
  before: LibraryIconDetail | null;
  /** 書いたあとの revision（元に戻すとき、ほかの人が変えていないかの確かめに使う）。 */
  revision: string;
  /** 新しいアイコンとして保存したときの id。 */
  newId?: string;
  /** 書けたが、前の版の準備が途中で止まっている。 */
  promotionPending: boolean;
  mono: boolean;
}

export interface ApplyItem {
  id: string;
  name: string;
  /** プレビューのときの revision。今の revision と違えば、プレビューのあとに変えられたので、書かずに飛ばす。 */
  revision: string | null;
}

/** プレビューの 1 行（書き込みの対象を決めるのに要る分だけ）。 */
export interface PreviewRow {
  id: string;
  name: string;
  state: 'loading' | 'ready' | 'busy' | 'pending' | 'gone' | 'error';
  /** プレビューのときの revision（読めなかった行は null）。 */
  revision: string | null;
  /** いま前の版を持っているか（上書きすると、その前の版が置き換わる）。 */
  hasPrevious?: boolean;
  outcome?: RecolorOutcome;
  message?: string;
}

/**
 * 書き込みの対象を、**プレビューで「変える」と見せたものだけ**にする。ほかは、ホストを呼ばずに、プレビューで見せた理由のまま飛ばす
 * （読めなかった・保存中・回復待ちだった行は revision を持たないので、そのまま書くと、見せていないものを、衝突の確かめなしに書いてしまう）。
 * 結果の画面は、プレビューのまとめと、1 件ずつ一致する。
 */
export function planApply(rows: readonly PreviewRow[]): { items: ApplyItem[]; skipped: Skipped[]; /** 書くもののうち、いまある前の版を置き換えるものの数（前の版は 1 つだけ残る）。 */ replacesPrevious: number } {
  const items: ApplyItem[] = [];
  let replacesPrevious = 0;
  const skipped: Skipped[] = [];
  for (const r of rows) {
    const o = r.outcome;
    if (r.state === 'ready' && r.revision !== null && o?.ok && !o.unchanged) {
      items.push({ id: r.id, name: r.name, revision: r.revision });
      if (r.hasPrevious) replacesPrevious++;
      continue;
    }
    const base = { id: r.id, name: r.name };
    if (r.state === 'busy' || r.state === 'pending' || r.state === 'gone') skipped.push({ ...base, reason: r.state });
    else if (r.state === 'error' || r.state === 'loading') skipped.push({ ...base, reason: 'error', ...(r.message ? { message: r.message } : {}) });
    else if (o && !o.ok) skipped.push({ ...base, reason: o.reason });
    else if (o?.ok && o.unchanged) skipped.push({ ...base, reason: 'unchanged' });
    else skipped.push({ ...base, reason: 'error' });
  }
  return { items, skipped, replacesPrevious };
}

export type SaveStyle = 'overwrite' | 'new';

export interface ApplyResult {
  written: Written[];
  skipped: Skipped[];
  aborted: boolean;
}

/** ホストの失敗の reason を、飛ばした理由にする。 */
export function skipReasonOf(reason: string | null | undefined, pending?: boolean): SkipReason {
  if (reason === 'conflict') return 'conflict';
  if (reason === 'notFound' || reason === 'broken') return 'gone';
  if (reason === 'pending' || pending) return 'pending';
  return 'blocked';
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** 新しいアイコンとして保存するときの名前。 */
export function recoloredName(name: string, suffix: string): string {
  return `${name}${suffix}`;
}

/**
 * 1 件ずつ get → 処理 → replace（または save）の順に行う。ほかの人が先に変えていたら、上書きせずに飛ばす。
 * 途中で失敗しても、すでに書いた分は written に残る（前の版がホストに残り、手元にも書く前の中身を持つので、元に戻せる）。
 * signal.aborted が立てば、いま処理している 1 件を終えてから止まる（残りは notRun）。
 */
export async function applyRecolor(
  items: readonly ApplyItem[],
  op: RecolorOp,
  style: SaveStyle,
  env: RecolorEnv,
  host: RecolorHost,
  opts: { signal?: { aborted: boolean }; onProgress?: (done: number, total: number) => void; newNameSuffix?: string } = {},
): Promise<ApplyResult> {
  const result: ApplyResult = { written: [], skipped: [], aborted: false };
  const skip = (it: ApplyItem, reason: SkipReason, msg?: string) => result.skipped.push({ id: it.id, name: it.name, reason, ...(msg ? { message: msg } : {}) });
  for (let n = 0; n < items.length; n++) {
    const it = items[n]!;
    if (opts.signal?.aborted) {
      result.aborted = true;
      for (const rest of items.slice(n)) skip(rest, 'notRun');
      break;
    }
    opts.onProgress?.(n, items.length);
    await host.nextFrame();
    try {
      const d = await host.get(it.id);
      if (!d) {
        skip(it, 'gone');
        continue;
      }
      if (d.busy) {
        skip(it, 'busy');
        continue;
      }
      if (d.pending) {
        skip(it, 'pending');
        continue;
      }
      // プレビューを見たあとに、ほかの人が変えていたら、見せたものと違う中身を上書きしないよう、飛ばす
      if (it.revision !== null && d.revision !== it.revision) {
        skip(it, 'conflict');
        continue;
      }
      const o = await recolorIcon(d, op, env);
      if (!o.ok) {
        skip(it, o.reason);
        continue;
      }
      if (o.unchanged) {
        skip(it, 'unchanged');
        continue;
      }
      const body = { png: o.png, source: o.source, sourceName: o.sourceName, sourceContentType: o.sourceContentType, options: o.options };
      if (style === 'overwrite') {
        // 名前とタグは送らない（変えない）
        const res = await host.replace({ id: d.id, revision: d.revision, ...body });
        if (!res.ok) {
          skip(it, skipReasonOf(res.reason, res.pending));
          continue;
        }
        // 書けたのに revision が返らなかったときは、書いたものとして数える。revision は空にして、元に戻すときは「変えられた」扱いで、上書きしない（安全な側）
        result.written.push({ id: d.id, name: d.name, route: o.route, before: d, revision: res.revision ?? '', promotionPending: res.pending === true, mono: o.mono });
      } else {
        const saved = await host.save({ name: recoloredName(d.name, opts.newNameSuffix ?? ''), tags: d.tags, ...body });
        result.written.push({ id: d.id, name: d.name, route: o.route, before: null, revision: saved.revision, newId: saved.id, promotionPending: false, mono: o.mono });
      }
    } catch (e) {
      // 1 件の失敗（共有フォルダの権限・切断など）で全体を止めない。理由を添えて飛ばし、次へ進む
      skip(it, 'error', message(e));
    }
  }
  opts.onProgress?.(items.length, items.length);
  return result;
}

export interface UndoResult {
  restored: string[];
  skipped: Skipped[];
}

/**
 * 上書きしたものを、書く前の中身（手元に持つ）で書き直して、元に戻す。ホストの［前の版に戻す］ではなく replace を使う
 * （どの版に戻すかを、手元の中身で決めるため）。書いたあとに、ほかの人が変えていたら、上書きせずに飛ばす。
 * 戻したあとも、ホストの前の版には、色を変えた版が残る（［前の版に戻す］で、もう一度行き来できる）。
 */
export async function undoRecolor(written: readonly Written[], host: RecolorHost, opts: { signal?: { aborted: boolean }; onProgress?: (done: number, total: number) => void } = {}): Promise<UndoResult> {
  const result: UndoResult = { restored: [], skipped: [] };
  for (const [n, w] of written.entries()) {
    opts.onProgress?.(n, written.length);
    const skip = (reason: SkipReason, msg?: string) => result.skipped.push({ id: w.id, name: w.name, reason, ...(msg ? { message: msg } : {}) });
    if (!w.before) continue;
    if (opts.signal?.aborted) {
      skip('notRun');
      continue;
    }
    await host.nextFrame();
    try {
      const d = await host.get(w.id);
      if (!d) {
        skip('gone');
        continue;
      }
      if (d.busy) {
        skip('busy');
        continue;
      }
      if (d.pending) {
        skip('pending');
        continue;
      }
      if (d.revision !== w.revision) {
        skip('conflict');
        continue;
      }
      const b = w.before;
      // 元の source がなかったものは、source を送らない（ホストは、渡さなければ source をなくす）
      const res = await host.replace({
        id: w.id,
        revision: d.revision,
        png: b.png,
        ...(b.source ? { source: b.source, sourceName: b.sourceName ?? undefined, sourceContentType: b.sourceContentType ?? undefined } : {}),
        ...(b.options ? { options: b.options } : {}),
      });
      if (!res.ok) skip(skipReasonOf(res.reason, res.pending));
      else result.restored.push(w.id);
    } catch (e) {
      skip('error', message(e));
    }
  }
  opts.onProgress?.(written.length, written.length);
  return result;
}

/** 適用の結果を、理由ごとの件数と名前にまとめる（画面に出す・テストする）。 */
export interface Summary {
  /** 変えた件数。 */
  changed: number;
  /** 飛ばしたものを、理由ごとに（件数が 0 の理由は入れない）。 */
  skipped: Partial<Record<SkipReason, Skipped[]>>;
  /** 飛ばした合計。 */
  skippedTotal: number;
}

export function summarize(r: Pick<ApplyResult, 'written' | 'skipped'>): Summary {
  const skipped: Partial<Record<SkipReason, Skipped[]>> = {};
  for (const s of r.skipped) (skipped[s.reason] ??= []).push(s);
  return { changed: r.written.length, skipped, skippedTotal: r.skipped.length };
}
