// 文字の形をつくる（canvas の fillText に頼る。SPEC §28.3）。文字は、キャンバスの大きさのまま（1 倍）で黒で描き、アルファだけを読む
// （色は、あとで placed.ts が純粋な関数で塗る。canvas の乗算済みアルファの丸めを避けるため）。
// あるかどうかの判定・インクの囲みの切り出し・日本語の字形があるかの判定は、canvas を使わない純粋な関数にして、jsdom の Vitest で試せる。

import { createPixels, type Pixels } from './pixels';
import { TEXT_MAX_LENGTH, type GlyphMaker } from './placed';

export interface FontChoice {
  /** フォント名（空文字は、システムの既定の sans-serif）。CSS の font-family に入れる名前そのもの。 */
  family: string;
  /** 日本語の字形を持つか（持たないと、日本語の部分は別のフォントで描かれる）。 */
  ja: boolean;
}

/** 選べるフォント（Windows で一般的なもの）。最後の「システムの既定」は、どの PC でも選べる（フォントが 1 つもなかったときの代わり）。 */
export const FONT_CHOICES: readonly FontChoice[] = [
  { family: 'Yu Gothic UI', ja: true },
  { family: 'Meiryo UI', ja: true },
  { family: 'BIZ UDPGothic', ja: true },
  { family: 'MS Gothic', ja: true },
  { family: 'Segoe UI', ja: false },
  { family: 'Arial', ja: false },
  { family: 'Consolas', ja: false },
  { family: '', ja: true },
];

/** 既定のフォントの探し順（Yu Gothic UI がなければ Meiryo UI、それもなければ MS Gothic、それもなければシステムの既定）。 */
export const DEFAULT_FONT_ORDER: readonly string[] = ['Yu Gothic UI', 'Meiryo UI', 'MS Gothic'];

/** 判定に使う文字列（日本語・英字・数字・幅の違う字を含める）。 */
const PROBE = 'あA1iw漢';

/**
 * そのフォントがこの PC にあるか。measure は CSS の font-family 指定（例：`"Yu Gothic UI", monospace`）で、PROBE の幅を返す関数。
 * 代わりのフォント（monospace・serif）を添えた幅が、代わりだけの幅と、2 つのどちらかで違えば「ある」。2 つとも同じなら「ない」
 * （ないフォントは代わりのフォントで描かれるので、幅が同じになる）。document.fonts.check() は、入っていないフォントにも true を返すことがあるので使わない。
 */
export function fontAvailable(measure: (family: string) => number, family: string): boolean {
  if (family === '') return true;
  const q = `"${family.replace(/["\\]/g, '')}"`;
  return ['monospace', 'serif'].some((base) => measure(`${q}, ${base}`) !== measure(base));
}

/** 既定のフォント：Yu Gothic UI → Meiryo UI → MS Gothic のうち、あるもの。どれもなければ、システムの既定（空文字）。 */
export function pickDefaultFont(has: (family: string) => boolean): string {
  return DEFAULT_FONT_ORDER.find((f) => has(f)) ?? '';
}

/** 日本語（ひらがな・カタカナ・漢字・全角の記号）を含むか。 */
export function hasJapanese(text: string): boolean {
  return /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(text);
}

/** 日本語を含む文字を、日本語の字形を持たないフォントで描こうとしているか（別のフォントで描かれる部分が出る）。 */
export function needsJapaneseFallback(text: string, family: string): boolean {
  if (!hasJapanese(text)) return false;
  const c = FONT_CHOICES.find((f) => f.family === family);
  return c !== undefined && !c.ja;
}

/** canvas の font に渡す指定。ないフォントは、sans-serif で描かれる。 */
export function cssFont(spec: { font: string; px: number; bold: boolean }): string {
  const fam = spec.font === '' ? '' : `"${spec.font.replace(/["\\]/g, '')}", `;
  return `${spec.bold ? 'bold ' : ''}${Math.max(1, Math.round(spec.px))}px ${fam}sans-serif`;
}

/** canvas で描いた生の画素（RGBA。インクはアルファに出る）。 */
export interface Raster {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** 文字を描いた生の画素から、インク（アルファが 0 でない画素）の囲みで切り出した形にする。インクがなければ null（空白だけの文字）。 */
export function glyphFromRaster(r: Raster): Pixels | null {
  let minX = r.width;
  let minY = r.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < r.height; y++) {
    for (let x = 0; x < r.width; x++) {
      if (r.data[(y * r.width + x) * 4 + 3] === 0) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const out = createPixels(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) out.data[(y * w + x) * 4 + 3] = r.data[((minY + y) * r.width + minX + x) * 4 + 3]!;
  }
  return out;
}

/** 文字を描く関数（差し替えられる。既定は canvas）。 */
export type Rasterizer = (spec: { text: string; font: string; px: number; bold: boolean }) => Raster;

/** canvas で文字を黒で描く。大きさは、文字の実測（measureText の囲み）から決める（長い文字が、描く前に切れないように）。 */
export const canvasRasterizer: Rasterizer = (spec) => {
  const measure = document.createElement('canvas').getContext('2d')!;
  measure.font = cssFont(spec);
  const m = measure.measureText(spec.text);
  const pad = 2 + Math.ceil(spec.px * 0.1);
  const left = Math.ceil(m.actualBoundingBoxLeft || 0);
  const right = Math.ceil(Math.max(m.actualBoundingBoxRight || 0, m.width));
  const ascent = Math.ceil(m.actualBoundingBoxAscent || spec.px);
  const descent = Math.ceil(m.actualBoundingBoxDescent || spec.px * 0.3);
  const width = Math.min(4096, left + right + pad * 2);
  const height = Math.min(4096, ascent + descent + pad * 2);
  const c = document.createElement('canvas');
  c.width = Math.max(1, width);
  c.height = Math.max(1, height);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  // 大きさを決めると、font などの設定が消えるので、ここで入れ直す
  ctx.font = cssFont(spec);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#000';
  ctx.fillText(spec.text, pad + left, pad + ascent);
  const d = ctx.getImageData(0, 0, c.width, c.height);
  return { data: d.data, width: d.width, height: d.height };
};

/** 文字の形（インクの囲みで切り出したアルファ）をつくる。空白だけ・インクがなければ null。 */
export function makeGlyph(spec: { text: string; font: string; px: number; bold: boolean }, rasterize: Rasterizer = canvasRasterizer): Pixels | null {
  const text = Array.from(spec.text).slice(0, TEXT_MAX_LENGTH).join('');
  if (text.trim() === '') return null;
  return glyphFromRaster(rasterize({ ...spec, text }));
}

export const glyphMaker: GlyphMaker = (spec) => makeGlyph(spec);

let measureCtx: CanvasRenderingContext2D | null = null;

/** この PC にあるフォントの判定（canvas で幅を測る）。 */
export function systemFontAvailable(family: string): boolean {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  const ctx = measureCtx;
  if (!ctx) return family === '';
  return fontAvailable((fam) => {
    ctx.font = `40px ${fam}`;
    return ctx.measureText(PROBE).width;
  }, family);
}
