// スタンプの元になる絵（アイコン集の SVG・ライブラリの PNG）を、高い解像度の画素にする（canvas。SPEC §28.2）。
// 一度だけ描いて、そのあとの縮小・回転・色は、すべて placed.ts の純粋な関数で行う。

import { t } from '../../i18n';
import { createPixels, type Pixels } from './pixels';
import { STAMP_ART_MAX } from './placed';

/** 選んだスタンプの元（アイコン集の SVG か、ライブラリの PNG）。 */
export interface StampPick {
  blob: Blob;
  /** スタンプの名前（読み上げ・履歴に出す）。 */
  name: string;
  source: 'icons' | 'library';
}

/**
 * 絵にする。SVG は、長い辺が STAMP_ART_MAX（128px）になる大きさで描く。PNG（ライブラリ・64px 以下）は、整数倍に拡大して、ドットを保つ
 * （128 より大きい PNG は、縮める）。縦横が違うときは、正方形の中央に置く（スタンプの枠は正方形のため）。
 */
export async function loadStampArt(blob: Blob): Promise<Pixels> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch {
      throw new Error(t('絵を読み込めませんでした'));
    }
    const isSvg = /svg/i.test(blob.type);
    const nw = img.naturalWidth || 1;
    const nh = img.naturalHeight || 1;
    let w: number;
    let h: number;
    let smooth = true;
    if (isSvg) {
      const k = STAMP_ART_MAX / Math.max(nw, nh);
      w = Math.max(1, Math.round(nw * k));
      h = Math.max(1, Math.round(nh * k));
    } else if (Math.max(nw, nh) <= STAMP_ART_MAX) {
      const k = Math.floor(STAMP_ART_MAX / Math.max(nw, nh));
      w = nw * k;
      h = nh * k;
      smooth = false;
    } else {
      const k = STAMP_ART_MAX / Math.max(nw, nh);
      w = Math.max(1, Math.round(nw * k));
      h = Math.max(1, Math.round(nh * k));
    }
    const side = Math.max(w, h);
    const c = document.createElement('canvas');
    c.width = side;
    c.height = side;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return createPixels(side, side);
    ctx.imageSmoothingEnabled = smooth;
    ctx.drawImage(img, Math.floor((side - w) / 2), Math.floor((side - h) / 2), w, h);
    const d = ctx.getImageData(0, 0, side, side);
    return { data: new Uint8ClampedArray(d.data), width: side, height: side };
  } finally {
    URL.revokeObjectURL(url);
  }
}
