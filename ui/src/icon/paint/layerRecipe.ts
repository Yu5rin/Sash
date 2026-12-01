// レイヤーのレシピ（文字・スタンプの作り方。SPEC §30.3）：型と、信用しない値としての検査。DOM の文書には触らない。
// この段階では、レシピは「検査して保持する」だけで、再描画（画面）は次の段階。検査に通らなければ、そのレイヤーのレシピだけが null になる
// （画素は残る。レイヤーごと捨てはしない）。

import type { CanvasSize } from './doc';

export type Smooth = 0 | 1 | 2 | 3;

/** スタンプの元。SVG の文字列そのもの（アイコン集の名前では持たない：集の版が上がると、同じ名前で形が変わるため）か、ライブラリの PNG（base64）。 */
export type RecipeRef = { svg: string } | { png: string };

export interface StampRecipe {
  kind: 'stamp';
  ref: RecipeRef;
  x: number;
  y: number;
  size: number;
  angle: number;
  /** #rrggbb か #rrggbbaa。null は元の色のまま。 */
  tint: string | null;
  smooth: Smooth;
  gap: 0 | 1;
}

export interface TextRecipe {
  kind: 'text';
  text: string;
  font: string;
  px: number;
  bold: boolean;
  color: string;
  outline: { width: 0 | 1 | 2; color: string };
  smooth: Smooth;
  gap: 0 | 1;
  x: number;
  y: number;
}

export type Recipe = StampRecipe | TextRecipe;

/** 文字の長さの上限（placed.ts の TEXT_MAX_LENGTH と同じ。placed.ts は静的に読みたくないので、値だけ写した）。 */
export const RECIPE_TEXT_MAX = 32;
export const RECIPE_FONT_MAX = 64;
export const RECIPE_SVG_MAX = 64 * 1024;
/** ライブラリの PNG（出力は 32・64 px）。これより大きい絵はスタンプの元にしない。 */
export const RECIPE_PNG_SIDE_MAX = 64;
export const RECIPE_PNG_BYTES_MAX = 64 * 1024;
const COORD_MAX = 1024;

const HEX = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;
// 制御文字（C0・DEL・C1）と、行・段落の区切り
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
// 対にならないサロゲート（UTF-8 に書けない文字）
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** コードポイントの数。 */
export function codePointLength(s: string): number {
  return Array.from(s).length;
}

/** 制御文字・対にならないサロゲートを含まない文字列か。 */
export function isCleanText(s: string): boolean {
  return !CONTROL.test(s) && !LONE_SURROGATE.test(s);
}

function num(v: unknown, lo: number, hi: number): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null;
}

function int(v: unknown, lo: number, hi: number): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null;
}

function smooth(v: unknown): Smooth | null {
  return v === 0 || v === 1 || v === 2 || v === 3 ? v : null;
}

function gap(v: unknown): 0 | 1 | null {
  return v === 0 || v === 1 ? v : null;
}

function hex(v: unknown): string | null {
  return typeof v === 'string' && HEX.test(v) ? v : null;
}

// ---- SVG ----
// SVG は、文書（DOM）には入れない：描くときは Blob にして <img> か createImageBitmap に渡す（画像として読んだ SVG は、スクリプトも外部の参照も実行しない）。
// ここの検査は、それに加える二重の備え。拒否リストだけに頼らず、**許す要素の一覧（許可リスト）にない要素は、すべて断る**。

const SVG_NS = 'http://www.w3.org/2000/svg';
const ALLOWED_ELEMENTS = new Set([
  'svg', 'g', 'defs', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'use', 'symbol', 'title', 'desc',
  'lineargradient', 'radialgradient', 'stop', 'clippath', 'mask', 'pattern',
]);
// 属性も許可リスト（アイコン集の buildSvg が使うものと、その近い仲間だけ）。style・class・xml:base・on*・その他の属性は、すべて断る
const ALLOWED_ATTRS = new Set([
  'viewbox', 'width', 'height', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'fill-rule', 'clip-rule',
  'opacity', 'fill-opacity', 'stroke-opacity', 'd', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'points', 'transform', 'id', 'offset',
  'stop-color', 'stop-opacity', 'gradientunits', 'gradienttransform', 'clip-path', 'mask', 'clippathunits', 'maskunits', 'patternunits', 'href',
]);
// 値に使える文字：英数字・#・.・空白・,・%・()・+・-。「:」「/」「\」「"」などを含む値（data:・http:・//・CSS のエスケープ）は、すべて断る
const VALUE_CHARS = /^[#\w.\s,%()+-]*$/;

/** CSS の url(...) が、すべて文書の中の参照（#id）か。 */
function urlsAreLocal(value: string): boolean {
  for (const m of value.matchAll(/url\s*\(\s*(.?)/gi)) if (m[1] !== '#') return false;
  return !/image-set|expression/i.test(value);
}

/**
 * スタンプの SVG として使ってよいか。
 * 64KB 以下・パースできる・根が SVG・許可リストの要素と属性だけ（style・class・xml:base・on* などは断る）・href は文書の中（#id）だけ・値に使える文字を絞る（「:」「/」「\」を含む値は断る）・
 * url(...) は #id だけ・DOCTYPE／ENTITY（実体の展開）なし。DOMParser が使えない環境では、通さない。
 */
export function checkSvg(svg: string): boolean {
  try {
    if (typeof svg !== 'string' || svg.length === 0 || svg.length > RECIPE_SVG_MAX || !isCleanTextLoose(svg)) return false;
    if (new TextEncoder().encode(svg).length > RECIPE_SVG_MAX) return false;
    if (/<!DOCTYPE|<!ENTITY|<\?(?!xml\s)/i.test(svg)) return false;
    if (typeof DOMParser === 'undefined') return false;
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const root = doc.documentElement;
    if (!root || root.localName !== 'svg' || root.namespaceURI !== SVG_NS) return false;
    if (doc.getElementsByTagName('parsererror').length > 0) return false;
    const all = [root, ...Array.from(root.querySelectorAll('*'))];
    for (const el of all) {
      if (el.namespaceURI !== SVG_NS || !ALLOWED_ELEMENTS.has(el.localName.toLowerCase())) return false;
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        // 名前空間の宣言は、SVG と xlink の決まった値だけ
        if (name === 'xmlns') {
          if (attr.value !== SVG_NS) return false;
          continue;
        }
        if (name === 'xmlns:xlink') {
          if (attr.value !== 'http://www.w3.org/1999/xlink') return false;
          continue;
        }
        const plain = name === 'xlink:href' ? 'href' : name;
        if (!ALLOWED_ATTRS.has(plain) || attr.namespaceURI !== null && name !== 'xlink:href') return false;
        if (plain === 'href') {
          if (!/^#[\w-]+$/.test(attr.value.trim())) return false;
          continue;
        }
        if (!VALUE_CHARS.test(attr.value) || !urlsAreLocal(attr.value)) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/** SVG の文字列は、タブ・改行を含んでよい（制御文字のうち、それ以外と DEL・C1 だけを断る）。 */
function isCleanTextLoose(s: string): boolean {
  return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(s) && !LONE_SURROGATE.test(s);
}

/** ライブラリの PNG として使ってよいか：base64・64KB 以下・PNG の署名と IHDR・一辺 64 px 以下。 */
export function checkPngRef(b64: string): boolean {
  try {
    if (typeof b64 !== 'string' || b64.length === 0 || b64.length > Math.ceil((RECIPE_PNG_BYTES_MAX * 4) / 3) + 4) return false;
    if (b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return false;
    const raw = atob(b64);
    if (raw.length < 33 || raw.length > RECIPE_PNG_BYTES_MAX) return false;
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    for (let i = 0; i < 8; i++) if (raw.charCodeAt(i) !== sig[i]) return false;
    if (raw.slice(12, 16) !== 'IHDR') return false;
    const u32 = (o: number) => ((raw.charCodeAt(o) << 24) | (raw.charCodeAt(o + 1) << 16) | (raw.charCodeAt(o + 2) << 8) | raw.charCodeAt(o + 3)) >>> 0;
    const w = u32(16);
    const h = u32(20);
    return w >= 1 && h >= 1 && w <= RECIPE_PNG_SIDE_MAX && h <= RECIPE_PNG_SIDE_MAX;
  } catch {
    return false;
  }
}

// ---- レシピの検査 ----

/**
 * 信用しない値（JSON から読んだもの）を、レシピとして検査する。通れば、**知っている鍵だけを写した新しいオブジェクト**を返す（余計な鍵は捨てる）。
 * 通らなければ null（呼び出し側は、そのレイヤーのレシピだけを null にして、画素は残す）。
 */
export function sanitizeRecipe(raw: unknown, canvas: CanvasSize): Recipe | null {
  try {
    if (!isRecord(raw)) return null;
    if (raw['kind'] === 'stamp') return sanitizeStamp(raw, canvas);
    if (raw['kind'] === 'text') return sanitizeText(raw, canvas);
    return null;
  } catch {
    return null;
  }
}

function sanitizeStamp(r: Record<string, unknown>, canvas: CanvasSize): StampRecipe | null {
  const ref = r['ref'];
  if (!isRecord(ref)) return null;
  let out: RecipeRef;
  if (typeof ref['svg'] === 'string' && ref['png'] === undefined) {
    if (!checkSvg(ref['svg'])) return null;
    out = { svg: ref['svg'] };
  } else if (typeof ref['png'] === 'string' && ref['svg'] === undefined) {
    if (!checkPngRef(ref['png'])) return null;
    out = { png: ref['png'] };
  } else return null;
  const x = num(r['x'], -COORD_MAX, COORD_MAX);
  const y = num(r['y'], -COORD_MAX, COORD_MAX);
  const size = num(r['size'], 2, canvas * 2);
  const angle = num(r['angle'], -180, 180);
  const sm = smooth(r['smooth']);
  const g = gap(r['gap']);
  const tint = r['tint'] === null ? null : hex(r['tint']);
  if (x === null || y === null || size === null || angle === null || angle === -180 || sm === null || g === null) return null;
  if (r['tint'] !== null && tint === null) return null;
  return { kind: 'stamp', ref: out, x, y, size, angle, tint, smooth: sm, gap: g };
}

function sanitizeText(r: Record<string, unknown>, canvas: CanvasSize): TextRecipe | null {
  const text = r['text'];
  const font = r['font'];
  if (typeof text !== 'string' || typeof font !== 'string') return null;
  const len = codePointLength(text);
  if (len < 1 || len > RECIPE_TEXT_MAX || !isCleanText(text)) return null;
  if (codePointLength(font) > RECIPE_FONT_MAX || !isCleanText(font)) return null;
  const px = int(r['px'], Math.min(6, canvas), canvas);
  const x = num(r['x'], -COORD_MAX, COORD_MAX);
  const y = num(r['y'], -COORD_MAX, COORD_MAX);
  const sm = smooth(r['smooth']);
  const g = gap(r['gap']);
  const color = hex(r['color']);
  const o = r['outline'];
  if (px === null || x === null || y === null || sm === null || g === null || color === null || typeof r['bold'] !== 'boolean' || !isRecord(o)) return null;
  const ow = o['width'];
  const oc = hex(o['color']);
  if ((ow !== 0 && ow !== 1 && ow !== 2) || oc === null) return null;
  return { kind: 'text', text, font, px, bold: r['bold'], color, outline: { width: ow, color: oc }, smooth: sm, gap: g, x, y };
}
