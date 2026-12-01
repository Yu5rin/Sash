// 置いているもの（スタンプ・文字。SPEC §28.1）。確定するまでは画素にならず、「元になる絵」と「置き方のパラメータ」で持つ。
// 表示のたびに、純粋な関数でキャンバスの大きさの画素（レイヤー）にして上に重ねる。確定すると、その結果を絵に焼き込む。DOM に触らない。
// 元になる絵（art）と文字の形（glyph）は、いちどつくったら書き換えない（履歴の複製は参照を共有する。1 手ごとに丸ごと複製すると、
// 128×128 の絵が 1 手 64KB ずつ増え、履歴の上限〔32MB〕にすぐ届くため）。

import type { Rgba } from './color';
import { dilateAlpha, outlineOp } from './effects';
import { blendOver, createPixels, pixelBytes, type Pixels } from './pixels';
import type { SmoothLevel } from './stroke';

/** スタンプの元になる絵の、いちばん長い辺（高い解像度で一度だけ描く。縮小は renderStamp が面積平均で行う）。 */
export const STAMP_ART_MAX = 128;
/** スタンプの大きさ（正方形の 1 辺）の下限。上限はキャンバスの 2 倍（はみ出して置く用途のため）。 */
export const STAMP_SIZE_MIN = 2;
/** 文字の長さの上限（入力欄の maxlength と、session の両方で守る）。 */
export const TEXT_MAX_LENGTH = 32;
/** 文字の大きさ（px）の下限。上限はキャンバスの大きさ。 */
export const TEXT_PX_MIN = 6;

export interface StampParams {
  /** 正方形の枠の左上（回す前）。絵の外にも置ける（はみ出した分は確定のときに切れる）。 */
  x: number;
  y: number;
  /** 正方形の 1 辺。 */
  size: number;
  /** 枠の中心まわりの回転（度。時計まわりが正。−180 より大きく 180 以下）。 */
  angle: number;
  /** 単色に塗るときの色（アルファだけを使って塗る）。null は元の色のまま。 */
  tint: Rgba | null;
  /** 0 はドット（アルファ 128 で 2 値にする）。1〜3 は面積平均のまま使う（0.4.1 のなめらかさと同じ意味）。 */
  smooth: SmoothLevel;
  /** すき間：1 のとき、置いたものの形を 1 画素広げた範囲だけ、下の絵を透明にしてから重ねる。 */
  gap: 0 | 1;
}

export interface TextParams {
  /** 文字の見えるインク（アルファ 128 以上）の左上（フォントごとの上下の余白で、ずれないようにするため）。 */
  x: number;
  y: number;
  text: string;
  /** フォント名（空文字は、システムの既定の sans-serif）。 */
  font: string;
  /** 文字の大きさ（em の px）。 */
  px: number;
  bold: boolean;
  color: Rgba;
  /** 縁取り（0 は付けない）。色は既定で白。 */
  outline: { width: 0 | 1 | 2; color: Rgba };
  smooth: SmoothLevel;
  gap: 0 | 1;
}

export type Placed =
  | { id: number; kind: 'stamp'; art: Pixels; name: string; p: StampParams }
  | { id: number; kind: 'text'; /** 文字の形（アルファだけ使う。空の文字は null）。文字やフォントが変わったら作り直す。 */ glyph: Pixels | null; p: TextParams };

/** 文字の形をつくる関数（canvas の fillText に頼るので、画面の側〔text.ts〕が渡す。テストでは差し替える）。 */
export type GlyphMaker = (spec: { text: string; font: string; px: number; bold: boolean }) => Pixels | null;

export const WHITE: Readonly<Rgba> = Object.freeze({ r: 255, g: 255, b: 255, a: 255 });

// ---- 複製・比較 ----

/** 履歴に積む複製。art・glyph は書き換えないので、参照を共有する。 */
export function clonePlaced(pl: Placed | null): Placed | null {
  if (!pl) return null;
  if (pl.kind === 'stamp') return { ...pl, p: { ...pl.p, tint: pl.p.tint ? { ...pl.p.tint } : null } };
  return { ...pl, p: { ...pl.p, color: { ...pl.p.color }, outline: { width: pl.p.outline.width, color: { ...pl.p.outline.color } } } };
}

export function samePlaced(a: Placed | null, b: Placed | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.id !== b.id || a.kind !== b.kind) return false;
  if (a.kind === 'stamp' && b.kind === 'stamp') return a.art === b.art && JSON.stringify(a.p) === JSON.stringify(b.p);
  if (a.kind === 'text' && b.kind === 'text') return a.glyph === b.glyph && JSON.stringify(a.p) === JSON.stringify(b.p);
  return false;
}

/** 履歴の大きさの見積もり。共有している参照も数える（多めに見積もる側に倒して、上限を超えないようにする）。 */
export function placedBytes(pl: Placed | null): number {
  if (!pl) return 0;
  return pl.kind === 'stamp' ? pixelBytes(pl.art) : pl.glyph ? pixelBytes(pl.glyph) : 0;
}

/** 何も置かれていない（確定しても何も付かない）空の文字か。 */
export function placedIsEmpty(pl: Placed): boolean {
  return pl.kind === 'text' && (pl.glyph === null || pl.p.text.trim() === '');
}

/**
 * 文字の形の「見えるインク」（アルファ 128 以上。なめらか 0 で 2 値にしたときに残る画素）の左上。文字の位置 (x, y) は、この点を合わせる
 * （薄い縁〔アルファ 1 以上〕まで含む囲みの左上に合わせると、なめらか 0 で見える文字が 1 画素内側から始まってしまうため）。
 * なめらか 1 以上では、薄い縁が (x, y) の外側へ最大 1 画素出る。見えるインクがなければ (0, 0)。
 */
export function glyphAnchor(g: Pixels): { x: number; y: number } {
  let ax = g.width;
  let ay = g.height;
  for (let y = 0; y < g.height; y++) {
    for (let x = 0; x < g.width; x++) {
      if (g.data[(y * g.width + x) * 4 + 3]! < 128) continue;
      if (x < ax) ax = x;
      if (y < ay) ay = y;
    }
  }
  return ax === g.width ? { x: 0, y: 0 } : { x: ax, y: ay };
}

/** 絵に透明でない画素が 1 つでもあるか。 */
export function hasInk(px: Pixels): boolean {
  for (let i = 3; i < px.data.length; i += 4) if (px.data[i] !== 0) return true;
  return false;
}

// ---- 数値の整え方 ----

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 角度を −180 より大きく 180 以下にそろえる。 */
export function normAngle(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  let a = deg % 360;
  if (a > 180) a -= 360;
  if (a <= -180) a += 360;
  return Math.round(a * 100) / 100;
}

export function clampStampSize(size: number, canvas: number): number {
  return clamp(Math.round(size), STAMP_SIZE_MIN, canvas * 2);
}

export function clampTextPx(px: number, canvas: number): number {
  return clamp(Math.round(px), Math.min(TEXT_PX_MIN, canvas), canvas);
}

/** 文字の大きさの既定（キャンバスごと。16 では漢字 1 文字が読める 12、64 では 40）。 */
export function defaultTextPx(canvas: number): number {
  return canvas <= 16 ? 12 : canvas <= 32 ? 20 : 40;
}

/** 大きさを変えても、枠の中心を動かさない（左上を、中心から求め直す）。 */
export function resizeKeepCenter(p: StampParams, size: number, canvas: number): StampParams {
  const next = clampStampSize(size, canvas);
  const cx = p.x + p.size / 2;
  const cy = p.y + p.size / 2;
  return { ...p, size: next, x: Math.round(cx - next / 2), y: Math.round(cy - next / 2) };
}

/** 置いたスタンプの既定の位置（右下にそろえる）と大きさ（キャンバスの 55%）。center があれば、そこに中心を置く。 */
export function defaultStampParams(canvas: number, smooth: SmoothLevel, center?: { x: number; y: number }): StampParams {
  const size = clampStampSize(canvas * 0.55, canvas);
  return {
    x: center ? Math.round(center.x - size / 2) : canvas - size,
    y: center ? Math.round(center.y - size / 2) : canvas - size,
    size,
    angle: 0,
    tint: null,
    smooth,
    gap: 1,
  };
}

// ---- 画素にする ----

/** 色を付けたレイヤー（キャンバスの大きさ）と、すき間の範囲（0 / 255。gap のときだけ）。 */
export interface PlacedLayer {
  layer: Pixels;
  clear: Uint8Array | null;
}

const SUB = 4;

/**
 * スタンプを、キャンバスの大きさのレイヤーに描く。出力の画素の中心まわりの 4×4 の副画素を、逆回転で元の絵（art）の位置に戻して、
 * 面積平均（アルファで重みを付けた平均の色と、アルファの平均）を取る。smooth が 0 のときは、アルファ 128 をしきい値にして 2 値にする。
 * tint があれば、アルファだけを使って単色で塗る。
 */
export function renderStamp(art: Pixels, p: StampParams, canvas: number): Pixels {
  const layer = createPixels(canvas, canvas);
  const half = p.size / 2;
  const cx = p.x + half;
  const cy = p.y + half;
  const rad = (p.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const ext = half * (Math.abs(cos) + Math.abs(sin)) + 1;
  const x0 = Math.max(0, Math.floor(cx - ext));
  const x1 = Math.min(canvas - 1, Math.ceil(cx + ext));
  const y0 = Math.max(0, Math.floor(cy - ext));
  const y1 = Math.min(canvas - 1, Math.ceil(cy + ext));
  const n = SUB * SUB;
  for (let oy = y0; oy <= y1; oy++) {
    for (let ox = x0; ox <= x1; ox++) {
      let sa = 0;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (let j = 0; j < SUB; j++) {
        for (let i = 0; i < SUB; i++) {
          const dx = ox + (i + 0.5) / SUB - cx;
          const dy = oy + (j + 0.5) / SUB - cy;
          // 画面の上で時計まわりに angle 回した枠の逆（元の枠の中の位置）
          const u = dx * cos + dy * sin + half;
          const v = -dx * sin + dy * cos + half;
          if (u < 0 || v < 0 || u >= p.size || v >= p.size) continue;
          const ax = Math.min(art.width - 1, Math.floor((u / p.size) * art.width));
          const ay = Math.min(art.height - 1, Math.floor((v / p.size) * art.height));
          const k = (ay * art.width + ax) * 4;
          const a = art.data[k + 3]!;
          if (a === 0) continue;
          sa += a;
          sr += art.data[k]! * a;
          sg += art.data[k + 1]! * a;
          sb += art.data[k + 2]! * a;
        }
      }
      if (sa === 0) continue;
      const avg = sa / n;
      let a = p.smooth === 0 ? (avg >= 128 ? 255 : 0) : Math.round(avg);
      if (a === 0) continue;
      const o = (oy * canvas + ox) * 4;
      if (p.tint) {
        a = Math.round((a * p.tint.a) / 255);
        if (a === 0) continue;
        layer.data[o] = p.tint.r;
        layer.data[o + 1] = p.tint.g;
        layer.data[o + 2] = p.tint.b;
      } else {
        layer.data[o] = Math.round(sr / sa);
        layer.data[o + 1] = Math.round(sg / sa);
        layer.data[o + 2] = Math.round(sb / sa);
      }
      layer.data[o + 3] = a;
    }
  }
  return layer;
}

/**
 * 文字の形（glyph。アルファだけ使う）を、見えるインクの左上（glyphAnchor）が (x, y) に来るように置いて色を付けたレイヤー（キャンバスの大きさ）にする。
 * smooth が 0 のときは、アルファ 128 をしきい値にして 2 値にする（canvas の文字は必ずなめらかに描かれるので、ドットにするにはここで切る）。
 * 縁取りは、文字の外側に付けて文字の下に重ねる（effects.ts の縁取りと同じ）。絵の外へ出た分は捨てる。
 */
export function renderText(glyph: Pixels | null, p: TextParams, canvas: number): Pixels {
  const layer = createPixels(canvas, canvas);
  if (!glyph) return layer;
  const anchor = glyphAnchor(glyph);
  for (let gy = 0; gy < glyph.height; gy++) {
    const dy = p.y - anchor.y + gy;
    if (dy < 0 || dy >= canvas) continue;
    for (let gx = 0; gx < glyph.width; gx++) {
      const dx = p.x - anchor.x + gx;
      if (dx < 0 || dx >= canvas) continue;
      let a = glyph.data[(gy * glyph.width + gx) * 4 + 3]!;
      if (a === 0) continue;
      if (p.smooth === 0) a = a >= 128 ? 255 : 0;
      a = Math.round((a * p.color.a) / 255);
      if (a === 0) continue;
      const o = (dy * canvas + dx) * 4;
      layer.data[o] = p.color.r;
      layer.data[o + 1] = p.color.g;
      layer.data[o + 2] = p.color.b;
      layer.data[o + 3] = a;
    }
  }
  if (p.outline.width > 0) outlineOp(p.outline.width, 'corner', p.outline.color)(layer, null);
  return layer;
}

/** 置いているものを、レイヤーとすき間の範囲にする。 */
export function renderPlaced(pl: Placed, canvas: number): PlacedLayer {
  const layer = pl.kind === 'stamp' ? renderStamp(pl.art, pl.p, canvas) : renderText(pl.glyph, pl.p, canvas);
  const clear = pl.p.gap === 1 ? dilateAlpha(layer, 1, 'corner') : null;
  return { layer, clear };
}

/** 絵（dst。キャンバスと同じ大きさ）に、置いているものを重ねる。すき間があれば、重ねる前に、下の絵を透明にする。表示と確定が同じ関数を使う。 */
export function applyPlaced(dst: Pixels, pl: Placed): void {
  const { layer, clear } = renderPlaced(pl, dst.width);
  if (clear) {
    for (let i = 0; i < clear.length; i++) if (clear[i] !== 0) dst.data.fill(0, i * 4, i * 4 + 4);
  }
  blendOver(dst, layer, 0, 0);
}

/**
 * 置いているものを、**別のレイヤー**（dst。透明）に重ねる（SPEC §31.14）。すき間（形を 1 画素広げて下の絵を透明にする）は、
 * 下になる絵（under。作業中のレイヤー）に効かせる：新しいレイヤーは透明なので、そこを透明にしても何も起きないため。
 * under は書き換える。
 */
export function applyPlacedSplit(under: Pixels, dst: Pixels, pl: Placed): void {
  const { layer, clear } = renderPlaced(pl, dst.width);
  if (clear) {
    for (let i = 0; i < clear.length; i++) if (clear[i] !== 0) under.data.fill(0, i * 4, i * 4 + 4);
  }
  blendOver(dst, layer, 0, 0);
}

// ---- 位置・当たり判定・つまみ ----

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** スタンプの枠の 4 隅（左上・右上・右下・左下の順。回したあとの位置）。 */
export function stampCorners(p: StampParams): [number, number][] {
  const half = p.size / 2;
  const cx = p.x + half;
  const cy = p.y + half;
  const rad = (p.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const at = (u: number, v: number): [number, number] => [cx + u * cos - v * sin, cy + u * sin + v * cos];
  return [at(-half, -half), at(half, -half), at(half, half), at(-half, half)];
}

/** 回転のつまみ（枠の上の辺の中央から、外へ少し離した位置。回したあとの位置）。 */
export function stampRotateHandle(p: StampParams): [number, number] {
  const half = p.size / 2;
  const cx = p.x + half;
  const cy = p.y + half;
  const rad = (p.angle * Math.PI) / 180;
  const d = half + 2;
  return [cx + d * Math.sin(rad), cy - d * Math.cos(rad)];
}

/** 文字の枠（文字の形の囲みに、縁取りの太さを足したもの）。空の文字は null。 */
export function textBounds(pl: Extract<Placed, { kind: 'text' }>): Rect | null {
  if (!pl.glyph) return null;
  const m = pl.p.outline.width;
  const a = glyphAnchor(pl.glyph);
  return { x: pl.p.x - a.x - m, y: pl.p.y - a.y - m, width: pl.glyph.width + 2 * m, height: pl.glyph.height + 2 * m };
}

export type PlacedHit = 'move' | 'rotate' | 'scale' | null;

/**
 * 画面の点（キャンバスの上の小数の座標）が、置いているもののどこに当たるか。r はつまみの当たりの半径（キャンバスの画素の単位。
 * 画面の拡大率に合わせて呼び出し側が決める）。スタンプは回転のつまみ → 隅（大きさ）→ 枠の中（動かす）の順。文字は枠の中だけ（動かす）。
 */
export function hitPlaced(pl: Placed, fx: number, fy: number, r: number): PlacedHit {
  if (pl.kind === 'text') {
    const b = textBounds(pl);
    return b && fx >= b.x && fx < b.x + b.width && fy >= b.y && fy < b.y + b.height ? 'move' : null;
  }
  const [hx, hy] = stampRotateHandle(pl.p);
  if (Math.hypot(fx - hx, fy - hy) <= r) return 'rotate';
  for (const [cx, cy] of stampCorners(pl.p)) if (Math.hypot(fx - cx, fy - cy) <= r) return 'scale';
  // 回す前の枠の座標へ戻して、枠の中か
  const half = pl.p.size / 2;
  const mx = pl.p.x + half;
  const my = pl.p.y + half;
  const rad = (pl.p.angle * Math.PI) / 180;
  const dx = fx - mx;
  const dy = fy - my;
  const u = dx * Math.cos(rad) + dy * Math.sin(rad);
  const v = -dx * Math.sin(rad) + dy * Math.cos(rad);
  return Math.abs(u) <= half && Math.abs(v) <= half ? 'move' : null;
}

/** 隅のつまみをドラッグしたときの大きさ（中心は動かさず、縦横比を保つ）。中心から隅までの距離が、1 辺の √2 / 2 倍。 */
export function sizeFromPointer(p: StampParams, fx: number, fy: number): number {
  return Math.hypot(fx - (p.x + p.size / 2), fy - (p.y + p.size / 2)) * Math.SQRT2;
}

/** 回転のつまみをドラッグしたときの角度（つまみは枠の上にあるので、真上が 0°）。snap があれば 15° 刻み。 */
export function angleFromPointer(p: StampParams, fx: number, fy: number, snap: boolean): number {
  const cx = p.x + p.size / 2;
  const cy = p.y + p.size / 2;
  let deg = (Math.atan2(fy - cy, fx - cx) * 180) / Math.PI + 90;
  if (snap) deg = Math.round(deg / 15) * 15;
  return normAngle(deg);
}

/** 置いているものが、キャンバスの外にあるか：none＝全部中、partial＝一部がはみ出す、all＝全部外（確定しても何も付かない）。文字は枠、スタンプは見える画素で決める。 */
export function placedOutside(pl: Placed, canvas: number): 'none' | 'partial' | 'all' {
  if (pl.kind === 'text') {
    const g = pl.glyph;
    if (!g || pl.p.text.trim() === '') return 'none';
    const a = glyphAnchor(g);
    const x = pl.p.x - a.x;
    const y = pl.p.y - a.y;
    const inside = x >= 0 && y >= 0 && x + g.width <= canvas && y + g.height <= canvas;
    const overlap = x < canvas && y < canvas && x + g.width > 0 && y + g.height > 0;
    return inside ? 'none' : overlap ? 'partial' : 'all';
  }
  // スタンプは、見える画素が 1 つもないか（絵が空のものは、置く前に断るので、ここへは来ない）
  return hasInk(renderStamp(pl.art, pl.p, canvas)) ? 'none' : 'all';
}

/** 画面に出す枠とつまみ（キャンバスの上の座標）。 */
export interface PlacedOverlay {
  /** 枠の角（閉じた多角形）。 */
  polygon: [number, number][];
  /** 大きさのつまみ（スタンプの 4 隅）。 */
  handles: [number, number][];
  /** 回転のつまみと、枠の上辺の中央（つまみへ線を引く）。 */
  rotate: { handle: [number, number]; from: [number, number] } | null;
}

export function placedOverlay(pl: Placed | null): PlacedOverlay | null {
  if (!pl) return null;
  if (pl.kind === 'text') {
    const b = textBounds(pl);
    if (!b) return null;
    return { polygon: [[b.x, b.y], [b.x + b.width, b.y], [b.x + b.width, b.y + b.height], [b.x, b.y + b.height]], handles: [], rotate: null };
  }
  const corners = stampCorners(pl.p);
  const rad = (pl.p.angle * Math.PI) / 180;
  const half = pl.p.size / 2;
  const cx = pl.p.x + half;
  const cy = pl.p.y + half;
  return {
    polygon: corners,
    handles: corners,
    rotate: { handle: stampRotateHandle(pl.p), from: [cx + half * Math.sin(rad), cy - half * Math.cos(rad)] },
  };
}
