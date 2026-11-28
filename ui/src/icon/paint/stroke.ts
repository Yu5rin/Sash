// ブラシ・直線・四角形・楕円の「どこにどれだけ塗るか」（カバレッジ：画素ごとの 0〜255）と、それを色にして重ねる処理。DOM に触らない。
// 1 回のストロークの中では、カバレッジの最大値を取るので、重ね塗りで濃くならない。重ねるのは、ストロークを始める前の絵（base）に対して毎回やり直す。

import { blendColor } from './pixels';
import { brushOffsets, line } from './raster';
import type { Rgba } from './color';
import type { Pixels } from './pixels';

export type Coverage = Uint8Array;

/** なめらかさの段階：0＝なし（ドットのまま）、1＝弱、2＝中、3＝強。 */
export type SmoothLevel = 0 | 1 | 2 | 3;
export const SMOOTH_LEVELS: readonly SmoothLevel[] = [0, 1, 2, 3];
/** 縁がぼやける幅（画素）。中の 1 は、旧版の「なめらか」（1 画素分の幅で下がる）と同じ。 */
export const SMOOTH_WIDTH: Readonly<Record<SmoothLevel, number>> = { 0: 0, 1: 0.5, 2: 1, 3: 1.75 };

/** 古い呼び方（true／false）も受ける。true は旧版の「なめらか」＝中。 */
export function normSmooth(v: boolean | number | undefined): SmoothLevel {
  if (v === true) return 2;
  if (!v) return 0;
  return Math.min(3, Math.max(0, Math.round(v))) as SmoothLevel;
}

/** 形の内側を正とする距離 sd から、縁の幅 w でのカバレッジ（0〜1）。w=0 は、内か外か。 */
function ramp(sd: number, w: number): number {
  if (w <= 0) return sd >= 0 ? 1 : 0;
  return Math.min(1, Math.max(0, sd / w + 0.5));
}

export function newCoverage(size: number): Coverage {
  return new Uint8Array(size * size);
}

export interface BrushShape {
  /** 太さ（1〜16）。 */
  size: number;
  /** 硬さ（0〜100）。100 は縁までくっきり、小さいほど縁がやわらかい。 */
  hardness: number;
  /** なめらかさの段階（0〜3）。0 なら 0 か 255 だけ。 */
  smooth?: SmoothLevel;
  /** 古い指定（true＝中）。smooth があればそちらが優先。 */
  antialias?: boolean;
}

/** 筆先を (cx, cy)（画素の座標。中心は画素の真ん中）に 1 回押す。cov には最大値で足す。 */
export function stampBrush(cov: Coverage, size: number, px: number, py: number, b: BrushShape): void {
  // 偶数の太さは、鉛筆の筆先と同じく、中心の画素の右下に半画素ずらす（太さ 2 は 2×2、4 は 4×4 の丸）
  const half = Math.round(b.size) % 2 === 0 ? 0.5 : 0;
  const cx = px + half;
  const cy = py + half;
  const r = Math.max(0.5, b.size / 2);
  const h = Math.min(1, Math.max(0, b.hardness / 100));
  const w = SMOOTH_WIDTH[normSmooth(b.smooth ?? b.antialias)];
  const aa = w > 0;
  const reach = Math.ceil(r + w / 2) + 1;
  for (let y = Math.floor(cy) - reach; y <= Math.floor(cy) + reach; y++) {
    if (y < 0 || y >= size) continue;
    for (let x = Math.floor(cx) - reach; x <= Math.floor(cx) + reach; x++) {
      if (x < 0 || x >= size) continue;
      const d = Math.hypot(x - cx, y - cy);
      // 縁：なめらかなら段階の幅で下がり、そうでなければ半径の内か外か
      const edge = aa ? ramp(r - d, w) : d <= r ? 1 : 0;
      if (edge === 0) continue;
      // 硬さ：半径の h 倍の内側は 1、そこから縁まで直線的に 0 へ
      const g = h >= 1 ? 1 : d <= r * h ? 1 : Math.max(0, (r - d) / (r * (1 - h)));
      const v = aa ? edge * g : g >= 0.5 ? 1 : 0;
      const c = Math.round(v * 255);
      if (c > cov[y * size + x]!) cov[y * size + x] = c;
    }
  }
}

/** 筆先が描く範囲（中心の画素からのずれ。濃さが半分以上の画素）。筆先の枠の表示に使う。 */
export function brushFootprint(b: BrushShape): [number, number][] {
  const n = 41;
  const cov = newCoverage(n);
  stampBrush(cov, n, 20, 20, b);
  const out: [number, number][] = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (cov[y * n + x]! >= 128) out.push([x - 20, y - 20]);
  return out;
}

/** 2 点の間を筆先で引く。 */
export function strokeBrushLine(cov: Coverage, size: number, x0: number, y0: number, x1: number, y1: number, b: BrushShape): void {
  line(x0, y0, x1, y1, (x, y) => stampBrush(cov, size, x, y, b));
}

/** ドット絵の鉛筆・消しゴム（太さ 1〜8 の四角か丸。ぼかしなし）を 1 回押す。 */
export function stampPencil(cov: Coverage, size: number, x: number, y: number, pencil: { size: number; round: boolean }): void {
  for (const [dx, dy] of brushOffsets(pencil)) {
    const xx = x + dx;
    const yy = y + dy;
    if (xx >= 0 && yy >= 0 && xx < size && yy < size) cov[yy * size + xx] = 255;
  }
}

export function strokePencilLine(cov: Coverage, size: number, x0: number, y0: number, x1: number, y1: number, pencil: { size: number; round: boolean }): void {
  line(x0, y0, x1, y1, (x, y) => stampPencil(cov, size, x, y, pencil));
}

/** 点 (px, py) から線分 (ax, ay)-(bx, by) までの距離。 */
function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

const toByte = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);

/**
 * 直線。なし（0）は Bresenham の線を太さの筆先でなぞる（ドットの見た目）。
 * なめらか（1〜3）は、画素の中心から線分までの距離で、縁を段階の幅（SMOOTH_WIDTH）で下げる。
 */
export function lineCoverage(size: number, x0: number, y0: number, x1: number, y1: number, width: number, smooth: boolean | number): Coverage {
  const cov = newCoverage(size);
  const w = SMOOTH_WIDTH[normSmooth(smooth)];
  if (w === 0) {
    strokePencilLine(cov, size, x0, y0, x1, y1, { size: width, round: true });
    return cov;
  }
  const ax = x0 + 0.5;
  const ay = y0 + 0.5;
  const bx = x1 + 0.5;
  const by = y1 + 0.5;
  const reach = Math.ceil(width / 2 + w / 2) + 1;
  for (let y = Math.max(0, Math.min(y0, y1) - reach); y <= Math.min(size - 1, Math.max(y0, y1) + reach); y++) {
    for (let x = Math.max(0, Math.min(x0, x1) - reach); x <= Math.min(size - 1, Math.max(x0, x1) + reach); x++) {
      cov[y * size + x] = toByte(ramp(width / 2 - distToSegment(x + 0.5, y + 0.5, ax, ay, bx, by), w));
    }
  }
  return cov;
}

export type ShapeFill = 'outline' | 'fill' | 'both';

export interface ShapeCoverage {
  /** 線（太さ width の輪郭）。 */
  outline: Coverage;
  /** 内側を含む全体（塗り）。 */
  fill: Coverage;
}

function bounds(x0: number, y0: number, x1: number, y1: number): [number, number, number, number] {
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1) + 1, Math.max(y0, y1) + 1];
}

/** 箱（左上 minX,minY〜右下 maxX,maxY）の内側を正とする距離。外では、角までの距離を負で返す。 */
function boxDistance(px: number, py: number, minX: number, minY: number, maxX: number, maxY: number): number {
  const dx = Math.min(px - minX, maxX - px);
  const dy = Math.min(py - minY, maxY - py);
  if (dx >= 0 && dy >= 0) return Math.min(dx, dy);
  return -Math.hypot(Math.min(0, dx), Math.min(0, dy));
}

/**
 * 四角形（2 つの角を含む）。輪郭は、外側から width 画素の帯。
 * smooth が 0 のときは画素の格子にぴったり合う。1〜3 のときは、縁と角を段階の幅でぼかす（角がわずかに丸くなる）。
 */
export function rectCoverage(size: number, x0: number, y0: number, x1: number, y1: number, width: number, smooth: boolean | number = 0): ShapeCoverage {
  const [minX, minY, maxX, maxY] = bounds(x0, y0, x1, y1);
  const w = SMOOTH_WIDTH[normSmooth(smooth)];
  const outline = newCoverage(size);
  const fill = newCoverage(size);
  const reach = Math.ceil(w / 2) + 1;
  const yFrom = Math.max(0, minY - (w > 0 ? reach : 0));
  const yTo = Math.min(size, maxY + (w > 0 ? reach : 0));
  const xFrom = Math.max(0, minX - (w > 0 ? reach : 0));
  const xTo = Math.min(size, maxX + (w > 0 ? reach : 0));
  for (let y = yFrom; y < yTo; y++) {
    for (let x = xFrom; x < xTo; x++) {
      if (w === 0) {
        fill[y * size + x] = 255;
        if (x < minX + width || x >= maxX - width || y < minY + width || y >= maxY - width) outline[y * size + x] = 255;
        continue;
      }
      const outer = ramp(boxDistance(x + 0.5, y + 0.5, minX, minY, maxX, maxY), w);
      // 内側の箱（width だけ縮めたもの）。縮めきって無くなるときは、全部が線
      const ix0 = minX + width;
      const iy0 = minY + width;
      const ix1 = maxX - width;
      const iy1 = maxY - width;
      const inner = ix1 > ix0 && iy1 > iy0 ? ramp(boxDistance(x + 0.5, y + 0.5, ix0, iy0, ix1, iy1), w) : 0;
      fill[y * size + x] = toByte(outer);
      outline[y * size + x] = toByte(outer * (1 - inner));
    }
  }
  return { outline, fill };
}

/** 楕円の内側を正とする距離（1 次近似）。a・b は半径。 */
function ellipseDistance(px: number, py: number, cx: number, cy: number, a: number, b: number): number {
  const ex = (px - cx) / a;
  const ey = (py - cy) / b;
  const f = Math.hypot(ex, ey);
  // 勾配の大きさ（距離に直す係数）。中心では 0 になるので、小さい値で止める
  const gx = (px - cx) / (a * a);
  const gy = (py - cy) / (b * b);
  const g = Math.max(1e-6, Math.hypot(gx, gy) / Math.max(f, 1e-6));
  return (1 - f) / g;
}

/**
 * 楕円（2 つの角に内接）。輪郭は、外側から width 画素の帯（内側の楕円との差）。
 * なし（0）は画素の中心で内か外かを判定、1〜3 は縁を段階の幅でぼかす。
 */
export function ellipseCoverage(size: number, x0: number, y0: number, x1: number, y1: number, width: number, smooth: boolean | number): ShapeCoverage {
  const [minX, minY, maxX, maxY] = bounds(x0, y0, x1, y1);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const a = (maxX - minX) / 2;
  const b = (maxY - minY) / 2;
  const ia = a - width;
  const ib = b - width;
  const w = SMOOTH_WIDTH[normSmooth(smooth)];
  const hasInner = ia > 0 && ib > 0;
  const outline = newCoverage(size);
  const fill = newCoverage(size);
  const reach = w > 0 ? Math.ceil(w / 2) + 1 : 0;
  for (let y = Math.max(0, minY - reach); y < Math.min(size, maxY + reach); y++) {
    for (let x = Math.max(0, minX - reach); x < Math.min(size, maxX + reach); x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      if (w === 0) {
        const outer = ((px - cx) / a) ** 2 + ((py - cy) / b) ** 2 <= 1;
        const inner = hasInner && ((px - cx) / ia) ** 2 + ((py - cy) / ib) ** 2 < 1;
        fill[y * size + x] = outer ? 255 : 0;
        outline[y * size + x] = outer && !inner ? 255 : 0;
        continue;
      }
      const outer = ramp(ellipseDistance(px, py, cx, cy, a, b), w);
      const inner = hasInner ? ramp(ellipseDistance(px, py, cx, cy, ia, ib), w) : 0;
      fill[y * size + x] = toByte(outer);
      outline[y * size + x] = toByte(outer * (1 - inner));
    }
  }
  return { outline, fill };
}

/** Shift の直線：水平・垂直・45° のどれかに揃える。 */
export function constrainLine(x0: number, y0: number, x1: number, y1: number): [number, number] {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax > 2 * ay) return [x1, y0];
  if (ay > 2 * ax) return [x0, y1];
  const m = Math.max(ax, ay);
  return [x0 + Math.sign(dx) * m, y0 + Math.sign(dy) * m];
}

/** Shift の四角形・楕円：正方形・正円にする（長い辺に揃える。向きは動かした向き）。 */
export function constrainSquare(x0: number, y0: number, x1: number, y1: number): [number, number] {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const m = Math.max(Math.abs(dx), Math.abs(dy));
  return [x0 + (dx < 0 ? -m : m), y0 + (dy < 0 ? -m : m)];
}

/**
 * dst に、カバレッジ cov の形で色を重ねる（dst は、ストロークを始める前の絵のコピーにしておく）。
 * 実効のアルファ＝カバレッジ × 色のアルファ × 不透明度。色が完全に透明なら、消す（下のアルファを同じ割合だけ下げる）。
 * mask（絵と同じ大きさ。0 なら書かない）があれば、その中だけ。
 * lockAlpha（透明部分を守る＝塗り絵）なら、アルファが 0 の画素には何も書かず、ほかの画素はアルファを変えずに色だけ寄せる
 * （半透明の縁は、縁の薄さのまま色が変わる）。完全に透明な色は、色を持たないので何もしない。
 */
export function renderCoverage(dst: Pixels, cov: Coverage, color: Rgba, opacity: number, mask?: Uint8Array | null, lockAlpha = false): void {
  const k = Math.min(100, Math.max(0, opacity)) / 100;
  for (let p = 0; p < cov.length; p++) {
    const c = cov[p]!;
    if (c === 0) continue;
    if (mask && mask[p] === 0) continue;
    const i = p * 4;
    const ca = (c / 255) * k;
    if (lockAlpha) {
      tintKeepAlpha(dst, i, color, ca);
      continue;
    }
    if (color.a === 0) {
      const a = Math.round(dst.data[i + 3]! * (1 - ca));
      dst.data[i + 3] = a;
      if (a === 0) {
        dst.data[i] = 0;
        dst.data[i + 1] = 0;
        dst.data[i + 2] = 0;
      }
      continue;
    }
    const out = blendColor({ r: dst.data[i]!, g: dst.data[i + 1]!, b: dst.data[i + 2]!, a: dst.data[i + 3]! }, { r: color.r, g: color.g, b: color.b, a: Math.round(color.a * ca) });
    dst.data[i] = out.r;
    dst.data[i + 1] = out.g;
    dst.data[i + 2] = out.b;
    dst.data[i + 3] = out.a;
  }
}

/**
 * 画素 i（バイトの位置）の色だけを、color へ強さ ca（0〜1。色のアルファも掛ける）だけ寄せる。アルファは変えない。
 * アルファが 0 の画素は変えない（透明部分を守る）。
 */
export function tintKeepAlpha(dst: Pixels, i: number, color: Rgba, ca: number): void {
  if (color.a === 0 || dst.data[i + 3] === 0) return;
  const t = ca * (color.a / 255);
  dst.data[i] = Math.round(dst.data[i]! + (color.r - dst.data[i]!) * t);
  dst.data[i + 1] = Math.round(dst.data[i + 1]! + (color.g - dst.data[i + 1]!) * t);
  dst.data[i + 2] = Math.round(dst.data[i + 2]! + (color.b - dst.data[i + 2]!) * t);
}
