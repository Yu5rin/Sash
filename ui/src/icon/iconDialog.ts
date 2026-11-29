// アイコンの作成（仕様書 §6）。画像・ICO・SVG・EXE / DLL・imageMso・クリップボードから、リボン向けの透過PNGを作って設定する。
// 加工は元画像に対して毎回やり直すので、設定を変えても画質が落ちない（非破壊）。
// 作った画像には元画像と設定を持たせておき、同じセッションの間はあとから加工し直せる。

import { app } from '../app';
import { invoke } from '../bridge';
import { canOverwrite, defaultSaveMode, failureKind, isUnchanged, normalizeTags, parseTags, type Baseline, type SaveMode } from './libraryOverwrite';
import { openCatalog } from '../dialogs/catalogDialog';
import { detailToBlobs, openLibrary } from '../dialogs/libraryDialog';
import type { LibraryIconDetail, LibraryProbeDto, LibraryReplaceResult } from '../bridge';
import { ask, openModal } from '../dialogs/modal';
import { notify } from '../clipboard';
import { adjustLibraryCount, bindLibraryChoice } from '../libraryCount';
import { h } from '../dom';
import { elementAt, pathOf, samePath, setAttr, type Path } from '../model';
import { iconTargetPath } from '../iconTarget';
import { ID_PATTERN } from '../schema';
import { t as tr } from '../i18n';
import type { FluentPick } from '../fluent/fluentDialog';
import { approxIconCount, ICON_SET_NAMES } from '../fluent/fluent';
import type { ColorPalette } from '../fluent/colorPalette';
import type { CanvasSize } from './paint/doc';
import { reportRefusal, type ImageEntry, type LibraryLink } from '../store';
import {
  adjustBrightness, cornerColor, fitRect, keyOutColor, monochrome, opaqueBounds, parseHex, parseIco, pickIcoEntry,
  replaceColor, shapeMask, sharpen, squareCrop, toHex, type IcoEntry, type Rgb,
} from './process';

interface Source {
  name: string;
  blob: Blob;
  /** 描画元。SVG は出力サイズに合わせて描き直すため、元の画像をそのまま持つ。 */
  image: HTMLImageElement | ImageBitmap;
  isSvg: boolean;
  width: number;
  height: number;
  ico?: { entries: IcoEntry[]; selected: IcoEntry };
  /** 描いた絵（ペイント画面で作った元画像）。canvas は描いた絵の大きさで、元画像はその整数倍の最近傍の拡大（SPEC §25）。 */
  paint?: { canvas: CanvasSize };
}

type Badge = 'none' | 'dot' | 'plus' | 'check' | 'exclaim';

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

const ACCEPT = '.png,.jpg,.jpeg,.bmp,.gif,.webp,.svg,.ico';
const IMAGE_FILE = /\.(png|jpe?g|bmp|gif|webp|svg|ico)$/i;

function defaultOptions(): IconOptions {
  return {
    size: app.settings.iconSize,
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

export interface IconDialogOptions {
  /** 閉じたときに呼ぶ。applied は画像を設定（追加）したか。取り消したときに呼び出し元の表示を戻すのに使う。 */
  onClose?: (applied: boolean) => void;
  /** アイコン集（Fluent・Tabler）で選んだアイコンを元画像にして開く。 */
  fluent?: FluentPick;
}

/**
 * アイコン集（Fluent・Tabler）を開く。ダイアログとデータは、ここで初めて読み込む（最初の画面を重くしないため）。
 * 読み込みに失敗したら知らせて、閉じた扱いにする。
 */
export function openFluentIcons(onPick: (pick: FluentPick) => void, onClose?: (picked: boolean) => void): void {
  void import('../fluent/fluentDialog')
    .then((m) => m.openFluentPicker(onPick, { onClose }))
    .catch((e: unknown) => {
      notify({ kind: 'error', message: tr('アイコン集を読み込めませんでした：{message}', { message: e instanceof Error ? e.message : String(e) }) });
      onClose?.(false);
    });
}

/**
 * アイコンエディタを開く。target が null のときは、コントロールには設定せずに画像だけを作る（一括取り込み用）。
 * existing を渡すと、その画像の元画像と設定から加工し直す。
 */
export function openIconDialog(target: Path | null, files?: FileList | File[], existing?: ImageEntry, dialogOpts: IconDialogOptions = {}): void {
  const store = app.store;
  // 分割ボタンにはアイコンを付けられない（スキーマ違反になる）ので、中のボタンに付け替える。
  // どの入口から呼ばれても同じ結果になるよう、ここでも付け替える
  if (store && target) {
    const resolved = iconTargetPath(store.doc, target);
    // アイコンを付けられない要素（中が空の分割ボタン・tab など）には付けない。付けると、スキーマ違反の属性を作ってしまう
    if (!resolved) {
      notify({ kind: 'warning', message: tr('この要素にはアイコンを設定できません') });
      dialogOpts.onClose?.(false);
      return;
    }
    target = resolved;
  }
  const el = store && target ? elementAt(store.doc, target) : null;
  if (!store || (target && !el)) {
    dialogOpts.onClose?.(false);
    return;
  }
  // XML の構文エラー中は、コントロールに設定できない（確定で断られる）。画像を作り込んでから断られないよう、開く前に断る。
  // 一覧から開いたとき（target なし）は画像だけを作り直すので、そのまま開く
  if (target && store.syncError) {
    reportRefusal(tr('XML に構文エラーがあるため、この操作はできません。先に XML エディタでエラーを直してください'));
    dialogOpts.onClose?.(false);
    return;
  }
  let applied = false;
  /** ライブラリから選び直して開き直すときは、閉じた通知をそちらに引き継ぐ。 */
  let handedOff = false;
  // 作った object URL は閉じるときにまとめて解放する（開くたびに残り続けないように。不具合 31）
  const objectUrls: string[] = [];
  const objectUrl = (b: Blob) => {
    const u = URL.createObjectURL(b);
    objectUrls.push(u);
    return u;
  };
  /** 最後に読もうとした画像の名前（読めなかったときの案内に添える）。 */
  let lastLoadName = '';
  const reportError = (e: unknown) => {
    // ブラウザの英語の文（The source image could not be decoded. など）は見せず、ログ（app.log）へ。利用者には分かる言葉で案内する（総点検 D-6）
    void invoke('app.log', { level: 'warning', message: `画像を読み込めませんでした（${lastLoadName}）: ${e instanceof Error ? e.message : String(e)}`, stack: e instanceof Error ? e.stack : undefined }).catch(() => undefined);
    const message = lastLoadName
      ? tr('画像として読めませんでした。ファイルが壊れているか、対応していない形式です（{name}）', { name: lastLoadName })
      : tr('画像として読めませんでした。ファイルが壊れているか、対応していない形式です');
    sourceHint.textContent = message;
    notify({ kind: 'error', message });
  };

  let source: Source | null = null;
  const opts: IconOptions = { ...defaultOptions(), ...((existing?.edit?.options as Partial<IconOptions>) ?? {}) };
  let name = existing?.id ?? `img_${el?.getAttribute('id') ?? 'icon'}`;
  let dragStart: { x: number; y: number } | null = null;
  /** ペイント画面を開いている間 true。下のアイコンエディタが、貼り付けやドロップを受けて元画像を入れ替えないようにする。 */
  let paintOpen = false;
  /** このダイアログで描いた絵が、まだブックに設定（追加）されていないか。そのまま閉じると消えるので、閉じる前に確かめる。 */
  let unappliedPaint = false;

  const fileInput = h('input', { type: 'file', accept: ACCEPT, hidden: true, onchange: () => fileInput.files?.[0] && void loadFile(fileInput.files[0]).catch(reportError) });
  const folderInput = h('input', { type: 'file', hidden: true, multiple: true, webkitdirectory: true, onchange: () => folderInput.files && void bulkImport(Array.from(folderInput.files)) });
  const libraryButton = h('button', { type: 'button' }, tr('ライブラリ')) as HTMLButtonElement;
  // ライブラリが空のときは押せない（SPEC §25.17）
  bindLibraryChoice(libraryButton, tr('アイコンライブラリから選ぶ（元画像と設定があれば加工し直せます）'), () => fromLibrary());
  const sources = h(
    'div',
    { class: 'icon-sources' },
    h('button', { type: 'button', onclick: () => fileInput.click() }, tr('ファイル')),
    h('button', { type: 'button', title: tr('EXE / DLL に埋め込まれたアイコンから選ぶ'), onclick: () => void fromExecutable() }, 'EXE / DLL'),
    h('button', { type: 'button', title: tr('同梱のアイコン集（{sets}、約 {count} 個）から選ぶ。ビジネス・動物・乗り物・食べ物・文字などを、あいまいな言葉で探せます。Excel がなくても使えます', { sets: ICON_SET_NAMES, count: approxIconCount() }), onclick: () => openFluentIcons((p) => void loadFluent(p).catch(reportError)) }, tr('アイコン集')),
    app.info.excelInstalled ? h('button', { type: 'button', title: tr('組み込みアイコン（imageMso）を元にする'), onclick: () => fromImageMso() }, tr('組み込みアイコン')) : null,
    libraryButton,
    h('button', { type: 'button', title: tr('フォルダ内の画像を、今の加工設定でまとめて取り込む（コントロールには設定しません）'), onclick: () => folderInput.click() }, tr('フォルダを一括')),
    h('button', { type: 'button', class: 'icon-draw-new', title: tr('空の絵を、鉛筆や塗りつぶしで一から描きます（16 × 16 のドット絵も描けます）'), onclick: () => void newPaint().catch(reportError) }, tr('新しく描く')),
    fileInput,
    folderInput,
  );
  // 見出し「画像を選ぶ」＋ 2 列のボタン。取り込み方の補足は 1 つの文にまとめる（以前は「は」だけが 2 行目に残って折れていた。総点検 D-4）
  const drop = h('div', { class: 'icon-drop', tabIndex: 0 },
    h('h3', { class: 'icon-drop-title' }, tr('画像を選ぶ')),
    sources,
    h('p', { class: 'muted small icon-drop-hint' }, tr('ドロップ、または Ctrl+V でも取り込めます（PNG / JPG / BMP / GIF / WebP / SVG / ICO）')));
  const sourceView = h('canvas', { class: 'icon-source', title: tr('ドラッグで正方形に切り抜き、クリックで透過する色を選びます') });
  const sourceHint = h('div', { class: 'muted small' });
  const paintButton = h('button', { type: 'button', class: 'icon-paint-edit', hidden: true, title: tr('今の見た目を下絵にして、鉛筆や塗りつぶしで直します'), onclick: () => void editInPaint().catch(reportError) }, tr('描いて編集…'));
  const ribbonButton = h('button', { type: 'button', class: 'icon-ribbon-look', hidden: true, title: tr('リボンでの見え方を、Excel のリボン風の背景に、実寸（16・32 ピクセル）と、125%・150% の拡大で並べて確かめます'), onclick: () => void openRibbonLook() }, tr('リボンで確かめる…'));
  const icoList = h('div', { class: 'segmented wrap ico-sizes' });
  const exeList = h('div', { class: 'exe-icons' });
  const previews = h('div', { class: 'icon-previews' });
  const nameInput = h('input', { type: 'text', value: name, spellcheck: false });
  const nameError = h('span', { class: 'field-error' });
  const okButton = h('button', { type: 'button', class: 'primary', disabled: true, onclick: () => confirm() }, target ? tr('設定する') : tr('追加する'));
  const output = document.createElement('canvas');
  const saveToLibrary = h('input', { type: 'checkbox' });
  const libraryTags = h('input', { type: 'text', placeholder: tr('カンマ区切り（例：社内, 集計）'), spellcheck: false });

  // ---- ライブラリの上書き保存（SPEC §26.1） ----
  /** このアイコンの元になった（または保存した）ライブラリのアイコン。ライブラリから開いたときだけある。 */
  const link: LibraryLink | null = existing?.edit?.library ?? null;
  /** 保存先の状態。取れるまでは null（そのあいだ、既定は何も消さない「別のアイコン」）。 */
  let probe: LibraryProbeDto | null = null;
  let saveMode: SaveMode = 'new';
  /** 利用者が自分で選んだら、保存先の状態が分かっても既定に戻さない。 */
  let modeTouched = false;
  /** 開いたときの元画像・設定・タグ（何も変えずに［設定する］を押したとき、上書きしないための指紋）。 */
  let baseline: Baseline | null = null;
  const modeOverwrite = h('input', { type: 'radio', name: 'library-mode', value: 'overwrite', dataset: { libMode: 'overwrite' }, onchange: () => pickMode('overwrite') }) as HTMLInputElement;
  const modeNew = h('input', { type: 'radio', name: 'library-mode', value: 'new', dataset: { libMode: 'new' }, onchange: () => pickMode('new') }) as HTMLInputElement;
  const modeNote = h('p', { class: 'muted small', dataset: { libNote: '' } });
  const modeBox = h('div', { class: 'library-mode', hidden: !link, role: 'radiogroup', 'aria-label': tr('ライブラリへの保存のしかた') },
    h('label', { class: 'check' }, modeOverwrite, link ? tr('上書き保存「{name}」', { name: link.name }) : ''),
    h('label', { class: 'check' }, modeNew, tr('別のアイコンとして保存')),
    modeNote);
  if (link) libraryTags.value = link.tags.join(', ');

  function pickMode(m: SaveMode): void {
    saveMode = m;
    modeTouched = true;
    syncMode();
  }

  /** 保存のしかたの選択欄を、保存先の状態に合わせる。 */
  function syncMode(): void {
    if (!link) return;
    const can = canOverwrite(probe);
    if (!can) saveMode = 'new';
    else if (!modeTouched) saveMode = defaultSaveMode(probe);
    modeOverwrite.checked = saveMode === 'overwrite';
    modeNew.checked = saveMode === 'new';
    modeOverwrite.disabled = !can;
    modeBox.classList.toggle('off', !saveToLibrary.checked);
    modeNote.textContent = !can
      ? tr('この保存先には書き込めないため、上書きできません。別のアイコンとして保存します')
      : probe?.network
        ? tr('共有フォルダのアイコンです。上書きすると、ほかの人のライブラリでも変わります（前の版を 1 つ残します）')
        : tr('上書きすると、前の版を 1 つ残します（ライブラリの［前の版に戻す］で戻せます）');
  }
  saveToLibrary.addEventListener('change', syncMode);
  if (link) {
    syncMode();
    void invoke('library.probe').then((p) => {
      probe = p;
      syncMode();
    }).catch(() => undefined);
  }

  function captureBaseline(): void {
    if (source) baseline = { source: source.blob, options: JSON.stringify(opts), tags: normalizeTags(libraryTags.value) };
  }

  // ---- 設定の入力欄 ----

  const range = (key: 'padding' | 'tolerance' | 'brightness' | 'radius' | 'sharpen', min: number, max: number, unit = '') => {
    const label = h('span', { class: 'range-value', dataset: { optValue: key, unit } }, `${opts[key]}${unit}`);
    const input = h('input', { type: 'range', min, max, value: opts[key], dataset: { opt: key }, oninput: (e: Event) => { opts[key] = Number((e.target as HTMLInputElement).value); label.textContent = `${opts[key]}${unit}`; render(); } });
    return [input, label];
  };
  const check = (key: 'trim' | 'transparent' | 'mono' | 'replace', text: string) =>
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: opts[key], dataset: { opt: key }, onchange: (e: Event) => { opts[key] = (e.target as HTMLInputElement).checked; render(); } }), tr(text));
  // 色の入力は文字がないので、名前を付ける（読み上げとツールチップのため。総点検 D-5）
  const COLOR_NAMES = { monoColor: '単色の色', replaceFrom: '置き換える前の色', replaceTo: '置き換えた後の色', badgeColor: 'バッジの色' } as const;
  type ColorKey = 'monoColor' | 'replaceFrom' | 'replaceTo' | 'badgeColor';
  const colorInputs = new Map<ColorKey, HTMLInputElement>();
  /** ブラウザの色選びで色が変わったとき、開いているパレットの選択の印を合わせる（paletteGroup が登録する）。 */
  const colorRefresh = new Map<ColorKey, () => void>();
  const color = (key: ColorKey) => {
    const input = h('input', { type: 'color', value: opts[key], title: tr(COLOR_NAMES[key]), 'aria-label': tr(COLOR_NAMES[key]), oninput: (e: Event) => { opts[key] = (e.target as HTMLInputElement).value; colorRefresh.get(key)?.(); render(); } }) as HTMLInputElement;
    colorInputs.set(key, input);
    return input;
  };
  /** パレットで色を選んだとき、その色を使う設定がオフなら、オンにする（選んだのに何も変わらない、をなくす）。 */
  const enableFor = (key: ColorKey) => {
    if (key === 'monoColor' && !opts.mono) {
      opts.mono = true;
      const box = content.querySelector<HTMLInputElement>('input[data-opt="mono"]');
      if (box) box.checked = true;
    } else if ((key === 'replaceFrom' || key === 'replaceTo') && !opts.replace) {
      opts.replace = true;
      const box = content.querySelector<HTMLInputElement>('input[data-opt="replace"]');
      if (box) box.checked = true;
    } else if (key === 'badgeColor' && opts.badge === 'none') {
      opts.badge = 'dot';
      const sel = content.querySelector<HTMLSelectElement>('select[data-opt="badge"]');
      if (sel) sel.value = 'dot';
    }
  };
  /** 開いているパレットの閉じ方（Esc でアイコンエディタごと閉じないよう、パレットだけ閉じる。onEscape が使う）。 */
  const openPalettes: (() => boolean)[] = [];
  /**
   * 色の入力（ブラウザの色選び）に、既定の配色（パレット）を足す。色の入力の横の「▾」で、その行の下にパレット
   * （色相ごとの色・Office の標準の色・#RRGGBB の入力）を開く。同じ行の色の入力は 1 つのパレットを使い回す。
   * パレットの部品は、最初に「▾」を押したときに読み込む（アイコンエディタを開くだけの起動時の読み込みを増やさないため）。
   */
  const paletteGroup = (keys: ColorKey[]) => {
    let active = keys[0]!;
    let palette: ColorPalette | null = null;
    let loading = false;
    const panel = h('div', { class: 'icon-palette', hidden: true });
    const buttons = new Map<ColorKey, HTMLButtonElement>();
    const sync = () => buttons.forEach((b, k) => b.setAttribute('aria-expanded', String(!panel.hidden && active === k)));
    const show = () => {
      palette?.setValue(opts[active]);
      palette?.setLabel(COLOR_NAMES[active]);
    };
    const close = (): boolean => {
      if (panel.hidden) return false;
      panel.hidden = true;
      sync();
      buttons.get(active)?.focus();
      return true;
    };
    openPalettes.push(close);
    for (const k of keys) colorRefresh.set(k, () => { if (!panel.hidden && active === k) show(); });
    const open = async (key: ColorKey) => {
      active = key;
      if (!palette) {
        if (loading) return;
        loading = true;
        try {
          const { buildColorPalette } = await import('../fluent/colorPalette');
          palette = buildColorPalette({
            value: opts[active],
            label: COLOR_NAMES[active],
            onPick: (c) => {
              opts[active] = c;
              const input = colorInputs.get(active);
              if (input) input.value = c;
              enableFor(active);
              render();
            },
          });
          panel.append(palette.el);
        } catch (e) {
          reportError(e);
          return;
        } finally {
          loading = false;
        }
      }
      show();
      panel.hidden = false;
      sync();
    };
    const field = (key: ColorKey): HTMLElement[] => {
      const toggle = h('button', {
        type: 'button', class: 'small icon-palette-toggle', title: tr('パレットから選ぶ'), 'aria-label': tr('{name}：{action}', { name: tr(COLOR_NAMES[key]), action: tr('パレットから選ぶ') }), 'aria-expanded': 'false',
        onclick: () => {
          if (!panel.hidden && active === key) close();
          else void open(key);
        },
      }, '▾') as HTMLButtonElement;
      buttons.set(key, toggle);
      return [color(key), toggle];
    };
    return { field, panel };
  };
  const monoPalette = paletteGroup(['monoColor']);
  const replacePalette = paletteGroup(['replaceFrom', 'replaceTo']);
  const badgePalette = paletteGroup(['badgeColor']);
  const select = <K extends 'size' | 'shape' | 'badge'>(key: K, options: [string, string][]) =>
    h('select', { dataset: { opt: key }, onchange: (e: Event) => { const v = (e.target as HTMLSelectElement).value; (opts as unknown as Record<string, unknown>)[key] = key === 'size' ? Number(v) : v; if (key === 'size' && source?.ico) selectIco(pickIcoEntry(source.ico.entries, opts.size)); else if (key === 'size' && source?.paint) void rebuildPaintSource().catch(reportError); else render(); } },
      options.map(([v, t]) => h('option', { value: v, selected: String(opts[key]) === v }, tr(t))));
  const keySwatch = h('span', { class: 'swatch' });
  const cropReset = h('button', { type: 'button', class: 'small', onclick: () => { opts.crop = null; render(); } }, tr('切り抜きを解除'));

  // 枠の上に見出しが乗る形（fieldset）をやめ、ほかの画面と同じ「見出し＋区切り線」にする（総点検 D-4）
  const section = (title: string, ...rows: HTMLElement[]) => h('section', { class: 'icon-opt-section' }, h('h4', null, tr(title)), ...rows);
  const row = (label: string, ...ctl: (HTMLElement | HTMLElement[] | null)[]) => h('label', null, h('span', { class: 'opt-label' }, tr(label)), ...ctl.flat().filter((x): x is HTMLElement => x !== null));

  const controls = h(
    'div',
    { class: 'icon-options' },
    section('サイズと余白',
      row('出力サイズ', select('size', [['32', '32 × 32'], ['64', '64 × 64（高 DPI）']])),
      row('余白', ...range('padding', 0, 30, '%')),
      check('trim', '余白を自動でカットしてから収める'),
      h('div', { class: 'inline' }, cropReset)),
    section('背景の透過',
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: opts.transparent, dataset: { opt: 'transparent' }, onchange: (e: Event) => { opts.transparent = (e.target as HTMLInputElement).checked; render(); } }), tr('背景を透過する'), keySwatch),
      row('許容値', ...range('tolerance', 0, 60))),
    section('色',
      h('div', { class: 'inline' }, check('mono', '単色にする'), ...monoPalette.field('monoColor')),
      monoPalette.panel,
      h('div', { class: 'inline' }, check('replace', '色を置き換える'), ...replacePalette.field('replaceFrom'), h('span', null, '→'), ...replacePalette.field('replaceTo')),
      replacePalette.panel,
      row('明るさ', ...range('brightness', -60, 60))),
    section('形と仕上げ',
      row('形', select('shape', [['none', 'そのまま'], ['rounded', '角丸'], ['circle', '円形']])),
      row('角丸の大きさ', ...range('radius', 5, 50, '%')),
      row('バッジ', select('badge', [['none', 'なし'], ['dot', '点'], ['plus', 'プラス'], ['check', 'チェック'], ['exclaim', '注意']]), ...badgePalette.field('badgeColor')),
      badgePalette.panel,
      row('シャープ', ...range('sharpen', 0, 100))),
    section('画像名', row('名前', nameInput), nameError),
    section('ライブラリ',
      h('label', { class: 'check' }, saveToLibrary, tr('アイコンライブラリにも保存する（別のブックで使い回せます）')),
      modeBox,
      row('タグ', libraryTags)),
  );

  // 左の列は、結果（プレビュー）を一番上に置く。設定を変える右の列から目が離れないように
  const content = h('div', { class: 'icon-editor' }, h('div', { class: 'icon-left' }, h('h3', null, tr('プレビュー（実寸）')), previews, ribbonButton, drop, sourceView, sourceHint, paintButton, icoList, exeList), h('div', { class: 'icon-right' }, controls));
  const title = target ? tr('アイコンを作る：{name}', { name: el!.getAttribute('id') ?? el!.localName }) : tr('アイコンを作る');
  const modal = openModal(title, content, {
    wide: true,
    beforeClose: async () => {
      if (!unappliedPaint || applied) return true;
      const a = await ask<'discard' | 'cancel'>(tr('描いた絵を捨てますか？'), tr('描いた絵は、［設定する］を押さないと、ブックに入りません。'), [
        { value: 'discard', label: tr('捨てる'), danger: true },
        { value: 'cancel', label: tr('戻る'), primary: true },
      ]);
      return a === 'discard';
    },
    // 開いているパレットがあれば、Esc はパレットだけ閉じる（加工中のアイコンエディタごと閉じて、加工を失わないため）
    onEscape: () => openPalettes.some((close) => close()),
    footer: [h('button', { type: 'button', onclick: () => modal.close() }, tr('キャンセル')), okButton],
    onClose: () => {
      document.removeEventListener('paste', onPaste);
      for (const u of objectUrls) URL.revokeObjectURL(u);
      if (!handedOff) dialogOpts.onClose?.(applied);
    },
  });

  updateEnabled();

  // ---- 入力 ----

  const onPaste = (e: ClipboardEvent) => {
    // ペイント画面を開いている間の貼り付けは、ペイント画面が受ける（ここで受けると、元画像が入れ替わってしまう）
    if (paintOpen) return;
    const file = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith('image/'));
    if (file) {
      e.preventDefault();
      void loadFile(file).catch(reportError);
    }
  };
  document.addEventListener('paste', onPaste);
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    if (paintOpen) return;
    const list = Array.from(e.dataTransfer?.files ?? []);
    if (list.length > 1) void bulkImport(list).catch(reportError);
    else if (list[0]) void loadFile(list[0]).catch(reportError);
  });
  nameInput.addEventListener('input', () => {
    name = nameInput.value.trim();
    validateName();
  });

  // 元画像の上：ドラッグで正方形に切り抜き、クリックで透過する色を選ぶ
  const toSource = (e: MouseEvent) => {
    const r = sourceView.getBoundingClientRect();
    const scale = source ? source.width / sourceView.width : 1;
    return { x: ((e.clientX - r.left) / r.width) * sourceView.width * scale, y: ((e.clientY - r.top) / r.height) * sourceView.height * scale, vx: ((e.clientX - r.left) / r.width) * sourceView.width, vy: ((e.clientY - r.top) / r.height) * sourceView.height };
  };
  sourceView.addEventListener('mousedown', (e) => {
    if (!source) return;
    dragStart = toSource(e);
  });
  sourceView.addEventListener('mouseup', (e) => {
    if (!source || !dragStart) return;
    const end = toSource(e);
    const crop = squareCrop(dragStart.x, dragStart.y, end.x, end.y, source.width, source.height);
    if (crop && crop.width > source.width * 0.03) {
      opts.crop = crop;
    } else {
      const [rr, g, b] = sourceView.getContext('2d')!.getImageData(Math.floor(end.vx), Math.floor(end.vy), 1, 1).data;
      opts.key = { r: rr!, g: g!, b: b! };
      opts.transparent = true;
      controls.querySelector<HTMLInputElement>('[data-opt="transparent"]')!.checked = true;
    }
    dragStart = null;
    render();
  });

  function validateName(): boolean {
    const valid = ID_PATTERN.test(name);
    let err = valid ? '' : tr('英字か _ で始め、英数字と _ . - だけを使ってください');
    if (valid && store!.images.has(name) && name !== existing?.id && name !== el?.getAttribute('image')) err = tr('同じ名前の画像があります（上書きします）');
    nameError.textContent = err;
    okButton.disabled = !source || !valid;
    return valid;
  }

  async function loadBlob(blob: Blob, fileName: string, keepCrop = false): Promise<void> {
    lastLoadName = fileName;
    const buf = await blob.arrayBuffer();
    const isIco = /\.ico$/i.test(fileName) || blob.type === 'image/x-icon' || blob.type === 'image/vnd.microsoft.icon';
    const entries = isIco ? parseIco(buf) : null;
    if (entries) {
      const selected = pickIcoEntry(entries, opts.size);
      source = { name: fileName, blob, image: await createImageBitmap(selected.blob), isSvg: false, width: selected.width, height: selected.height, ico: { entries, selected } };
    } else if (blob.type === 'image/svg+xml' || /\.svg$/i.test(fileName)) {
      const img = await loadImage(objectUrl(new Blob([buf], { type: 'image/svg+xml' })));
      source = { name: fileName, blob, image: img, isSvg: true, width: img.naturalWidth || 256, height: img.naturalHeight || 256 };
    } else {
      // GIF は最初のフレームが使われる
      const bmp = await createImageBitmap(new Blob([buf], { type: blob.type || 'image/png' }));
      source = { name: fileName, blob, image: bmp, isSvg: false, width: bmp.width, height: bmp.height };
    }
    if (!keepCrop) {
      opts.crop = null;
      // 新しく読み込んだ画像は、描いた絵ではない（前の元画像の印を残さない）
      delete opts.paint;
      unappliedPaint = false;
      // 背景色は四隅から推定しておく（透過を有効にしたときの初期値）
      opts.key = cornerColor(rasterize(source, Math.min(source.width, 256), Math.min(source.height, 256)));
    } else if (opts.paint !== undefined) {
      await checkPaintSource();
    }
    drop.classList.add('loaded');
    exeList.replaceChildren();
    renderIcoList();
    render();
  }

  async function loadFile(file: File): Promise<void> {
    await loadBlob(file, file.name);
  }

  /**
   * アイコン集のアイコンを元にする。余白の自動カットを切り、余白を 0 にする。
   * Fluent・Tabler のアイコンは 24px の枠の中で余白まで含めて形をそろえてあるので、そのまま使うと
   * 並べたボタンのアイコンの大きさがそろう（カットすると、小さな形ほど大きく引き伸ばされてしまう）。
   */
  async function loadFluent(pick: FluentPick): Promise<void> {
    opts.trim = false;
    opts.padding = 0;
    syncControls();
    await loadBlob(pick.blob, pick.fileName);
  }

  /** 設定をコードで変えたときに、入力欄の表示を合わせる（すべての設定欄と、色の入力）。 */
  function syncControls(): void {
    for (const el of Array.from(controls.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-opt]'))) {
      const key = el.dataset['opt'] as keyof IconOptions;
      const value = opts[key];
      if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = value === true;
      else el.value = String(value);
      const label = controls.querySelector<HTMLElement>(`[data-opt-value="${key}"]`);
      if (label) label.textContent = `${String(value)}${label.dataset['unit'] ?? ''}`;
    }
    for (const [key, input] of colorInputs) input.value = opts[key];
    for (const refresh of colorRefresh.values()) refresh();
  }

  // ---- 描いて編集（ペイント画面。SPEC §25） ----

  /** 元画像の画素を読む（描いた絵の復元用）。 */
  async function readSourcePixels(src: Source): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
    // Sash が書いた PNG は、画素をそのまま読む（canvas を通すと、半透明の画素が乗算済みアルファで丸められてずれる）
    const { decodePng } = await import('./paint/png');
    const exact = decodePng(new Uint8Array(await src.blob.arrayBuffer()));
    if (exact) return exact;
    const c = document.createElement('canvas');
    c.width = src.width;
    c.height = src.height;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(src.image, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height);
    return { data: new Uint8ClampedArray(d.data), width: d.width, height: d.height };
  }

  /**
   * options.paint が、読み込んだ元画像と合っているか確かめる。共有フォルダの値は信用しない。
   * 合わなければ印を外して、普通の画像として扱う（もっと新しい版の形式のときは、その旨を知らせる）。
   */
  async function checkPaintSource(): Promise<void> {
    if (!source) return;
    const { readPaintMeta, isNewerPaintMeta } = await import('./paint/doc');
    const { recoverFromSource, sourceScale } = await import('./paint/transform');
    if (isNewerPaintMeta(opts)) {
      notify({ kind: 'info', message: tr('もっと新しい版の Sash で描いた絵です。見た目はそのまま使えますが、描き直しはできません') });
      delete opts.paint;
      return;
    }
    const meta = readPaintMeta(opts, source.width, source.height);
    const px = meta ? recoverFromSource(await readSourcePixels(source), meta.canvas) : null;
    if (!meta || !px) {
      delete opts.paint;
      return;
    }
    opts.paint = meta;
    source.paint = { canvas: meta.canvas };
    // 0.3.1 などで出力の大きさを変えて保存したものは、元画像の倍率が今の出力の大きさに合わない（ぼけて見える）。絵から作り直す
    if (source.width !== meta.canvas * sourceScale(meta.canvas, opts.size)) {
      source = await paintedSource(px, meta.canvas, source.name);
    }
  }

  /** 描いた絵（キャンバスの大きさ）から、出力の大きさに合わせた整数倍の元画像を作る。 */
  async function paintedSource(pixels: { data: Uint8ClampedArray; width: number; height: number }, canvas: CanvasSize, fileName: string): Promise<Source> {
    const { sourceScale, upscaleNearest } = await import('./paint/transform');
    const { encodePng } = await import('./paint/png');
    const big = upscaleNearest(pixels, sourceScale(canvas, opts.size));
    // 画素をそのまま書く PNG（canvas を通すと、半透明の画素がずれる）。canvas の toBlob は、画面が忙しいと 1 秒ほど待たされることもある
    const blob = new Blob([encodePng(big)], { type: 'image/png' });
    return { name: fileName, blob, image: await createImageBitmap(blob), isSvg: false, width: big.width, height: big.height, paint: { canvas } };
  }

  /** 出力の大きさを変えたとき、描いた絵から元画像を作り直す（拡大した元画像をさらに拡大すると、ぼけるため）。 */
  async function rebuildPaintSource(): Promise<void> {
    if (!source?.paint) return;
    const { recoverFromSource } = await import('./paint/transform');
    const px = recoverFromSource(await readSourcePixels(source), source.paint.canvas);
    if (!px) {
      render();
      return;
    }
    source = await paintedSource(px, source.paint.canvas, source.name);
    // 切り抜きの範囲は、前の元画像の画素の座標なので、元画像の大きさが変わったら外す（ICO の大きさを選び直したときと同じ）
    opts.crop = null;
    render();
  }

  /** ペイント画面で描いた絵を、アイコンエディタの新しい元画像にする。 */
  async function installPainted(pixels: { data: Uint8ClampedArray; width: number; height: number }, canvas: CanvasSize): Promise<void> {
    // すでに描いた絵だったときは、仕上げ（余白・色・形・バッジ）をそのまま残す。そうでなければ、焼き込んだ（または空の）絵に
    // 余白などをかけると描いた点がずれるので、加工は中立に戻す（描いたあとに、もう一度かけられる）
    const keepFinish = source?.paint !== undefined;
    source = await paintedSource(pixels, canvas, `${name}.png`);
    opts.paint = { v: 1, canvas };
    if (!keepFinish) {
      Object.assign(opts, { padding: 0, trim: false, crop: null, transparent: false, mono: false, replace: false, brightness: 0, shape: 'none', badge: 'none', sharpen: 0 });
    }
    drop.classList.add('loaded');
    exeList.replaceChildren();
    renderIcoList();
    syncControls();
    unappliedPaint = true;
    render();
  }

  /** リボンでの見え方（動的 import の塊）。加工のあとの出力（余白・角丸・バッジ込み）で見せる。 */
  async function openRibbonLook(): Promise<void> {
    if (!source) return;
    try {
      const m = await import('./ribbonLook');
      m.openRibbonLook({ name, label: el?.getAttribute('label') ?? undefined, canvas: output, processed: true });
    } catch (e) {
      notify({ kind: 'error', message: tr('リボンでの見え方を開けませんでした：{message}', { message: e instanceof Error ? e.message : String(e) }) });
    }
  }

  async function openPaint(canvas: CanvasSize, pixels: { data: Uint8ClampedArray; width: number; height: number } | undefined): Promise<void> {
    if (paintOpen) return;
    paintOpen = true;
    try {
      const { openPaintDialog } = await import('./paint/paintDialog');
      openPaintDialog({
        controlLabel: el?.getAttribute('label') ?? undefined,
        canvas,
        pixels,
        outputSize: opts.size,
        name,
        onDone: (r) => void installPainted(r.pixels, r.canvas).catch(reportError),
        onClose: () => {
          paintOpen = false;
        },
      });
    } catch (e) {
      paintOpen = false;
      throw e;
    }
  }

  /** ［新しく描く］：大きさを選んで、空の絵から描き始める。 */
  async function newPaint(): Promise<void> {
    if (paintOpen) return;
    const answer = await ask<'16' | '32' | '64' | 'cancel'>(tr('新しく描く'), tr('描く絵の大きさを選んでください。16 × 16 はドット絵向きで、出力の大きさに合わせて拡大されます。'), [
      { value: '16', label: '16 × 16' },
      { value: '32', label: '32 × 32', primary: opts.size === 32 },
      { value: '64', label: '64 × 64', primary: opts.size === 64 },
      { value: 'cancel', label: tr('キャンセル') },
    ]);
    if (!answer || answer === 'cancel') return;
    await openPaint(Number(answer) as CanvasSize, undefined);
  }

  let bakeNoticeShown = false;

  /** ［描いて編集…］：描いた絵ならそのまま続きを、普通の画像なら今の加工の結果を下絵にして描き始める。 */
  async function editInPaint(): Promise<void> {
    if (!source || paintOpen) return;
    if (source.paint) {
      const { recoverFromSource } = await import('./paint/transform');
      const px = recoverFromSource(await readSourcePixels(source), source.paint.canvas);
      if (px) {
        await openPaint(source.paint.canvas, px);
        return;
      }
    }
    // 今の加工の結果（余白・色・形・バッジまで）を、出力の大きさで焼き込んで下絵にする
    const canvas = opts.size as CanvasSize;
    process(source, opts, output);
    const d = output.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, canvas, canvas);
    if (!bakeNoticeShown) {
      bakeNoticeShown = true;
      notify({ kind: 'info', message: tr('今の加工の結果を下絵にします。余白や色の設定は初期化されます（描いたあとに、もう一度かけられます）') });
    }
    await openPaint(canvas, { data: new Uint8ClampedArray(d.data), width: d.width, height: d.height });
    // 描き終えて［完了］を押したときだけ、installPainted が設定を初期化する。取り消したときは、今のまま
  }

  /** EXE / DLL の埋め込みアイコンを一覧にして選ばせる（社内ツールのアイコンを流用する用途）。 */
  async function fromExecutable(): Promise<void> {
    try {
      const res = await invoke('icons.fromExecutable');
      if (!res) return;
      if (res.icons.length === 0) {
        sourceHint.textContent = tr('このファイルにはアイコンがありません');
        return;
      }
      const items = await Promise.all(
        res.icons.map(async (ic) => {
          const blob = new Blob([Uint8Array.from(atob(ic.base64), (c) => c.charCodeAt(0))], { type: 'image/x-icon' });
          const entries = parseIco(await blob.arrayBuffer());
          const thumb = entries ? objectUrl(pickIcoEntry(entries, 32).blob) : '';
          return h('button', { type: 'button', class: 'exe-icon', title: ic.name, onclick: () => void loadBlob(blob, `${res.fileName}_${ic.name}.ico`).catch(reportError) }, h('img', { src: thumb, width: 32, height: 32, alt: '' }));
        }),
      );
      exeList.replaceChildren(h('div', { class: 'muted small' }, tr('{file}：{n} 個', { file: res.fileName, n: res.icons.length })), ...items);
    } catch (e) {
      reportError(e);
    }
  }

  /** 組み込みアイコンを大きめのサイズで取り出し、加工の元にする。 */
  function fromImageMso(): void {
    openCatalog('imageMso', '', (msoName) => {
      void invoke('excel.imageMso', { names: [msoName], size: 128 })
        .then((r) => {
          const b64 = r[msoName];
          if (!b64) {
            const message = tr('{name} を取り出せませんでした', { name: msoName });
            sourceHint.textContent = message;
            notify({ kind: 'warning', message });
            return;
          }
          return loadBlob(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' }), `${msoName}.png`);
        })
        .catch(reportError);
    });
  }

  /** ライブラリのアイコンを元にする。元画像と設定があれば、それを読み込んで加工し直せる状態で開き直す。 */
  function fromLibrary(): void {
    void openLibrary((d) => {
      handedOff = true;
      modal.close();
      const { png, source } = detailToBlobs(d);
      const library: LibraryLink = { id: d.id, revision: d.revision, name: d.name, tags: [...d.tags] };
      const edit = source ? { source, sourceName: d.sourceName ?? `${d.id}.png`, options: d.options ?? {}, library } : { source: dataUrlToBlob(png), sourceName: `${d.id}.png`, options: {}, library };
      openIconDialog(target, undefined, { id: name, dataUrl: png, isNew: true, edit }, dialogOpts);
    }, (m, k) => notify({ kind: k ?? 'info', message: m }));
  }

  /** フォルダの画像を、今の設定でまとめて取り込む（仕様書 §6.3）。 */
  async function bulkImport(files: File[]): Promise<void> {
    const images = files.filter((f) => IMAGE_FILE.test(f.name));
    if (images.length === 0) {
      sourceHint.textContent = tr('取り込める画像がありません');
      return;
    }
    const entries: ImageEntry[] = [];
    const failed: string[] = [];
    const used = new Set(store!.images.keys());
    // 取り込む画像は写真などで、描いた絵ではない。今の元画像の「描いた絵」の印は付けない（付けると、描き直しで壊れた絵になる）
    const bulkOpts: IconOptions = { ...opts, crop: null };
    delete bulkOpts.paint;
    for (const f of images) {
      try {
        await loadBlob(f, f.name);
        process(source!, { ...bulkOpts, key: opts.key }, output);
        let id = `img_${f.name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_.-]/g, '_')}`;
        if (!/^[A-Za-z_]/.test(id)) id = `img_${id}`;
        let unique = id;
        for (let n = 2; used.has(unique); n++) unique = `${id}_${n}`;
        used.add(unique);
        entries.push({ id: unique, dataUrl: output.toDataURL('image/png'), isNew: true, edit: { source: f, sourceName: f.name, options: { ...bulkOpts } } });
      } catch {
        // 読めない画像は飛ばして、最後にまとめて知らせる
        failed.push(f.name);
      }
    }
    if (failed.length) notify({ kind: 'warning', message: tr('{n} 個の画像を読み込めませんでした：{list}', { n: failed.length, list: failed.slice(0, 5).join(tr('、')) + (failed.length > 5 ? '…' : '') }) });
    if (entries.length) {
      store!.addImages(entries);
      applied = true;
      modal.close();
    }
  }

  function selectIco(entry: IcoEntry): void {
    if (!source?.ico) return;
    void createImageBitmap(entry.blob)
      .then((bmp) => {
        source = { ...source!, image: bmp, width: entry.width, height: entry.height, ico: { entries: source!.ico!.entries, selected: entry } };
        opts.crop = null;
        renderIcoList();
        render();
      })
      .catch(reportError);
  }

  function renderIcoList(): void {
    icoList.replaceChildren(
      ...(source?.ico?.entries ?? []).map((en) =>
        h('button', { type: 'button', class: en === source!.ico!.selected ? 'active' : '', onclick: () => selectIco(en) }, `${en.width}px${en.bitCount ? ` ${en.bitCount}bit` : ''}`),
      ),
    );
  }

  /** 画像を読み込むまでは、右の設定を薄くして触れないようにする（読み込む前に動かしても何も起きないため）。 */
  function updateEnabled(): void {
    const on = source !== null;
    controls.classList.toggle('disabled', !on);
    controls.inert = !on;
    controls.setAttribute('aria-disabled', String(!on));
    // 切り抜きを解除は、切り抜いたときだけ使える
    cropReset.disabled = !opts.crop;
  }

  function render(): void {
    updateEnabled();
    if (!source) return;
    // SVG は拡大しても粗くならないので、小さなもの（アイコン集の 24px など）は 128px まで大きくして見せる
    // 描いた絵は小さい（16〜64px）ので、整数倍に拡大して見せる（拡大してもにじまない）
    const ratio = source.paint ? Math.max(1, Math.floor(160 / Math.max(source.width, source.height))) : source.isSvg ? Math.max(Math.min(256 / source.width, 256 / source.height, 1), Math.min(128 / source.width, 128 / source.height)) : Math.min(256 / source.width, 256 / source.height, 1);
    sourceView.width = Math.max(1, Math.round(source.width * ratio));
    sourceView.height = Math.max(1, Math.round(source.height * ratio));
    const ctx = sourceView.getContext('2d')!;
    // 描いた絵は、拡大してもドットがにじまないように見せる
    ctx.imageSmoothingEnabled = !source.paint;
    ctx.drawImage(source.image, 0, 0, sourceView.width, sourceView.height);
    if (opts.crop) {
      // 切り抜く範囲の外を暗くする
      const c = opts.crop;
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.beginPath();
      ctx.rect(0, 0, sourceView.width, sourceView.height);
      ctx.rect(c.x * ratio, c.y * ratio, c.width * ratio, c.height * ratio);
      ctx.fill('evenodd');
    }
    keySwatch.style.background = `rgb(${opts.key.r},${opts.key.g},${opts.key.b})`;
    keySwatch.title = toHex(opts.key);
    cropReset.hidden = !opts.crop;
    sourceHint.textContent = source.paint ? tr('描いた絵（{canvas} × {canvas}）', { canvas: source.paint.canvas }) : tr('{name}（{width} × {height}）', { name: source.name, width: source.width, height: source.height });
    paintButton.hidden = false;
    ribbonButton.hidden = false;

    process(source, opts, output);
    const url = output.toDataURL('image/png');
    const preview = (bg: string, px: number) => h('div', { class: `icon-preview ${bg}` }, h('img', { src: url, width: px, height: px, alt: '' }), h('span', null, px === 16 ? tr('小') : tr('大')));
    previews.replaceChildren(h('div', { class: 'icon-preview-row' }, preview('light', 16), preview('light', 32), preview('dark', 16), preview('dark', 32)));
    validateName();
  }

  function confirm(): void {
    if (!source || !validateName()) return;
    const entry: ImageEntry = { id: name, dataUrl: output.toDataURL('image/png'), isNew: true, edit: { source: source.blob, sourceName: source.name, options: { ...opts }, library: link ?? undefined } };
    if (!target) {
      store!.addImage(entry);
    } else {
      const ok = store!.addImageAndApply(entry, (doc) => {
        const t = elementAt(doc, target);
        if (!t) return undefined;
        setAttr(t, 'imageMso', null);
        setAttr(t, 'getImage', null);
        setAttr(t, 'image', name);
        // 分割ボタンを選んだまま中のボタンに設定したときは、選択を動かさない
        return samePath(store!.selection, target) ? pathOf(t) : undefined;
      });
      // 断られたとき（XML の構文エラー中など）は、作った画像を捨てないようダイアログを開いたままにする。
      // ライブラリにも保存しない（ブックには入っていないのに、入ったように見えてしまうため）
      if (!ok) return;
    }
    if (saveToLibrary.checked) {
      const src = source;
      const png = output.toDataURL('image/png').split(',')[1]!;
      const saved = { ...opts };
      const tags = parseTags(libraryTags.value);
      const unchanged = isUnchanged(baseline, { source: src.blob, options: saved, tags: libraryTags.value });
      void src.blob.arrayBuffer().then((buf) => saveToLibraryNow({ png, source: bytesToBase64(new Uint8Array(buf)), sourceName: src.name, sourceContentType: src.blob.type || 'application/octet-stream', options: saved, tags, unchanged, edit: entry.edit! }))
        .catch((e: unknown) => notify({ kind: 'error', message: tr('ライブラリに保存できませんでした：{message}', { message: e instanceof Error ? e.message : String(e) }) }));
    }
    applied = true;
    modal.close();
  }

  interface LibraryBody {
    png: string;
    source: string;
    sourceName: string;
    sourceContentType: string;
    options: unknown;
    tags: string[];
    unchanged: boolean;
    /** 画像に付けた元の情報（保存したあと、ライブラリとの対応を書き込む）。 */
    edit: NonNullable<ImageEntry['edit']>;
  }

  /** ライブラリに保存する。上書きは、衝突・書き込めない・つながらないとき、理由を示して「別のアイコンとして保存」へ誘導する。 */
  async function saveToLibraryNow(b: LibraryBody): Promise<void> {
    const body = { png: b.png, source: b.source, sourceName: b.sourceName, sourceContentType: b.sourceContentType, options: b.options };
    const saveNew = async (): Promise<void> => {
      // ライブラリのアイコンから開いたものは、画像の名前（img_…）ではなく、元のアイコンの名前で保存する
      const res = await invoke('library.save', { name: link?.name ?? name, tags: b.tags, ...body });
      adjustLibraryCount(1);
      b.edit.library = { id: res.id, revision: res.revision, name: link?.name ?? name, tags: b.tags };
    };
    if (!link || saveMode !== 'overwrite') {
      await saveNew();
      return;
    }
    if (b.unchanged) {
      notify({ kind: 'info', message: tr('ライブラリのアイコン「{name}」は変更がないため、上書きしませんでした', { name: link.name }) });
      return;
    }
    let revision = link.revision;
    for (let attempt = 0; attempt < 3; attempt++) {
      // 名前は変えない（画像の名前 img_… を送ると、共有のアイコンの名前が書き換わってしまう）。タグは変えたときだけ送る
      const res: LibraryReplaceResult = await invoke('library.replace', { id: link.id, revision, ...body, tags: normalizeTags(libraryTags.value) === (baseline?.tags ?? '') ? undefined : b.tags });
      if (res.ok) {
        link.revision = res.revision ?? link.revision;
        link.tags = b.tags;
        // 前の版への切り替えが途中で止まっているとき（Pending）は、保存は済んでいるが、前の版はまだ戻せない
        notify({ kind: res.pending ? 'info' : 'success', message: res.pending ? tr('保存は完了しました。前の版の準備を仕上げています（次に開くとき、自動で完了します）') : tr('ライブラリのアイコン「{name}」を上書きしました。前の版は、ライブラリの［前の版に戻す］で戻せます', { name: link.name }) });
        return;
      }
      const kind = failureKind(res.reason);
      const answer = await ask<'new' | 'force' | 'cancel'>(
        kind === 'conflict' ? tr('ほかで先に変更されています') : tr('上書きできませんでした'),
        kind === 'conflict'
          ? attempt === 2
            ? tr('上書きの直前に、また変更されました。ほかの人が続けて変えているようです。別のアイコンとして保存するか、あとでやり直してください。')
            : tr('ほかの人（または別の Sash）が、このアイコンを先に変えました。上書きすると、その変更が前の版へ移ります。')
          : kind === 'gone'
            ? tr('ライブラリのアイコン「{name}」が見つからないか、読めない状態です。別のアイコンとして保存できます。', { name: link.name })
            : res.reason === 'pending'
              ? tr('このアイコンは、前回の保存が途中で止まっていて、まだ回復できていません。ライブラリの一覧から開くと、回復の方法を選べます。別のアイコンとして保存もできます。')
              : res.pending
              ? tr('保存先に書き込めず、前回の保存が途中で止まったままです。次にこのアイコンを開くとき、自動で回復を試みます。別のアイコンとして保存できます。')
              : tr('保存先に書き込めませんでした（書き込み権限がない、または共有フォルダにつながりません）。別のアイコンとして保存を試せます。'),
        [
          { value: 'new', label: tr('別のアイコンとして保存'), primary: true },
          // 3 回目（また変えられた）は、［それでも上書き］を出さない（押しても、もう書かない）
          ...(kind === 'conflict' && attempt < 2 ? [{ value: 'force' as const, label: tr('それでも上書き') }] : []),
          { value: 'cancel', label: tr('保存しない') },
        ],
      );
      if (answer === 'new') {
        await saveNew();
        return;
      }
      if (answer !== 'force') return;
      // 今の中身を取り直して、その上に上書きする（前の版には、先に変えられた版が残る）
      const fresh = await invoke('library.get', { id: link.id });
      if (!fresh) {
        await saveNew();
        return;
      }
      revision = fresh.revision;
    }
  }

  // ---- 起動時の読み込み ----

  if (existing?.edit) {
    void loadBlob(existing.edit.source, existing.edit.sourceName, true).then(captureBaseline).catch(reportError);
  } else if (dialogOpts.fluent) {
    void loadFluent(dialogOpts.fluent).catch(reportError);
  } else {
    const first = files ? Array.from(files)[0] : undefined;
    if (first) void loadFile(first).catch(reportError);
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(tr('画像を読み込めませんでした')));
    img.src = url;
  });
}

function rasterize(src: Source, w: number, hgt: number, crop?: { x: number; y: number; width: number; height: number } | null) {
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
function process(src: Source, opts: IconOptions, out: HTMLCanvasElement): void {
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

function dataUrlToBlob(url: string): Blob {
  const [head, b64] = url.split(',');
  const type = /data:([^;]+)/.exec(head ?? '')?.[1] ?? 'image/png';
  return new Blob([Uint8Array.from(atob(b64 ?? ''), (c) => c.charCodeAt(0))], { type });
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** ライブラリのアイコンを、そのままコントロールに設定する。 */
export function applyLibraryIcon(requested: Path, d: LibraryIconDetail): void {
  const store = app.store;
  if (!store) return;
  // 分割ボタンには付けられないので、中のボタンに付け替える
  const target = iconTargetPath(store.doc, requested);
  if (!target) {
    notify({ kind: 'warning', message: tr('この要素にはアイコンを設定できません') });
    return;
  }
  const { png, source } = detailToBlobs(d);
  const ascii = d.name.match(/[A-Za-z0-9]+/g)?.join('_');
  const base = `img_${ascii ?? 'lib'}`;
  let id = base;
  for (let n = 2; store.images.has(id); n++) id = `${base}_${n}`;
  const entry: ImageEntry = { id, dataUrl: png, isNew: true, edit: source ? { source, sourceName: d.sourceName ?? `${d.id}.png`, options: d.options ?? {}, library: { id: d.id, revision: d.revision, name: d.name, tags: [...d.tags] } } : undefined };
  store.addImageAndApply(entry, (doc) => {
    const t = elementAt(doc, target);
    if (!t) return undefined;
    setAttr(t, 'imageMso', null);
    setAttr(t, 'getImage', null);
    setAttr(t, 'image', id);
    return samePath(store.selection, target) ? pathOf(t) : undefined;
  });
}
