// リボンに使う画像の大きさ・重さ・色合いを調べる（配布前チェック。仕様書 §23.5）。
// 大きさとバイト数は PNG のヘッダーと base64 の長さだけで分かるので同期で求める。色合いは画素を読む必要があるので、
// 画像を描いて調べる（ブラウザだけ。結果は覚えておき、チェックの画面は覚えた結果を使う）。画素の集計そのものは純粋な関数にしてある。

import type { ImageEntry } from './store';

/** 画素の集計。 */
export interface PixelStats {
  width: number;
  height: number;
  /** 不透明な（alpha が 128 以上の）画素の数。 */
  opaque: number;
  total: number;
  /** 不透明な画素の明るさ（0〜255）の平均。 */
  meanLuma: number;
  /** 不透明な画素の相対輝度の平均（暗い背景に沈むかの判定に使う）。 */
  meanLuminance: number;
  /** 不透明な画素のうち、暗い（明るさ 80 未満）ものの割合。 */
  darkShare: number;
  /** 不透明な画素のうち、明るい（明るさ 190 超）ものの割合。 */
  lightShare: number;
  /** 透明（alpha が 255 未満）の画素が 1 つでもあるか。 */
  hasTransparency: boolean;
  /** 四隅の画素がすべて不透明で、ほぼ同じ色の背景が付いているとき、その明るさの区分。背景が透明か、色が揃っていなければ null。 */
  solidBackground: 'light' | 'dark' | null;
}

export interface ImageInfo {
  /** 色を調べ終えたか（調べたが読めなかった画像も true。stats がなくても、これが true なら「調べています」にしない）。 */
  examined?: boolean;
  bytes: number;
  width?: number;
  height?: number;
  stats?: PixelStats;
}

/** 明るさ（Rec.709 の係数。ガンマは補正しない目安）。 */
export function lumaOf(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * 「暗いテーマで沈む」の基準：暗い背景（プレビューの #2b2b2b）とのコントラストが 2:1 未満。
 * 明るさの閾値では #424242（1.4:1）が通り、純赤（3.5:1）が沈むと出たため、コントラストで決める。
 * 配布前チェック（distributionCheck.ts）・リボンでの見え方・色の選び方が同じ判定を使う。
 */
export const SINK_DARK_CONTRAST = 2;
const DARK_BACKGROUND_LUMINANCE = 0.0242;

/** sRGB の相対輝度（WCAG）。 */
export function relativeLuminance(r: number, g: number, b: number): number {
  const c = (v: number) => (v <= 10.31 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
}

export function sinksOnDark(luminance: number): boolean {
  return (luminance + 0.05) / (DARK_BACKGROUND_LUMINANCE + 0.05) < SINK_DARK_CONTRAST;
}
/** 単色の画像が「明るいテーマで沈む」と見なす明るさ（平均がこれ超）。 */
export const SINK_LIGHT_LUMA = 215;

/** #rrggbb の色が、Office の黒・濃い灰色のテーマ（dark）か、白・明るいテーマ（light）で背景に沈むか。どちらでもなければ null。 */
export function sinkOfColor(hex: string): 'dark' | 'light' | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return null;
  const [r, g, b] = [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)];
  return sinksOnDark(relativeLuminance(r, g, b)) ? 'dark' : lumaOf(r, g, b) > SINK_LIGHT_LUMA ? 'light' : null;
}

/** RGBA の画素列（1 画素 4 つ）から集計する。 */
export function analyzePixels(data: ArrayLike<number>, width: number, height: number): PixelStats {
  const total = width * height;
  let opaque = 0;
  let lumaSum = 0;
  let luminanceSum = 0;
  let dark = 0;
  let light = 0;
  let transparent = false;
  for (let i = 0; i < total; i++) {
    const a = data[i * 4 + 3]!;
    if (a < 255) transparent = true;
    if (a < 128) continue;
    const l = lumaOf(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!);
    opaque++;
    lumaSum += l;
    const luminance = relativeLuminance(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!);
    luminanceSum += luminance;
    if (sinksOnDark(luminance)) dark++;
    else if (l > 190) light++;
  }
  const corner = (x: number, y: number) => {
    const o = (y * width + x) * 4;
    return { r: data[o]!, g: data[o + 1]!, b: data[o + 2]!, a: data[o + 3]! };
  };
  let solidBackground: PixelStats['solidBackground'] = null;
  if (width >= 4 && height >= 4) {
    const cs = [corner(0, 0), corner(width - 1, 0), corner(0, height - 1), corner(width - 1, height - 1)];
    const same = cs.every((c) => c.a >= 250 && Math.abs(c.r - cs[0]!.r) < 24 && Math.abs(c.g - cs[0]!.g) < 24 && Math.abs(c.b - cs[0]!.b) < 24);
    if (same) {
      const l = lumaOf(cs[0]!.r, cs[0]!.g, cs[0]!.b);
      solidBackground = l > 235 ? 'light' : l < 40 ? 'dark' : null;
    }
  }
  return {
    width,
    height,
    opaque,
    total,
    meanLuma: opaque ? lumaSum / opaque : 0,
    meanLuminance: opaque ? luminanceSum / opaque : 0,
    darkShare: opaque ? dark / opaque : 0,
    lightShare: opaque ? light / opaque : 0,
    hasTransparency: transparent,
    solidBackground,
  };
}

/** data URL の画像のバイト数（base64 の長さから）。 */
export function dataUrlBytes(dataUrl: string): number {
  const i = dataUrl.indexOf(',');
  const b64 = i < 0 ? '' : dataUrl.slice(i + 1);
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

/** PNG のヘッダー（IHDR）から幅と高さを読む。PNG でなければ null。 */
export function pngSize(dataUrl: string): { width: number; height: number } | null {
  const i = dataUrl.indexOf(',');
  if (i < 0 || !/^data:image\/png/i.test(dataUrl)) return null;
  let bin: string;
  try {
    bin = atob(dataUrl.slice(i + 1, i + 1 + 44));
  } catch {
    return null;
  }
  if (bin.length < 24 || bin.charCodeAt(0) !== 0x89 || bin.slice(1, 4) !== 'PNG') return null;
  const u32 = (o: number) => ((bin.charCodeAt(o) << 24) | (bin.charCodeAt(o + 1) << 16) | (bin.charCodeAt(o + 2) << 8) | bin.charCodeAt(o + 3)) >>> 0;
  return { width: u32(16), height: u32(20) };
}

// ---- 画素の読み取り（ブラウザ） ----

/**
 * 調べた結果の覚え。null は「調べたが読めなかった」（未調査は、キーがない）。
 * 固定の上限は置かない（開いている画像の数より小さいと、調べた分が追い出されて「調べています」に戻るため）。
 * 閉じたファイルの画像の分は、チェックを開くたびに pruneCache で捨てる。
 */
const cache = new Map<string, PixelStats | null>();

export function rememberStats(key: string, value: PixelStats | null): void {
  cache.set(key, value);
}

/** いま開いている画像以外の覚えを捨てる（ファイルを閉じたあとの分）。 */
export function pruneCache(keep: ReadonlySet<string>): void {
  for (const key of [...cache.keys()]) if (!keep.has(key)) cache.delete(key);
}

/** 覚えの数（テスト用）。 */
export const cacheSize = () => cache.size;

/** 画像を描いて集計する（大きい画像は縮める。色合いの判定には十分）。描けない環境（テスト）・壊れた画像は null。 */
export function loadPixelStats(dataUrl: string): Promise<PixelStats | null> {
  if (cache.has(dataUrl)) return Promise.resolve(cache.get(dataUrl)!);
  return new Promise((resolve) => {
    const done = (v: PixelStats | null) => {
      rememberStats(dataUrl, v);
      resolve(v);
    };
    try {
      const img = new Image();
      img.onload = () => {
        try {
          const scale = Math.min(1, 128 / Math.max(img.naturalWidth, img.naturalHeight, 1));
          const w = Math.max(1, Math.round(img.naturalWidth * scale));
          const h = Math.max(1, Math.round(img.naturalHeight * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) return done(null);
          ctx.drawImage(img, 0, 0, w, h);
          done({ ...analyzePixels(ctx.getImageData(0, 0, w, h).data, w, h), width: img.naturalWidth, height: img.naturalHeight });
        } catch {
          done(null);
        }
      };
      img.onerror = () => done(null);
      img.src = dataUrl;
    } catch {
      done(null);
    }
  });
}

/** 画像すべての色合いを調べて覚える。終わったら true（呼び出し側がチェックの画面を描き直す）。 */
export async function ensurePixelStats(images: readonly ImageEntry[]): Promise<boolean> {
  pruneCache(new Set(images.map((i) => i.dataUrl)));
  const todo = images.filter((i) => !cache.has(i.dataUrl));
  if (todo.length === 0) return false;
  await Promise.all(todo.map((i) => loadPixelStats(i.dataUrl)));
  return true;
}

/** 画像の情報（大きさ・バイト数は同期で、色合いは調べ終えていれば）。 */
export function imageInfoMap(images: readonly ImageEntry[]): Map<string, ImageInfo> {
  return new Map(images.map((i): [string, ImageInfo] => {
    const size = pngSize(i.dataUrl);
    const stats = cache.get(i.dataUrl) ?? undefined;
    return [i.id, { examined: cache.has(i.dataUrl), bytes: dataUrlBytes(i.dataUrl), width: size?.width ?? stats?.width, height: size?.height ?? stats?.height, stats }];
  }));
}
