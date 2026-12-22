// 設定済み（ブックに埋め込み済み）の画像を、ペイント画面で直接描き直す（SPEC §25.15）。ペイント画面と同じ塊に入る（起動時に読まない）。
// 元画像と設定（ImageEntry.edit）は、ブックを開き直すと無いので、いつも「いまの PNG」を下絵にする。
// 保存は同じ画像 id の上書き、または別の名前（新しい画像）にして、選んだ要素だけを付け替える。どちらも 1 つの履歴にする。

import { app } from '../../app';
import { invoke } from '../../bridge';
import { notify } from '../../clipboard';
import { ask } from '../../dialogs/modal';
import { h } from '../../dom';
import { t } from '../../i18n';
import { allElements, elementAt, pathOf, samePath, setAttr, type Path } from '../../model';
import { ID_PATTERN } from '../../schema';
import type { ImageEntry } from '../../store';
import type { CanvasSize } from './doc';
import { readPaintMeta } from './doc';
import { readLayers, type ChunkLayers } from './layerChunk';
import { samePixelBytes } from './layers';
import { createPixels, equalPixels, setPixel, type Pixels } from './pixels';
import { layersNotWrittenNotice, paintSourceBytes } from './paintSource';
import { decodePng, encodePng } from './png';
import { openPaintDialog } from './paintDialog';
import { resizeSquare, type ResizeMode } from './transform';

const CANVASES: readonly CanvasSize[] = [16, 32, 64];

/** 画像の一辺に最も近いキャンバス（対数で比べる。24 は 16 と 32 の中間より 32 に近い、など）。 */
export function nearestCanvas(side: number): CanvasSize {
  let best: CanvasSize = 32;
  let bestD = Infinity;
  for (const c of CANVASES) {
    const d = Math.abs(Math.log(c / side));
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

export interface FittedPicture {
  pixels: Pixels;
  canvas: CanvasSize;
  /** 元の大きさ。 */
  from: { width: number; height: number };
  /** 拡大縮小をしたか（キャンバスの大きさに合わせて、画素を作り直した）。 */
  resized: boolean;
  /** 正方形でないために、透明の余白を足したか（拡大縮小はしない）。 */
  padded: boolean;
  mode: ResizeMode | null;
}

/**
 * 画像をキャンバス（16／32／64）に合わせる。
 * - 一辺が 16／32／64 の正方形なら、そのまま（変えない）。
 * - 正方形でなければ、縦横の比を保って、透明の余白で正方形にする（中央）。長い辺が 16／32／64 なら、拡大縮小はしない（余白を足すだけ）。
 * - 大きさが違えば、最も近いキャンバスへ。整数倍に拡大するときは最近傍（ドットを保つ）、それ以外はなめらか（面積平均・双一次）。透明は保つ。
 */
export function fitToCanvas(px: Pixels): FittedPicture {
  const side = Math.max(px.width, px.height);
  let square = px;
  if (px.width !== px.height) {
    square = createPixels(side, side);
    const ox = Math.floor((side - px.width) / 2);
    const oy = Math.floor((side - px.height) / 2);
    for (let y = 0; y < px.height; y++) {
      for (let x = 0; x < px.width; x++) {
        const i = (y * px.width + x) * 4;
        setPixel(square, ox + x, oy + y, { r: px.data[i]!, g: px.data[i + 1]!, b: px.data[i + 2]!, a: px.data[i + 3]! });
      }
    }
  }
  const from = { width: px.width, height: px.height };
  const padded = px.width !== px.height;
  // 長い辺がすでに 16／32／64 なら、拡大縮小はしない（正方形でなければ、余白を足すだけ）
  if ((CANVASES as readonly number[]).includes(side)) {
    return { pixels: square, canvas: side as CanvasSize, from, resized: false, padded, mode: null };
  }
  const canvas = nearestCanvas(side);
  const mode: ResizeMode = canvas > side && canvas % side === 0 ? 'nearest' : 'smooth';
  return { pixels: resizeSquare(square, canvas, mode), canvas, from, resized: true, padded, mode };
}

/** 一辺の表示（正方形なら「24」、そうでなければ「24 × 16」）。 */
export function sizeText(w: { width: number; height: number }): string {
  return w.width === w.height ? String(w.width) : `${w.width} × ${w.height}`;
}

function bytesToDataUrl(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/png;base64,${btoa(s)}`;
}

/** data URL（PNG など）を画素にする。encodePng が書いた PNG は直接読み、そのほかは canvas で読む。 */
export async function dataUrlToPixels(url: string): Promise<Pixels> {
  const b64 = url.slice(url.indexOf(',') + 1);
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const direct = decodePng(bytes);
  if (direct) return direct;
  const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  const d = ctx.getImageData(0, 0, c.width, c.height);
  return { data: new Uint8ClampedArray(d.data), width: d.width, height: d.height };
}

/**
 * 描いた絵から、ブックに入れる画像（キャンバスの大きさの PNG）と、あとから加工し直せる元画像・設定を作る。
 * layers（2 枚以上のレイヤー。絵と同じ状態から作ったもの）があれば、**元画像（edit.source）にだけ** saSH チャンクを書く。ブックの画像（dataUrl）には入れない。
 * 合成が絵と合わない・大きさの上限を超えるときは書かない（layersWritten が false）。
 */
export function buildEntryWithLayers(id: string, pixels: Pixels, canvas: CanvasSize, layers: ChunkLayers | null): { entry: ImageEntry; layersWritten: boolean } {
  const out: 32 | 64 = canvas === 64 ? 64 : 32;
  const made = paintSourceBytes(pixels, canvas, out, layers);
  const entry: ImageEntry = {
    id,
    dataUrl: bytesToDataUrl(encodePng(pixels)),
    isNew: true,
    edit: {
      source: new Blob([made.bytes], { type: 'image/png' }),
      sourceName: `${id}.png`,
      // 描いた絵に、余白・色・形・バッジを何もかけない設定（加工し直すと、描いた絵のまま開く）
      options: { size: out, padding: 0, trim: false, crop: null, transparent: false, mono: false, replace: false, brightness: 0, shape: 'none', radius: 20, badge: 'none', sharpen: 0, paint: { v: 1, canvas } },
    },
  };
  return { entry, layersWritten: made.carried !== null };
}

export function buildEntry(id: string, pixels: Pixels, canvas: CanvasSize, layers: ChunkLayers | null = null): ImageEntry {
  return buildEntryWithLayers(id, pixels, canvas, layers).entry;
}

/**
 * 埋め込み画像を再編集するときの、元のレイヤー。ブックの画像（PNG）にはレイヤーがないので、このセッションで作った元画像（edit.source）から読む。
 * 読めるのは、元画像が描いた絵（options.paint）で、チャンクが検査に通り、しかも開く絵（pic）と 1 バイトも違わないときだけ
 * （余白・形・バッジなどの仕上げが付いた出力と違う絵なら、レイヤーは使わない：見える絵と合わないものを、レイヤーとして戻さない）。
 */
/** Blob のバイト列（arrayBuffer のない環境では FileReader で読む）。 */
export function blobBytes(blob: Blob): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer().then((b) => new Uint8Array(b));
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(new Uint8Array(fr.result as ArrayBuffer));
    fr.onerror = () => reject(fr.error);
    fr.readAsArrayBuffer(blob);
  });
}

export async function layersOfEntry(entry: ImageEntry, pic: FittedPicture): Promise<ChunkLayers | undefined> {
  const edit = entry.edit;
  if (!edit || pic.resized || pic.padded) return undefined;
  try {
    const bytes = await blobBytes(edit.source);
    const dec = decodePng(bytes);
    const meta = dec ? readPaintMeta(edit.options, dec.width, dec.height) : null;
    if (!meta || meta.canvas !== pic.canvas) return undefined;
    const r = readLayers(bytes, meta.canvas);
    return r.kind === 'layers' && samePixelBytes(r.flat, pic.pixels) ? r.value : undefined;
  } catch {
    return undefined;
  }
}

/** その画像（id）を image 属性で使っている要素の数。 */
export function usageCount(doc: Document, id: string): number {
  return allElements(doc).filter((e) => e.getAttribute('image') === id).length;
}

/** 画像の id として使える、まだ無い名前（id、id_2、id_3 …）。 */
export function freeImageName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}_${n}`)) return `${base}_${n}`;
}

let open = false;

/** ペイント画面を開く。onDone が false を返すと、画面は閉じずに残る（確認で「戻る」を選んだとき）。 */
function openPaint(opts: { pixels: Pixels; canvas: CanvasSize; layers?: ChunkLayers; name: string; title?: string; onDone: (px: Pixels, canvas: CanvasSize, layers: ChunkLayers | null, untouched: boolean) => Promise<boolean> }): void {
  open = true;
  openPaintDialog({
    canvas: opts.canvas,
    pixels: opts.pixels,
    ...(opts.layers ? { layers: opts.layers } : {}),
    // 埋め込み画像の編集では、保存するのはキャンバスと同じ大きさの PNG なので、「出力」の大きさは出さない
    name: opts.name,
    ...(opts.title ? { title: opts.title } : {}),
    onDone: (r) => opts.onDone(r.pixels, r.canvas, r.layers, r.untouched),
    onClose: () => {
      open = false;
    },
  });
}

/** ペイントの題に出す名前。入口の要素、なければこの画像を使う唯一の要素のラベル。決められなければ画像の id。 */
function shownTitle(doc: Document, id: string, target: Path | null): string {
  const el = target ? elementAt(doc, target) : null;
  if (el?.getAttribute('image') === id) return el.getAttribute('label') || id;
  const users = [...doc.getElementsByTagName('*')].filter((e) => e.getAttribute('image') === id);
  return (users.length === 1 && users[0]!.getAttribute('label')) || id;
}

/** 大きさや形が変わるときの確認。続けてよければ true。 */
async function confirmResize(fit: FittedPicture, what: string): Promise<boolean> {
  if (!fit.resized && !fit.padded) return true;
  let title: string;
  let msg: string;
  if (!fit.resized) {
    // 拡大縮小はなく、透明の余白を足して正方形にするだけ
    title = t('形が変わります（元 {from} px → {to} × {to} px）', { from: sizeText(fit.from), to: fit.canvas });
    msg = t('{what}は正方形ではないので、透明の余白で正方形にして開きます。絵の大きさは変わりません。', { what });
  } else {
    title = t('サイズが変わります（元 {from} px → {to} px）', { from: sizeText(fit.from), to: fit.canvas });
    msg = fit.mode === 'nearest'
      ? t('{what}は、最も近い {to} × {to} のキャンバスに合わせて、整数倍に拡大して開きます（ドットは保たれます）。透明な部分はそのままです。', { what, to: fit.canvas })
      : t('{what}は、最も近い {to} × {to} のキャンバスに、なめらかに合わせて開きます。細かい部分はにじむことがあります。透明な部分はそのままです。', { what, to: fit.canvas });
  }
  const a = await ask(title, msg, [
    { value: 'ok', label: t('続ける'), primary: true },
    { value: 'cancel', label: t('キャンセル') },
  ]);
  return a === 'ok';
}

/** 構文エラー中は、画像の追加・付け替えを断られる。描いた絵を捨てないよう、先に断って理由を出す。断ったら true。 */
function refusedBySyntaxError(): boolean {
  if (!app.store?.syncError) return false;
  notify({ kind: 'warning', message: t('XML に構文エラーがあるため、アイコンを保存できません。先に XML エディタでエラーを直してください') });
  return true;
}

/**
 * 埋め込み画像（id）を描いて編集する。target は、編集の入口の要素（なければ画像の一覧から）。
 * 完了すると、同じ id を上書きする。使っている要素が 2 つ以上あるときは、数を見せて、上書きか別の名前かを選ばせる。
 */
export async function editEmbeddedImage(id: string, target: Path | null): Promise<void> {
  const store = app.store;
  if (!store || open) return;
  if (refusedBySyntaxError()) return;
  const entry = store.images.get(id);
  if (!entry) {
    notify({ kind: 'warning', message: t('画像「{id}」がブックに見つかりません', { id }) });
    return;
  }
  let fit: FittedPicture;
  try {
    fit = fitToCanvas(await dataUrlToPixels(entry.dataUrl));
  } catch {
    notify({ kind: 'error', message: t('画像「{id}」を読み込めませんでした', { id }) });
    return;
  }
  if (!(await confirmResize(fit, t('この画像（{id}）', { id })))) return;
  const layers = await layersOfEntry(entry, fit);

  openPaint({
    pixels: fit.pixels,
    canvas: fit.canvas,
    ...(layers ? { layers } : {}),
    name: id,
    title: shownTitle(store.doc, id, target),
    onDone: async (px, canvas, doneLayers, untouched) => {
      const live = app.store;
      if (!live) return true;
      // 構文エラー中は、上書きも付け替えも断られる。画面を残して理由を出す（使用数を古い文書から数えて少なく見積もることもなくなる）
      if (refusedBySyntaxError()) return false;
      // 何も描いていない（サイズ合わせも余白もない）なら、画像を作り直さず、履歴も増やさない
      if (!fit.resized && !fit.padded && canvas === fit.canvas && equalPixels(px, fit.pixels) && untouched) {
        notify({ kind: 'info', message: t('変更がないので、画像は変えませんでした') });
        return true;
      }
      const users = usageCount(live.doc, id);
      const targetEl = target ? elementAt(live.doc, target) : null;
      // 入口の要素がこの画像を使っていなければ（付け替えた後など）、その要素は対象にしない
      const attachTo = targetEl && targetEl.getAttribute('image') === id ? target : null;
      let mode: 'overwrite' | 'copy' = 'overwrite';
      let newId = id;
      if (users >= 2) {
        const taken = new Set(live.images.keys());
        const nameInput = h('input', { type: 'text', value: freeImageName(`${id}_2`, taken), 'aria-label': t('新しい画像の名前'), spellcheck: false }) as HTMLInputElement;
        for (;;) {
          const a = await ask<'overwrite' | 'copy' | 'cancel'>(
            t('この画像は {n} 個の要素が使っています。すべて変わります', { n: users }),
            attachTo
              ? t('上書きすると、この画像を使っている {n} 個の要素すべてのアイコンが変わります。選んでいる要素だけを変えたいときは、別の名前で保存してください。', { n: users })
              : t('上書きすると、この画像を使っている {n} 個の要素すべてのアイコンが変わります。別の名前で保存すると、新しい画像として足します。', { n: users }),
            [
              { value: 'overwrite', label: t('上書き（{n} 個すべて）', { n: users }), danger: true },
              { value: 'copy', label: t('別の名前で保存（新しい画像として）') },
              { value: 'cancel', label: t('戻る'), primary: true },
            ],
            { detail: h('label', { class: 'field' }, t('別の名前で保存するときの名前'), nameInput) },
          );
          if (a === null || a === 'cancel') return false;
          if (a === 'overwrite') break;
          const name = nameInput.value.trim();
          if (!ID_PATTERN.test(name) || taken.has(name)) {
            notify({ kind: 'warning', message: taken.has(name) ? t('その名前の画像はすでにあります') : t('画像の名前は、英数字・日本語・_ . - で、先頭は文字か _ にしてください') });
            continue;
          }
          mode = 'copy';
          newId = name;
          break;
        }
      }
      const built = buildEntryWithLayers(newId, px, canvas, doneLayers);
      const done = built.entry;
      if (doneLayers && !built.layersWritten) notify({ kind: 'info', message: layersNotWrittenNotice() });
      if (mode === 'overwrite') {
        // 同じ id の上書き（1 つの履歴）。元に戻すと、前の絵に戻る
        live.addImage(done, t('画像「{id}」を描き直す', { id }));
      } else if (attachTo) {
        const ok = live.addImageAndApply(done, (doc) => {
          const el = elementAt(doc, attachTo);
          if (!el) return undefined;
          setAttr(el, 'imageMso', null);
          setAttr(el, 'getImage', null);
          setAttr(el, 'image', newId);
          return samePath(live.selection, attachTo) ? pathOf(el) : undefined;
        }, t('画像「{id}」を別の名前で保存', { id: newId }));
        // 断られたときは、描いた絵を捨てないよう画面を残す
        if (!ok) return false;
      } else {
        live.addImage(done, t('画像「{id}」を別の名前で保存', { id: newId }));
      }
      return true;
    },
  });
}

/**
 * 組み込みアイコン（imageMso）を、画像として取り込んで編集する（Excel がある PC のみ）。
 * 完了すると、新しい埋め込み画像を作り、その要素の imageMso を image に付け替える（1 つの履歴）。
 */
export async function importMsoAndEdit(name: string, target: Path): Promise<void> {
  const store = app.store;
  if (!store || open) return;
  if (refusedBySyntaxError()) return;
  const r = await invoke('excel.imageMso', { names: [name], size: 128 });
  const b64 = r[name];
  if (!b64) {
    notify({ kind: 'warning', message: t('{name} を取り出せませんでした', { name }) });
    return;
  }
  const fit = fitToCanvas(await dataUrlToPixels(`data:image/png;base64,${b64}`));
  if (!(await confirmResize(fit, t('組み込みアイコン {name}', { name })))) return;
  openPaint({
    pixels: fit.pixels,
    canvas: fit.canvas,
    title: elementAt(store.doc, target)?.getAttribute('label') || undefined,
    name,
    onDone: async (px, canvas, doneLayers) => {
      const live = app.store;
      if (!live) return true;
      if (refusedBySyntaxError()) return false;
      const ascii = name.match(/[A-Za-z0-9]+/g)?.join('_') ?? 'mso';
      const id = freeImageName(`img_${ascii}`, new Set(live.images.keys()));
      const built = buildEntryWithLayers(id, px, canvas, doneLayers);
      if (doneLayers && !built.layersWritten) notify({ kind: 'info', message: layersNotWrittenNotice() });
      const ok = live.addImageAndApply(built.entry, (doc) => {
        const el = elementAt(doc, target);
        if (!el) return undefined;
        setAttr(el, 'imageMso', null);
        setAttr(el, 'getImage', null);
        setAttr(el, 'image', id);
        return samePath(live.selection, target) ? pathOf(el) : undefined;
      }, t('{name} を画像にして編集', { name }));
      // 断られたとき（XML の構文エラー中など）は、描いた絵を捨てないよう画面を残す
      return ok;
    },
  });
}
