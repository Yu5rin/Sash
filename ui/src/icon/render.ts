// アイコンの出力を作る（元画像と加工の設定 → 32 / 64px の画像）。アイコンエディタ（iconDialog.ts）と、
// ライブラリの色の一括変更（recolor.ts。SPEC §29）が同じ関数を使う。出力が食い違わないよう、ここに 1 つだけ置く。
// DOM（canvas）は使うが、画面の部品は持たない。ここから静的に読むのは ./process だけにする
// （ペイントの部品を静的に読むと、起動時に読む量が増える。動的 import の塊に入れているものを、静的にも読むことになる）。

import type { CanvasSize } from './paint/doc';
import {
  adjustBrightness, fitRect, keyOutColor, monochrome, opaqueBounds, parseHex, replaceColor, shapeMask, sharpen, type Rgb,
} from './process';

/** 出力を作るのに要る元画像（描画元と大きさ）。 */
export interface RenderSource {
  /** 描画元。SVG は出力サイズに合わせて描き直すため、元の画像をそのまま持つ。 */
  image: HTMLImageElement | ImageBitmap;
  isSvg: boolean;
  width: number;
  height: number;
}

export type Badge = 'none' | 'dot' | 'plus' | 'check' | 'exclaim';

export interface IconOptions {
  size: 32 | 64;
  padding: number;
  trim: boolean;
  crop: { x: number; y: number; width: number; height: number } | null;
  transparent: boolean;
  key: Rgb;
  tolerance: number;
  mono: boolean;
  monoColor: string;
  replace: boolean;
  replaceFrom: string;
  replaceTo: string;
  brightness: number;
  shape: 'none' | 'rounded' | 'circle';
  radius: number;
  badge: Badge;
  badgeColor: string;
  sharpen: number;
  /** 元画像が、ペイント画面で描いた絵であることの印（SPEC §25.3）。なければ普通の画像。 */
  paint?: { v: 1; canvas: CanvasSize };
}

/** 加工の設定の初期値（アイコンエディタを開いたときの値。size は呼び出し側が決める）。 */
export function defaultIconOptions(size: 32 | 64): IconOptions {
  return {
    size,
    padding: 8,
    trim: true,
    crop: null,
    transparent: false,
    key: { r: 255, g: 255, b: 255 },
    tolerance: 12,
    mono: false,
    monoColor: '#1e7145',
    replace: false,
    replaceFrom: '#000000',
    replaceTo: '#1e7145',
    brightness: 0,
    shape: 'none',
    radius: 20,
    badge: 'none',
    badgeColor: '#c42b1c',
    sharpen: 0,
  };
}

export function rasterize(src: RenderSource, w: number, hgt: number, crop?: { x: number; y: number; width: number; height: number } | null) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(hgt));
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  if (crop) ctx.drawImage(src.image, crop.x, crop.y, crop.width, crop.height, 0, 0, c.width, c.height);
  else ctx.drawImage(src.image, 0, 0, c.width, c.height);
  return ctx.getImageData(0, 0, c.width, c.height);
}

/**
 * 加工の順番：切り抜き → 透過 → トリミング → 余白をつけて縮小 → 色 → 形 → バッジ → シャープ。
 * 色と形は出力サイズで処理するので、縮小後の見え方がそのまま確認できる。
 */
export function process(src: RenderSource, opts: IconOptions, out: HTMLCanvasElement): void {
  const area = opts.crop ?? { x: 0, y: 0, width: src.width, height: src.height };
  // SVG は出力の4倍の解像度で描き直すので、どのサイズでも線が綺麗に出る
  const scale = src.isSvg ? (opts.size * 4) / Math.max(area.width, area.height) : 1;
  const px = rasterize(src, area.width * scale, area.height * scale, opts.crop && !src.isSvg ? opts.crop : null);
  if (src.isSvg && opts.crop) {
    // SVG の切り抜きは、描き直した画像の上で行う
    const full = rasterize(src, src.width * scale, src.height * scale);
    const tmp = document.createElement('canvas');
    tmp.width = full.width;
    tmp.height = full.height;
    tmp.getContext('2d')!.putImageData(full, 0, 0);
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    ctx.canvas.width = px.width;
    ctx.canvas.height = px.height;
    ctx.drawImage(tmp, opts.crop.x * scale, opts.crop.y * scale, opts.crop.width * scale, opts.crop.height * scale, 0, 0, px.width, px.height);
    px.data.set(ctx.getImageData(0, 0, px.width, px.height).data);
  }
  if (opts.transparent) keyOutColor(px, opts.key, opts.tolerance);
  const bounds = (opts.trim ? opaqueBounds(px) : null) ?? { x: 0, y: 0, width: px.width, height: px.height };

  const tmp = document.createElement('canvas');
  tmp.width = px.width;
  tmp.height = px.height;
  tmp.getContext('2d')!.putImageData(px, 0, 0);

  // 大きく縮めるときは半分ずつ縮めて、細い線が消えないようにする
  let step: HTMLCanvasElement = cropTo(tmp, bounds);
  const fit = fitRect(step.width, step.height, opts.size, opts.padding);
  while (step.width / 2 >= fit.width && step.height / 2 >= fit.height) {
    const half = document.createElement('canvas');
    half.width = Math.ceil(step.width / 2);
    half.height = Math.ceil(step.height / 2);
    const hc = half.getContext('2d')!;
    hc.imageSmoothingQuality = 'high';
    hc.drawImage(step, 0, 0, half.width, half.height);
    step = half;
  }
  out.width = opts.size;
  out.height = opts.size;
  const ctx = out.getContext('2d', { willReadFrequently: true })!;
  ctx.clearRect(0, 0, opts.size, opts.size);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(step, fit.x, fit.y, fit.width, fit.height);

  const result = ctx.getImageData(0, 0, opts.size, opts.size);
  if (opts.mono) monochrome(result, parseHex(opts.monoColor));
  if (opts.replace) replaceColor(result, parseHex(opts.replaceFrom), parseHex(opts.replaceTo), 25);
  adjustBrightness(result, opts.brightness);
  shapeMask(result, opts.shape, opts.radius);
  ctx.putImageData(result, 0, 0);
  drawBadge(ctx, opts);
  if (opts.sharpen > 0) {
    const s = ctx.getImageData(0, 0, opts.size, opts.size);
    sharpen(s, opts.sharpen);
    ctx.putImageData(s, 0, 0);
  }
}

/** 右下に小さな印を重ねる。 */
function drawBadge(ctx: CanvasRenderingContext2D, opts: IconOptions): void {
  if (opts.badge === 'none') return;
  const size = opts.size;
  const r = size * 0.22;
  const cx = size - r - size * 0.02;
  const cy = size - r - size * 0.02;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r + size * 0.04, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = opts.badgeColor;
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(1.5, size * 0.06);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const g = r * 0.5;
  ctx.beginPath();
  if (opts.badge === 'plus') {
    ctx.moveTo(cx - g, cy);
    ctx.lineTo(cx + g, cy);
    ctx.moveTo(cx, cy - g);
    ctx.lineTo(cx, cy + g);
  } else if (opts.badge === 'check') {
    ctx.moveTo(cx - g, cy);
    ctx.lineTo(cx - g * 0.2, cy + g * 0.7);
    ctx.lineTo(cx + g, cy - g * 0.6);
  } else if (opts.badge === 'exclaim') {
    ctx.moveTo(cx, cy - g);
    ctx.lineTo(cx, cy + g * 0.2);
    ctx.moveTo(cx, cy + g * 0.75);
    ctx.lineTo(cx, cy + g * 0.8);
  }
  ctx.stroke();
  ctx.restore();
}

function cropTo(c: HTMLCanvasElement, r: { x: number; y: number; width: number; height: number }): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = r.width;
  out.height = r.height;
  out.getContext('2d')!.drawImage(c, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
  return out;
}
