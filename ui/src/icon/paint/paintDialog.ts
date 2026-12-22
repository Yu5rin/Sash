// 「描いて編集」ダイアログ（ペイント画面）。16／32／64px の 1 枚の絵を、鉛筆・塗りつぶし・選択などで直接編集する。
// 画素の処理は session.ts（DOM なし）に任せ、ここは画面の組み立て・ポインタとキーの受け口・アイコンエディタとの受け渡しだけを持つ。
// キー操作はダイアログの中身（root）で受ける。dialog そのものに付けると、modal.ts の Enter の処理が先に動いて［完了］が押されてしまう。

import './paint.css';
import { h, svg } from '../../dom';
import { ask, openModal, type ModalHandle } from '../../dialogs/modal';
import { addDictionary, t } from '../../i18n';
import { en as enPaint } from '../../i18n/en/paint';
import { uiIcons } from '../../icons';
import { buildColorPalette, colorLabel, type ColorPalette } from '../../fluent/colorPalette';
import { normalizeHex, pushRecent } from '../../fluent/iconPalette';
import { analyzePixels } from '../../imageStats';
import { notify } from '../../clipboard';
import { extractColors } from './adjust';
import { TRANSPARENT, parseRgba, rgbaToHex, type Rgba } from './color';
import type { CanvasSize } from './doc';
import type { ChunkLayers } from './layerChunk';
import { getPixel, type Pixels } from './pixels';
import { buildLayerPanel } from './layerPanel';
import { buildAdjustPanel, buildImagePanel, buildMirrorControl, buildStabilizerControl, buildToolSettings } from './paintPanels';
import { buildStampSettings, buildTextSettings, type FontOption } from './paintPlace';
import { placedOverlay } from './placed';
import { loadStampArt } from './stampSource';
import { FONT_CHOICES, glyphMaker, pickDefaultFont, systemFontAvailable } from './text';
import { encodePng } from './png';
import { maskBounds, sampleDoc } from './selection';
import { PaintSession, toolName, TOOL_IDS, type PointerInfo, type ToolId } from './session';
import { sourceScale, upscaleNearest } from './transform';
import { normSmooth, type SmoothLevel } from './stroke';
import { normStabilizer, type StabilizerLevel } from './stabilizer';
import { PaintView, ZOOMS, stepZoom } from './view';

// この画面の英語の訳は、この塊の中で足す（アイコンエディタを開くだけでは、読み込まない）
addDictionary(enPaint);

export interface PaintDialogOptions {
  canvas: CanvasSize;
  /** 描き始めの絵（canvas × canvas）。省略は空の絵。layers があるときは、layers を重ねた絵から始める（pixels は使わない）。 */
  pixels?: Pixels;
  /** 描き始めのレイヤー（元画像のチャンクを読んだもの。検査済みで、合成が pixels と 1 バイトも違わない）。 */
  layers?: ChunkLayers;
  /** アイコンエディタの出力の大きさ（プレビューをこの大きさで作る）。省略（埋め込み画像の編集）は、キャンバスと同じ大きさで保存するので、「出力」の表示もしない。 */
  outputSize?: number;
  /** 画像の名前（見出しに出す）。 */
  name: string;
  /** 題に出す名前（利用者に見える名前）。なければ name。保存先などには使わない。 */
  title?: string;
  /** コントロールの表示名（リボンでの見え方に出す）。 */
  controlLabel?: string;
  /**
   * ［完了］を押したとき。描いた絵（浮いた選択も重ねた、合成した絵）を渡す。
   * layers は、レイヤーが 2 枚以上のときのレイヤー（合成が pixels と 1 バイトも違わない。同じ状態の複製から作る）。1 枚のときは null（チャンクを書かない）。
   * untouched は、開いたときから、見える絵もレイヤーの構成も変わっていないか（変わっていなければ、元のチャンクをそのまま書き写してよい）。
   */
  onDone: (result: { pixels: Pixels; canvas: CanvasSize; layers: ChunkLayers | null; untouched: boolean }) => void | boolean | Promise<void | boolean>;
  /** 閉じたとき（完了でも取り消しでも）。 */
  onClose: () => void;
}

const wrap = (body: string, size = 20) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const ICONS = {
  pencil: wrap('<path d="M4 20l1-4L16.5 4.5a2 2 0 013 3L8 19z"/><path d="M14.5 6.5l3 3"/>'),
  eraser: wrap('<path d="M20 20H9L4 15a2 2 0 010-3L13 3a2 2 0 013 0l5 5a2 2 0 010 3L13 20"/><path d="M8 11l6 6"/>'),
  fill: wrap('<path d="M5 12L12 5l7 7-7 7z"/><path d="M3 12h16"/><path d="M20.5 15.5s2 2.3 2 3.7a2 2 0 01-4 0c0-1.4 2-3.7 2-3.7z"/>'),
  gradient: wrap('<rect x="4" y="4" width="16" height="16" rx="1"/><path d="M8 4v16" stroke-opacity=".9"/><path d="M12 4v16" stroke-opacity=".6"/><path d="M16 4v16" stroke-opacity=".3"/>'),
  picker: wrap('<path d="M15 4l5 5-3 1-1.5-1.5L6 18l-3 3v-3l9.5-9.5L11 7z"/><path d="M14 5l5 5"/>'),
  select: wrap('<rect x="4" y="4" width="16" height="16" stroke-dasharray="3 3"/>'),
  brush: wrap('<path d="M18.5 3.5a2.1 2.1 0 013 3L12 16l-4 1 1-4z"/><path d="M8 17c-2 0-3 1.5-3 3.5C7 21 9.5 20 8 17z"/>'),
  line: wrap('<path d="M5 19L19 5"/><circle cx="5" cy="19" r="1.4"/><circle cx="19" cy="5" r="1.4"/>'),
  rect: wrap('<rect x="4" y="6" width="16" height="12" rx="1"/>'),
  ellipse: wrap('<ellipse cx="12" cy="12" rx="8.5" ry="6"/>'),
  ellipseSelect: wrap('<ellipse cx="12" cy="12" rx="8.5" ry="6" stroke-dasharray="3 3"/>'),
  lasso: wrap('<path d="M12 4c-4.4 0-8 2-8 4.5S7.6 13 12 13s8-2 8-4.5S16.4 4 12 4z" stroke-dasharray="3 3"/><path d="M8 13c0 2 1 3 2 4s0 3-2 3"/>'),
  stamp: wrap('<rect x="5" y="14" width="14" height="4" rx="1"/><path d="M8 14c0-3 1-4 1-6a3 3 0 016 0c0 2 1 3 1 6"/><path d="M5 21h14"/>'),
  text: wrap('<path d="M5 6V4h14v2M12 4v16M9 20h6"/>'),
  wand: wrap('<path d="M5 19L15 9"/><path d="M15 4v3M15 11v3M10.5 9h3M16.5 9H19M12 6l1.5 1.5M17 6l-1.5 1.5"/>'),
  grid: wrap('<rect x="4" y="4" width="16" height="16"/><path d="M4 12h16M12 4v16M8 4v16M16 4v16M4 8h16M4 16h16"/>', 18),
  swap: wrap('<path d="M7 4L3 8l4 4M3 8h12M17 20l4-4-4-4M21 16H9"/>', 16),
  help: wrap('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 015 .5c0 1.7-2.5 2-2.5 3.5M12 17v.2"/>', 16),
} as const;

const TOOL_KEYS: Record<ToolId, string> = { pencil: 'P', brush: 'B', eraser: 'E', fill: 'G', gradient: 'Shift+G', picker: 'I', line: 'L', rect: 'R', ellipse: 'O', select: 'M', ellipseSelect: 'Shift+M', lasso: 'Shift+L', wand: 'W', stamp: 'S', text: 'T' };

/** 使い方の一行（状態の行に出す。初めての人向けの手引き）。 */
function toolHint(id: ToolId): string {
  switch (id) {
    case 'pencil': return t('鉛筆：左クリックで前景色、右クリックで背景色（最初は透明）で描きます。Shift+クリックで前の点から直線を引きます');
    case 'brush': return t('ブラシ：太さ・硬さ・不透明度を変えて描きます。なめらかさを上げると、縁がなめらかになります');
    case 'eraser': return t('消しゴム：ドラッグしたところを透明にします。右の太さで大きさを変えます');
    case 'fill': return t('塗りつぶし：クリックした所と同じ色の範囲を塗ります。許容差を上げると、近い色もまとめて塗ります');
    case 'gradient': return t('グラデーション：始点から終点へドラッグして、前景色から背景色（または透明）へ変わる色を塗ります。Shift で 0°・45°・90° に揃います。選択があればその中だけ');
    case 'picker': return t('スポイト：クリックした所の色を前景色に取ります（右クリックは背景色）。透明も取れます');
    case 'line': return t('直線：ドラッグで引きます。Shift で水平・垂直・45° に揃います');
    case 'rect': return t('四角形：ドラッグで描きます。Shift で正方形。線・塗り・両方を選べます');
    case 'ellipse': return t('楕円：ドラッグで描きます。Shift で正円。線・塗り・両方を選べます');
    case 'select': return t('四角形の選択：ドラッグで範囲を選び、中をドラッグで動かします。Ctrl を押しながらで複製、Shift で足す、Alt で引く、Delete で消去');
    case 'ellipseSelect': return t('楕円の選択：ドラッグで楕円の範囲を選びます。Shift で足す、Alt で引く');
    case 'lasso': return t('なげなわ：ドラッグでなぞった囲みの中を選びます。Shift で足す、Alt で引く');
    case 'wand': return t('自動選択：クリックした所と同じ色の範囲を選びます。許容差を上げると近い色まで選びます。Shift で足す、Alt で引く');
    case 'stamp': return t('スタンプ：アイコン集かライブラリの絵を置きます。ドラッグで動かし、隅で大きさ、上の丸で回転。Enter で確定（確定するまで直せます）');
    case 'text': return t('文字：キャンバスを押して、その位置に文字を入力します。Enter か Esc で確定（確定するまで直せます）。日本語の変換中の Enter・Esc は変換のものです');
  }
}

/** ツールのツールチップ（何ができるか）。 */
function toolTip(id: ToolId): string {
  const tip: Record<ToolId, string> = {
    pencil: t('1 ドットずつ描きます。左クリックは前景色、右クリックは背景色（透明なら消えます）。太さは上の欄で変えられます'),
    brush: t('太さ・硬さ・不透明度を変えて描きます。1 回のなぞりの中では、重ねても濃くなりません'),
    eraser: t('描いたところを透明にします。太さは上の欄で変えられます'),
    fill: t('クリックした所とつながった同じ色の範囲を、前景色で塗ります。右クリックは背景色で塗ります'),
    gradient: t('ドラッグで、始点から終点へ変わる色を塗ります（離すまではプレビュー。Esc でやめます）。線形と円形、なめらかとディザ（2 色の細かい点。16 × 16 など小さな絵向き）を選べます。透明部分を守るがオンなら、色だけが変わります'),
    picker: t('絵の中の色を取って、前景色にします。右クリックは背景色にします。鉛筆・ブラシ・塗りつぶしの途中でも、Alt を押している間はスポイトになります'),
    line: t('ドラッグで直線を引きます（離すまではプレビュー）。Shift で水平・垂直・45° に揃えます'),
    rect: t('ドラッグで四角形を描きます。Shift で正方形。線だけ・塗りだけ・両方を選べます'),
    ellipse: t('ドラッグで楕円を描きます。Shift で正円。線だけ・塗りだけ・両方を選べます'),
    select: t('四角形で範囲を選びます。中をドラッグして動かし、Ctrl で複製、Shift で足す、Alt で引く、Delete で消去、Ctrl+C / X / V で切り取り・貼り付けができます'),
    ellipseSelect: t('楕円で範囲を選びます。Shift で足す、Alt で引きます'),
    lasso: t('なぞった囲みの中を選びます。Shift で足す、Alt で引きます'),
    wand: t('クリックした所と同じ色の範囲を選びます（許容差・つながった所だけを設定できます）。Shift で足す、Alt で引きます'),
    stamp: t('アイコン集かライブラリの絵を、スタンプとして置きます。置いている間は、動かす・大きさ・回転・色・すき間を何度でも直せて、Enter などで確定すると画素になります。選択範囲と［透明を守る］は効きません'),
    text: t('キャンバスを押した位置に、文字を置きます。フォント・大きさ・太字・縁取り・すき間を直せて、Enter か Esc で確定すると画素になります。選択範囲と［透明を守る］は効きません'),
  };
  return t('{name} ({key})：{tip}', { name: toolName(id), key: TOOL_KEYS[id], tip: tip[id] });
}

// ---- 最近使った色（覚えておく。保存できない環境では、開いている間だけ） ----

const RECENT_KEY = 'sash.paint.recent';
let recentColors: string[] | null = null;

function loadRecent(): string[] {
  if (recentColors) return recentColors;
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    recentColors = Array.isArray(v) ? v.map((c) => normalizeHex(String(c))).filter((c): c is string => c !== null).slice(0, 8) : [];
  } catch {
    recentColors = [];
  }
  return recentColors;
}

function rememberColor(hex: string): string[] {
  recentColors = pushRecent(loadRecent(), hex);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(recentColors));
  } catch {
    // 保存できなくても、開いている間は覚えている
  }
  return recentColors;
}

const SMOOTH_KEY = 'sash.paint.smooth';
let smoothLevel: SmoothLevel | null = null;

function loadSmooth(): SmoothLevel {
  if (smoothLevel !== null) return smoothLevel;
  try {
    smoothLevel = normSmooth(Number(localStorage.getItem(SMOOTH_KEY) ?? '0'));
  } catch {
    smoothLevel = 0;
  }
  return smoothLevel;
}

function rememberSmooth(level: SmoothLevel): void {
  if (smoothLevel === level) return;
  smoothLevel = level;
  try {
    localStorage.setItem(SMOOTH_KEY, String(level));
  } catch {
    // 保存できなくても、開いている間は覚えている
  }
}

const STAB_KEY = 'sash.paint.stabilizer';
let stabLevel: StabilizerLevel | null = null;

function loadStabilizer(): StabilizerLevel {
  if (stabLevel !== null) return stabLevel;
  try {
    stabLevel = normStabilizer(Number(localStorage.getItem(STAB_KEY) ?? '0'));
  } catch {
    stabLevel = 0;
  }
  return stabLevel;
}

function rememberStabilizer(level: StabilizerLevel): void {
  if (stabLevel === level) return;
  stabLevel = level;
  try {
    localStorage.setItem(STAB_KEY, String(level));
  } catch {
    // 保存できなくても、開いている間は覚えている
  }
}

const GUIDE_KEY = 'sash.paint.guide';

function guideSeen(): boolean {
  try {
    return localStorage.getItem(GUIDE_KEY) === '1';
  } catch {
    return false;
  }
}

/** ペイント画面を開く。 */
export function openPaintDialog(o: PaintDialogOptions): ModalHandle {
  const session = new PaintSession(o.canvas, o.pixels, o.layers ? { layers: o.layers } : {});
  // スタンプ・文字は、既定で新しいレイヤーに確定する（SPEC §31.14）。セッションの既定（作業中のレイヤー）は、画面を使わない呼び出しのため
  session.placeToNewLayer = true;
  // なめらかさの段階は、前回の選び方を覚えている（最近使った色と同じく、保存できない環境では開いている間だけ）
  session.settings = { ...session.settings, smooth: loadSmooth(), stabilizer: loadStabilizer() };
  /** いまのキャンバスの大きさ（［キャンバス］で変えられる）。 */
  const canvasSize = () => session.doc.size;
  /** 次にキャンバスをクリックした色を渡す相手（スポイト）。 */
  let pickingHandler: ((c: Rgba) => void) | null = null;
  /** パレットで色を選ぶと、どちらの色が変わるか。 */
  let target: 'primary' | 'secondary' = 'primary';
  let spaceDown = false;
  /** Space を押して、まだ何にも使っていない（パンも描画も始まっていない）。 */
  let spacePending = false;
  /** Space を押した時点の Shift（離したときに、前の点から直線にするため）。 */
  let spaceShift = false;
  /** Space を押した時点で、カーソルが出ていたか（出ていなければ、Space を押しながらの矢印では描き始めない）。 */
  let spaceHadCursor = false;
  let lastCursorKey = '';
  /** 検査用：カーソルが表示の範囲内に見えているかを、属性に出す（パン・拡大のあとも更新する）。 */
  const syncCursorAttr = () => {
    stage.dataset['cursorVisible'] = session.cursor ? String(view.isVisible(session.cursor)) : '';
  };
  /** カーソルが出ているのに、表示の外にあるか。そうなら、表示をカーソルへ寄せて true を返す（そのキーでは描かない）。 */
  const cursorOffscreen = (): boolean => {
    if (!session.cursor || view.isVisible(session.cursor)) return false;
    view.ensureVisible(session.cursor);
    syncCursorAttr();
    return true;
  };
  let panning: { x: number; y: number } | null = null;
  /** ドラッグを始めたポインタの情報（ボタン・消しゴム側）。 */
  let active: { id: number; button: 0 | 2; eraser: boolean } | null = null;
  let previewTimer = 0;
  /** ダイアログが閉じたか（選ぶ画面が閉じたあとに返ってきたスタンプを、閉じた画面に置かないため）。 */
  let closed = false;
  /** 文字の入力欄で、日本語の変換中か（compositionstart〜compositionend）。変換中の Enter・Esc は、変換のもの。 */
  let composing = false;
  let stampPicking = false;

  // ---- 部品 ----

  const stage = h('div', { class: 'paint-stage', tabIndex: 0, role: 'application', 'aria-roledescription': t('ドット絵のキャンバス'), 'aria-label': t('{size} × {size} のアイコン。ツールは P・B・E・G・I・L・R・O・M・W・S・T のキーで切り替え、矢印キーでカーソルを動かし、Enter か Space で描きます', { size: o.canvas }) });
  const live = h('div', { class: 'sr-only', 'aria-live': 'polite', role: 'status' });

  const btn = (cls: string, icon: string, label: string, onclick: () => void) =>
    h('button', { type: 'button', class: `icon-button ${cls}`, title: label, 'aria-label': label, onclick }, svg(icon)) as HTMLButtonElement;

  const undoBtn = btn('paint-undo', uiIcons.undo, t('元に戻す (Ctrl+Z)'), () => session.undo());
  const redoBtn = btn('paint-redo', uiIcons.redo, t('やり直す (Ctrl+Y)'), () => session.redo());

  const zoomSelect = h('select', { class: 'paint-zoom', title: t('拡大率（整数倍だけ）。数字キー 1〜6 でも変えられます'), 'aria-label': t('拡大率'),
    onchange: () => view.setZoom(Number(zoomSelect.value)) }, ZOOMS.map((z) => h('option', { value: String(z) }, `${z}×`))) as HTMLSelectElement;
  const zoomOut = h('button', { type: 'button', class: 'icon-button', title: t('縮小 (-)'), 'aria-label': t('縮小'), onclick: () => view.setZoom(stepZoom(view.zoom, -1)) }, '−');
  const zoomIn = h('button', { type: 'button', class: 'icon-button', title: t('拡大 (+)'), 'aria-label': t('拡大'), onclick: () => view.setZoom(stepZoom(view.zoom, 1)) }, '+');
  const zoomFit = h('button', { type: 'button', class: 'small', title: t('全体が入る、いちばん大きい倍率にします (0)'), onclick: () => view.fit() }, t('全体表示'));
  const gridBtn = h('button', { type: 'button', class: 'icon-button paint-grid', 'aria-pressed': 'true', title: t('ピクセルのグリッド（6 倍以上で表示されます）'), 'aria-label': t('ピクセルのグリッド'),
    onclick: () => {
      view.gridOn = !view.gridOn;
      gridBtn.setAttribute('aria-pressed', String(view.gridOn));
      view.render();
    } }, svg(ICONS.grid)) as HTMLButtonElement;

  // ツールの設定（ツールによって出し分ける）
  const toolSettings = buildToolSettings(session);
  // スタンプ・文字の道具の行（ツールを選んだときだけ出る）。フォントは、この PC にあるものだけ選べる
  const fonts: FontOption[] = FONT_CHOICES.map((f) => ({ family: f.family, label: f.family === '' ? t('システムの既定') : f.family, available: systemFontAvailable(f.family) }));
  session.glyphMaker = glyphMaker;
  session.textStyle.font = pickDefaultFont((f) => fonts.find((x) => x.family === f)?.available ?? false);
  const placeHooks = { pickStamp: (source: 'icons' | 'library') => void pickStampArt(source), canPick: true, fonts };
  const stampSettings = buildStampSettings(session, placeHooks);
  const textSettings = buildTextSettings(session, placeHooks);
  toolSettings.el.append(stampSettings.el, textSettings.el);
  const mirrorControl = buildMirrorControl(session);
  const stabilizerControl = buildStabilizerControl(session);
  const infoText = (): string => (o.outputSize === undefined ? t('キャンバス {size} × {size}', { size: canvasSize() }) : t('キャンバス {size} × {size} → 出力 {out} × {out}', { size: canvasSize(), out: o.outputSize }));
  const canvasInfo = h('span', { class: 'paint-info muted small' }, infoText());

  // 透明部分を守る（塗り絵）。ツールにかかわらず常に見える所に置く
  const lockBtn = h('button', { type: 'button', class: 'paint-lock', 'aria-pressed': 'false', dataset: { lock: 'alpha' },
    title: t('透明部分を守る (/)：オンの間、鉛筆・ブラシ・直線・四角形・楕円・塗りつぶしは、透明な画素に色をつけません。すでに色のある画素の色だけが変わり（半透明の縁は薄さのまま）、塗り絵のように塗れます。消しゴムは影響されません'),
    onclick: () => session.toggleLockAlpha() }, t('透明を守る')) as HTMLButtonElement;
  // どこに描いているかが、どのタブを開いていても見えるように、作業中のレイヤーの切り替えを置く（レイヤーが 2 枚以上のときだけ出す）
  const layerSelect = h('select', { class: 'paint-layer-select', 'aria-label': t('作業中のレイヤー'), title: t('作業中のレイヤー（描く・消す・塗るなどが効くレイヤー）。Alt+[ ・ Alt+] でも替えられます'),
    onchange: () => {
      session.selectLayer(Number(layerSelect.value));
      stage.focus({ preventScroll: true });
    } }) as HTMLSelectElement;
  const layerSwitch = h('div', { class: 'paint-group paint-layer-switch', hidden: true }, layerSelect);
  let layerSelectKey = '';
  const top = h('div', { class: 'paint-top' },
    h('div', { class: 'paint-group' }, undoBtn, redoBtn),
    h('div', { class: 'paint-group' }, lockBtn),
    h('div', { class: 'paint-group' }, mirrorControl.el),
    h('div', { class: 'paint-group' }, stabilizerControl.el),
    h('div', { class: 'paint-group' }, zoomOut, zoomSelect, zoomIn, zoomFit, gridBtn),
    h('div', { class: 'paint-group paint-tool-settings' }, toolSettings.el),
    canvasInfo);

  // ツールのボタン（矢印キーで移れるように、Tab で止まるのは 1 つだけ）
  const toolButtons = new Map<ToolId, HTMLButtonElement>();
  for (const id of TOOL_IDS) {
    toolButtons.set(id, h('button', { type: 'button', class: 'paint-tool', 'aria-pressed': 'false', 'aria-label': `${toolName(id)} (${TOOL_KEYS[id]})`, title: toolTip(id), dataset: { tool: id }, onclick: () => session.setTool(id) }, svg(ICONS[id])) as HTMLButtonElement);
  }
  const tools = h('div', { class: 'paint-tools', role: 'group', 'aria-label': t('ツール') }, [...toolButtons.values()]);
  tools.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const list = [...toolButtons.values()];
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    e.stopPropagation();
    list[(i + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length]!.focus();
  });

  // 色：前景色・背景色（どちらをパレットで変えるかを選ぶ）
  const swatchButton = (which: 'primary' | 'secondary') =>
    h('button', { type: 'button', class: 'paint-swatch', 'aria-pressed': String(which === target), dataset: { which }, onclick: () => { target = which; syncColors(); } }, h('span', { class: 'paint-swatch-fill' })) as HTMLButtonElement;
  const primaryBtn = swatchButton('primary');
  const secondaryBtn = swatchButton('secondary');
  const swapBtn = h('button', { type: 'button', class: 'icon-button', title: t('前景色と背景色を入れ替えます (X)'), 'aria-label': t('前景色と背景色を入れ替える'), onclick: () => session.swapColors() }, svg(ICONS.swap)) as HTMLButtonElement;
  const resetBtn = h('button', { type: 'button', class: 'small', title: t('前景色を灰色、背景色を透明に戻します (D)'), onclick: () => session.resetColors() }, t('既定の色')) as HTMLButtonElement;
  const transparentBtn = h('button', { type: 'button', class: 'small', title: t('選んでいるほうの色を「透明」にします。背景色を透明にしておくと、右クリックで描いたところが消えます'), onclick: () => session.setColor(target, TRANSPARENT) }, t('透明にする')) as HTMLButtonElement;
  const palette: ColorPalette = buildColorPalette({
    value: rgbaToHex(session.primary) ?? '#424242',
    recent: loadRecent(),
    label: '色を入力（#RRGGBB）',
    onPick: (c) => {
      const rgba = parseRgba(c);
      if (rgba) session.setColor(target, rgba);
    },
  });

  const previews = h('div', { class: 'icon-preview-row paint-previews' });
  const bgNote = h('p', { class: 'paint-note small', hidden: true });

  const adjustPanel = buildAdjustPanel(session, {
    pickFromCanvas: (cb) => {
      pickingHandler = cb;
      stage.classList.add('picking');
      stage.focus({ preventScroll: true });
      session.onAnnounce(t('絵の中の色をクリックしてください'));
    },
  });
  const imagePanel = buildImagePanel(session, { afterResize: () => view.fit() });
  const layerPanel = buildLayerPanel(session, {
    confirmDelete: async (name) => (await ask(t('レイヤー「{name}」を削除しますか？', { name }), t('このレイヤーには描いたものがあります。削除しても、元に戻す (Ctrl+Z) で戻せます。'), [
      { value: 'delete', label: t('削除'), danger: true },
      { value: 'cancel', label: t('戻る'), primary: true },
    ])) === 'delete',
  });
  const usedColors = h('div', { class: 'paint-used', role: 'group', 'aria-label': t('この絵の色') });
  const colorsPanel = h('div', { class: 'paint-colors-panel' },
    h('section', { class: 'paint-section' },
      h('h3', null, t('色')),
      h('div', { class: 'paint-colors' },
        h('div', { class: 'paint-swatch-pair', role: 'group', 'aria-label': t('パレットで変える色') }, secondaryBtn, primaryBtn),
        h('div', { class: 'paint-color-actions' }, swapBtn, resetBtn, transparentBtn)),
      palette.el),
    h('section', { class: 'paint-section' },
      h('h3', null, t('この絵の色')),
      h('p', { class: 'muted small paint-used-hint' }, t('押すと前景色、Shift を押しながら（右クリックも）で、色の置き換えの元の色にします')),
      usedColors));

  // 右の列は 4 つのタブ（色・選択範囲の色・画像・レイヤー）。プレビューは、どのタブでも見えるように、その下に置く
  type TabId = 'colors' | 'adjust' | 'image' | 'layers';
  const tabDefs: { id: TabId; label: string; panel: HTMLElement }[] = [
    { id: 'colors', label: t('色'), panel: colorsPanel },
    { id: 'adjust', label: t('選択範囲の色'), panel: adjustPanel.el },
    { id: 'image', label: t('画像'), panel: imagePanel.el },
    { id: 'layers', label: t('レイヤー'), panel: layerPanel.el },
  ];
  const tabButtons = new Map<TabId, HTMLButtonElement>();
  const showTab = (id: TabId, focus = false) => {
    // 色の変更のプレビューは、そのタブの中だけのもの（ほかのタブでは適用も取り消しもできないので、捨てる）
    // 縁取り・影のプレビューは［画像］タブの中のもの（色の変更は［選択範囲の色］タブの中のもの）
    if (session.preview && id !== (session.previewEffect ? 'image' : 'adjust')) {
      session.setPreview(null);
      adjustPanel.reset();
    }
    for (const d of tabDefs) {
      const on = d.id === id;
      d.panel.hidden = !on;
      const b = tabButtons.get(d.id)!;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    }
    layerPanel.setVisible(id === 'layers');
    if (id === 'layers') layerPanel.sync();
  };
  for (const d of tabDefs) {
    tabButtons.set(d.id, h('button', { type: 'button', role: 'tab', class: 'paint-tab', id: `paint-tab-${d.id}`, 'aria-selected': 'false', 'aria-controls': `paint-panel-${d.id}`, onclick: () => showTab(d.id) }, d.label) as HTMLButtonElement);
    d.panel.id = `paint-panel-${d.id}`;
    d.panel.setAttribute('role', 'tabpanel');
    d.panel.setAttribute('aria-labelledby', `paint-tab-${d.id}`);
    d.panel.classList.add('paint-tabpanel');
  }
  const tabList = h('div', { class: 'paint-tabs', role: 'tablist', 'aria-label': t('右の列') }, [...tabButtons.values()]);
  tabList.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const i = tabDefs.findIndex((d) => tabButtons.get(d.id) === document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    e.stopPropagation();
    showTab(tabDefs[(i + (e.key === 'ArrowRight' ? 1 : tabDefs.length - 1)) % tabDefs.length]!.id, true);
  });
  showTab('colors');

  const side = h('div', { class: 'paint-side' },
    tabList,
    h('div', { class: 'paint-tabbody' }, tabDefs.map((d) => d.panel)),
    h('section', { class: 'paint-section paint-preview-section' },
      h('h3', null, t('プレビュー（実寸）')),
      previews,
      bgNote,
      h('button', { type: 'button', class: 'small paint-ribbon-look', title: t('リボンでの見え方を、Excel のリボン風の背景に、実寸（16・32 ピクセル）と、125%・150% の拡大で並べて確かめます'), onclick: () => void openRibbon() }, t('リボンで確かめる…'))));

  // 初めて開いたときだけ出す手引き
  let guide: HTMLElement | null = null;
  if (!guideSeen()) {
    guide = h('div', { class: 'paint-guide', role: 'note' },
      h('p', null, t('左クリックで前景色、右クリックで背景色（最初は透明）で描きます。Ctrl+Z で元に戻せます。')),
      h('button', { type: 'button', class: 'small', onclick: () => dismissGuide() }, t('わかった')));
  }
  // 文字の入力欄（キャンバスの上に重ねる。stage の中に入れない：stage の押下がフォーカスを奪うため）。文字は透明で、カーソルだけ見せる
  // （絵に出る文字は、すぐ画素にして canvas に描く）。日本語の変換中だけ、変換中の文字が見えるようにする
  const textInput = h('input', { type: 'text', class: 'paint-text-input', spellcheck: false, autocomplete: 'off', hidden: true,
    'aria-label': t('文字を入力（Enter か Esc で確定）'), dataset: { textInput: '' } }) as HTMLInputElement;
  const stageWrap = h('div', { class: 'paint-stage-wrap' }, stage, textInput, guide);
  const dismissGuide = () => {
    guide?.remove();
    guide = null;
    try {
      localStorage.setItem(GUIDE_KEY, '1');
    } catch {
      // 保存できなければ、毎回出る
    }
    stage.focus();
  };

  const root = h('div', { class: 'paint-editor' }, top, h('div', { class: 'paint-main' }, tools, stageWrap, side), live);

  const coords = h('span', { class: 'paint-coords muted small' });
  const hint = h('span', { class: 'paint-hint muted small' });
  const helpBtn = h('button', { type: 'button', class: 'icon-button', title: t('ショートカットの一覧'), 'aria-label': t('ショートカットの一覧'), onclick: () => showHelp() }, svg(ICONS.help));
  // 作業中のレイヤーの切り替えは、下の帯に置く（上の帯は、英語の 1366 幅で 1 行に収まる幅しかなく、足すと折り返して、キャンバスが動くため。SPEC §31.12）
  const statusBox = h('div', { class: 'footer-start paint-status' }, helpBtn, layerSwitch, coords, hint);
  const cancelBtn = h('button', { type: 'button', onclick: () => modal.requestClose() }, t('キャンセル'));
  const doneBtn = h('button', { type: 'button', class: 'primary', onclick: () => void finish() }, t('完了'));

  // 表示の部品は、ほかの部品がそろってから作る（作った直後に拡大率の表示を更新するため）
  const view = new PaintView(stage, () => session.doc, () => session.displayPixels(), () => updateZoomUi());

  const modal = openModal(t('描いて編集：{name}', { name: o.title ?? o.name }), root, {
    size: 'xl',
    // 入力欄・チェックボックス・スライダーの上の Enter で、［完了］が押されて描いた内容が確定しないようにする
    submitOnEnter: false,
    initialFocus: stage,
    preventScroll: true,
    footer: [statusBox, cancelBtn, doneBtn],
    // Esc は内側から順に処理する（プレビュー → ドラッグの取り消し → 置いているものの確定 → 浮いた選択の確定 → 選択の解除）。何もなければ閉じる確認へ
    onEscape: () => {
      // 日本語の変換中の Esc は、変換を取り消すためのもの（確定も、閉じる確認も起こさない。modal.ts は isComposing を見ないので、ここで止める）
      if (composing) return true;
      // レイヤーの名前を直している最中の Esc は、名前の入力をやめるもの（絵の Esc の順番には進まない）
      if (layerPanel.cancelRename()) return true;
      // スポイト（色の置き換えの元の色を絵から取る）の途中なら、それをやめる
      if (pickingHandler) {
        pickingHandler = null;
        stage.classList.remove('picking');
        return true;
      }
      return session.escape();
    },
    beforeClose: async () => {
      if (!session.changed) return true;
      const a = await ask(t('描いた内容を捨てますか？'), t('描いた内容は、［完了］を押さないと反映されません。'), [
        { value: 'discard', label: t('捨てる'), danger: true },
        { value: 'cancel', label: t('戻る'), primary: true },
      ]);
      return a === 'discard';
    },
    onClose: () => {
      closed = true;
      window.removeEventListener('blur', onBlur);
      window.clearTimeout(previewTimer);
      view.dispose();
      o.onClose();
    },
  });
  // ファイルを背景に落とされても、ブラウザがそのファイルを開いてしまわないようにする（下のアイコンエディタは inert で受けない）
  modal.root.parentElement?.addEventListener('dragover', (e) => e.preventDefault());
  modal.root.parentElement?.addEventListener('drop', (e) => e.preventDefault());

  // ---- 画面の更新 ----

  const hexOf = (c: Rgba): string => rgbaToHex(c)?.toUpperCase() ?? t('透明');

  function paintSwatch(btn: HTMLButtonElement, c: Rgba, which: 'primary' | 'secondary'): void {
    const fill = btn.firstElementChild as HTMLElement;
    fill.style.background = c.a === 0 ? '' : `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a / 255})`;
    fill.classList.toggle('transparent', c.a === 0);
    const name = which === 'primary' ? t('前景色') : t('背景色');
    const hex = rgbaToHex(c);
    const label = hex ? colorLabel(hex.slice(0, 7)) : t('透明');
    btn.title = t('{name}：{color}。押すと、パレットで変える色にします', { name, color: label });
    btn.setAttribute('aria-label', t('{name}：{color}', { name, color: label }));
    btn.setAttribute('aria-pressed', String(target === which));
  }

  function syncColors(): void {
    paintSwatch(primaryBtn, session.primary, 'primary');
    paintSwatch(secondaryBtn, session.secondary, 'secondary');
    const c = target === 'primary' ? session.primary : session.secondary;
    const hex = rgbaToHex(c);
    if (hex) palette.setValue(hex.slice(0, 7));
  }

  function updateZoomUi(): void {
    zoomSelect.value = String(view.zoom);
    zoomOut.toggleAttribute('disabled', view.zoom <= ZOOMS[0]);
    zoomIn.toggleAttribute('disabled', view.zoom >= ZOOMS[ZOOMS.length - 1]!);
    stage.classList.toggle('can-pan', view.canPan);
    syncCursorAttr();
    // 拡大・全体表示・ウィンドウの大きさが変わったら、文字の入力欄も絵の上の位置に合わせ直す
    syncTextInput();
  }

  function schedulePreview(): void {
    if (previewTimer) return;
    previewTimer = window.setTimeout(() => {
      previewTimer = 0;
      renderPreviews();
    }, 60);
  }

  /** 出力と同じ作り方（整数倍の最近傍。出力より大きいキャンバスは縮める）の canvas。プレビューとリボンでの見え方が使う。 */
  function makeOutput(px: Pixels): HTMLCanvasElement {
    const outSize = o.outputSize ?? canvasSize();
    const k = sourceScale(canvasSize(), outSize);
    const big = upscaleNearest(px, k);
    const src = document.createElement('canvas');
    src.width = big.width;
    src.height = big.height;
    src.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(big.data), big.width, big.height), 0, 0);
    const out = document.createElement('canvas');
    out.width = outSize;
    out.height = outSize;
    const octx = out.getContext('2d')!;
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(src, 0, 0, outSize, outSize);
    return out;
  }

  /** リボンでの見え方（動的 import の塊）。開いた時点の絵で見せる。ペイント画面は、そのあいだ操作できない（上に重なる）。 */
  async function openRibbon(): Promise<void> {
    try {
      const m = await import('../ribbonLook');
      m.openRibbonLook({ name: o.name, label: o.controlLabel, canvas: makeOutput(session.displayPixels()), processed: false });
    } catch (e) {
      notify({ kind: 'error', message: t('リボンでの見え方を開けませんでした：{message}', { message: e instanceof Error ? e.message : String(e) }) });
    }
  }

  /** 出力と同じ作り方（整数倍の最近傍。出力より大きいキャンバスは縮める）で、16・32px の実寸を並べる。 */
  function renderPreviews(): void {
    const px = session.displayPixels();
    // 検査のために、見せている絵（合成）の FNV-1a を属性に出す（保存した元画像の絵と突き合わせる）
    let hash = 0x811c9dc5;
    for (let i = 0; i < px.data.length; i++) hash = Math.imul(hash ^ px.data[i]!, 0x01000193) >>> 0;
    stage.dataset['flat'] = hash.toString(16);
    const out = makeOutput(px);
    const url = out.toDataURL('image/png');
    const one = (bg: string, size: number) => h('div', { class: `icon-preview ${bg}` }, h('img', { src: url, width: size, height: size, alt: '' }), h('span', null, size === 16 ? t('小') : t('大')));
    previews.replaceChildren(one('light', 16), one('light', 32), one('dark', 16), one('dark', 32));
    const stats = analyzePixels(px.data, px.width, px.height);
    bgNote.hidden = stats.solidBackground === null;
    bgNote.textContent = stats.solidBackground === null ? '' : t('背景が透明になっていません。背景を残したくないときは、消しゴムか、背景色（透明）での右クリックで消してください');
    renderUsedColors(px);
  }

  /** この絵の色（多い順に 16 色）。押すと前景色、Shift・右クリックは置き換えの元の色。 */
  function renderUsedColors(px: Pixels): void {
    const used = extractColors(px, 16);
    usedColors.replaceChildren(...used.map((u) => {
      const b = h('button', { type: 'button', class: 'paint-used-swatch', title: t('{color}（{n} 画素）。押すと前景色にします', { color: u.hex.toUpperCase(), n: u.count }), 'aria-label': t('{color}（{n} 画素）', { color: u.hex.toUpperCase(), n: u.count }), style: `background:${u.hex}` }) as HTMLButtonElement;
      const asSource = () => {
        const c = parseRgba(u.hex)!;
        adjustPanel.setFrom(c);
        showTab('adjust');
      };
      b.addEventListener('click', (e) => (e.shiftKey ? asSource() : session.setColor('primary', parseRgba(u.hex)!)));
      b.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        asSource();
      });
      return b;
    }));
    if (used.length === 0) usedColors.replaceChildren(h('span', { class: 'muted small' }, t('まだ色がありません')));
  }

  /** 上の帯の、作業中のレイヤーの切り替えを、いまのレイヤーに合わせる（1 枚のときは出さない：帯の様子は、これまでと同じ）。 */
  function syncLayerSelect(): void {
    const rows = session.layerRows;
    layerSwitch.hidden = rows.length < 2;
    if (rows.length < 2) return;
    const key = rows.map((l) => `${l.id}:${l.name}:${l.visible && l.opacity > 0 ? 1 : 0}`).join('|');
    if (key !== layerSelectKey) {
      layerSelectKey = key;
      // 上が前面の順（パネルの一覧と同じ）
      layerSelect.replaceChildren(...[...rows].map((l, i) => ({ l, i })).reverse().map(({ l, i }) => h('option', { value: String(i) }, l.visible && l.opacity > 0 ? l.name : t('{name}（非表示）', { name: l.name }))));
    }
    layerSelect.value = String(session.activeLayer);
  }

  function updateUi(): void {
    for (const [id, b] of toolButtons) {
      b.setAttribute('aria-pressed', String(id === session.tool));
      b.tabIndex = id === session.tool ? 0 : -1;
    }
    undoBtn.disabled = !session.history.canUndo;
    redoBtn.disabled = !session.history.canRedo;
    undoBtn.title = session.history.undoLabel ? t('元に戻す (Ctrl+Z)：{label}', { label: session.history.undoLabel }) : t('元に戻す (Ctrl+Z)');
    redoBtn.title = session.history.redoLabel ? t('やり直す (Ctrl+Y)：{label}', { label: session.history.redoLabel }) : t('やり直す (Ctrl+Y)');
    toolSettings.sync();
    mirrorControl.sync();
    stabilizerControl.sync();
    stampSettings.sync();
    textSettings.sync();
    view.placed = placedOverlay(session.placed);
    syncTextInput();
    stage.dataset['placed'] = session.placed?.kind ?? '';
    // 検査のために、置いているものの位置（スタンプは x,y,大きさ,角度、文字は x,y）を属性にも出す
    const pl = session.placed;
    stage.dataset['placedAt'] = !pl ? '' : pl.kind === 'stamp' ? `${pl.p.x},${pl.p.y},${pl.p.size},${pl.p.angle}` : `${pl.p.x},${pl.p.y}`;
    view.mirror = { mode: session.mirror, axis: session.mirrorAxis };
    stage.dataset['mirror'] = session.mirror;
    rememberStabilizer(session.settings.stabilizer);
    lockBtn.setAttribute('aria-pressed', String(session.settings.lockAlpha));
    stage.dataset['lockAlpha'] = String(session.settings.lockAlpha);
    rememberSmooth(session.settings.smooth);
    adjustPanel.sync();
    imagePanel.sync();
    layerPanel.sync();
    syncLayerSelect();
    canvasInfo.textContent = infoText();
    stage.setAttribute('aria-label', t('{size} × {size} のアイコン。ツールは P・B・E・G・I・L・R・O・M・W・S・T のキーで切り替え、矢印キーでカーソルを動かし、Enter か Space で描きます', { size: canvasSize() }));
    hint.textContent = toolHint(session.tool);
    hint.title = hint.textContent;
    view.hoverCells = session.hoverCells;
    view.guide = session.gradientGuide;
    // 画面のカーソルは、セッションのカーソルそのもの（食い違わない）。検査のために、描いている位置を属性にも出す
    view.cursor = session.cursor;
    // カーソルを動かした・出したときは、カーソルが見えるように表示を動かす（画面の外のカーソルで描かないため）
    const ck = session.cursor ? `${session.cursor.x},${session.cursor.y}` : '';
    if (session.cursor && ck !== lastCursorKey) view.ensureVisible(session.cursor);
    lastCursorKey = ck;
    syncCursorAttr();
    stage.dataset['cursor'] = session.cursor ? `${session.cursor.x},${session.cursor.y}` : '';
    stage.dataset['tool'] = session.tool;
    syncColors();
    view.requestRender();
    schedulePreview();
  }

  session.onChange = updateUi;
  session.onAnnounce = (m) => {
    live.textContent = '';
    // 同じ文でも読み上げ直されるよう、いったん空にしてから入れる
    window.setTimeout(() => (live.textContent = m), 30);
  };
  session.onColorUsed = (hex) => palette.setRecent(rememberColor(hex));
  // 適用していないプレビューが、描き始めなどで捨てられたら、スライダーを元に戻す
  session.onPreviewDropped = () => adjustPanel.reset();

  function updateCoords(x: number, y: number): void {
    const n = canvasSize();
    const inside = x >= 0 && y >= 0 && x < n && y < n;
    const sel = session.doc.selection ? maskBounds(session.doc.selection, n) : null;
    const parts: string[] = [];
    if (inside) {
      parts.push(`x ${x}, y ${y}`);
      parts.push(hexOf(getPixel(session.displayPixels(), x, y)));
    }
    if (sel) parts.push(t('選択 {w} × {h}', { w: sel.width, h: sel.height }));
    coords.textContent = parts.join(t('・'));
  }

  // ---- スタンプ・文字 ----

  /** スタンプに使う絵をアイコン集かライブラリから選んで、置く。選ばなかった・読めなかったときは、置かない（置いたと知らせない）。 */
  async function pickStampArt(source: 'icons' | 'library'): Promise<void> {
    if (stampPicking) return;
    stampPicking = true;
    try {
      const { pickStamp } = await import('../stampPick');
      const pick = await pickStamp(source);
      if (closed) return;
      if (!pick) {
        session.onAnnounce(t('スタンプの絵を選びませんでした'));
        return;
      }
      const art = await loadStampArt(pick.blob);
      if (closed) return;
      session.placeStamp(art, pick.name);
    } catch (e) {
      const message = t('スタンプの絵を読み込めませんでした：{message}', { message: e instanceof Error ? e.message : String(e) });
      session.onAnnounce(message);
      notify({ kind: 'error', message });
    } finally {
      stampPicking = false;
      if (!closed) stage.focus({ preventScroll: true });
    }
  }
  session.onNeedStamp = (source) => void pickStampArt(source);

  let textShown = false;
  /** 文字の入力欄を、置いている文字に合わせる（位置・値・表示。出す／消すのは、そのときの状態から決める）。 */
  function syncTextInput(): void {
    const pl = session.placed;
    const show = pl?.kind === 'text';
    textInput.hidden = !show;
    if (!show || pl.kind !== 'text') {
      textShown = false;
      return;
    }
    const o = view.origin;
    const z = view.zoom;
    const wrapW = stage.clientWidth;
    textInput.style.left = `${Math.max(0, Math.min(o.x + pl.p.x * z, wrapW - 90))}px`;
    textInput.style.top = `${Math.max(0, o.y + pl.p.y * z)}px`;
    // 入力欄の大きさは、絵の上の文字の大きさそのものではなく、打ちやすい大きさ（14〜28px）にする（絵の文字は、canvas に画素で出ている）
    const fs = Math.max(14, Math.min(pl.p.px * z, 28));
    textInput.style.fontSize = `${fs}px`;
    textInput.style.width = `${Math.max(90, Math.min(Array.from(pl.p.text).length * fs + 24, wrapW - 8))}px`;
    textInput.classList.toggle('composing', composing);
    // 変換中は、入力欄の値を上書きしない（変換中の文字が消えてしまう）。元に戻す・やり直しで、置いている文字が変わったときだけ合わせる
    if (!composing && textInput.value !== pl.p.text) textInput.value = pl.p.text;
    if (!textShown) {
      textShown = true;
      focusTextInput();
    }
  }

  /**
   * 文字の入力欄にフォーカスを移す。すぐ移し（クリックの直後に打ち始めても、ショートカットとして受けないように）、さらに少し待って、
   * 押した要素へフォーカスを移すブラウザの動きに取られていたら、移し直す。
   */
  function focusTextInput(): void {
    if (closed || textInput.hidden || session.placed?.kind !== 'text') return;
    if (document.activeElement !== textInput) textInput.focus({ preventScroll: true });
    window.setTimeout(() => {
      if (!closed && !textInput.hidden && session.placed?.kind === 'text' && document.activeElement !== textInput) textInput.focus({ preventScroll: true });
    }, 0);
  }

  // 文字を置いたまま、ボタン・選択欄・チェックボックス・数値欄（変更が済んだとき）を触ったら、入力欄へフォーカスを戻す
  // （戻さないと、続けて打つ文字キーがショートカットになって、ツールが替わり、文字が確定してしまう）
  // 直前の操作がキーボードか（キーボードで変えたときは、入力欄へ戻さない：矢印・Tab で先へ進めなくなるため）
  let byKey = false;
  root.addEventListener('keydown', () => (byKey = true), true);
  root.addEventListener('pointerdown', () => (byKey = false), true);
  /**
   * 触った欄の操作が済んだあと、フォーカスがどこにも移っていない（body・stage・ダイアログの外）か、触った欄に残っている（マウスの操作のとき）場合だけ、入力欄へ戻す。
   * 利用者が別の入力欄・選択欄・ボタンへ移っていたら、奪わない（change は欄を離れたときに起きるので、次に触った欄を奪ってしまうため）。
   */
  const returnFocusAfter = (target: EventTarget | null) => window.setTimeout(() => {
    if (closed || textInput.hidden || session.placed?.kind !== 'text') return;
    const a = document.activeElement;
    if (a === textInput) return;
    if (!a || a === document.body || a === stage || !root.contains(a) || (a === target && !byKey)) textInput.focus({ preventScroll: true });
  }, 0);
  root.addEventListener('click', (e) => {
    const el = e.target as HTMLElement;
    if (el !== textInput && el.closest('button')) returnFocusAfter(el.closest('button'));
  });
  root.addEventListener('change', (e) => {
    if (e.target !== textInput) returnFocusAfter(e.target);
  });

  /**
   * 入力欄の文字を、置いている文字へ渡す。32 文字を超えた分は session が切るが、切った結果が元と同じだと何も変わらず onChange も起きないので、
   * 入力欄に超えた分が残る。そこで、渡したあとに入力欄と置いている文字を直接比べ、違えば書き戻す（カーソルの位置は残す）。
   */
  function applyTextInput(): void {
    const pl = session.placed;
    if (pl?.kind !== 'text') return;
    session.editText({ text: textInput.value });
    const now = session.placed;
    // 変換中は、変換中の文字を消さないよう書き戻さない（compositionend で書き戻す）
    if (!composing && now?.kind === 'text' && textInput.value !== now.p.text) {
      const pos = Math.min(textInput.selectionStart ?? now.p.text.length, now.p.text.length);
      textInput.value = now.p.text;
      textInput.setSelectionRange(pos, pos);
    }
  }

  textInput.addEventListener('compositionstart', () => {
    composing = true;
    textInput.classList.add('composing');
  });
  textInput.addEventListener('compositionend', () => {
    composing = false;
    textInput.classList.remove('composing');
    applyTextInput();
  });
  textInput.addEventListener('input', () => applyTextInput());
  textInput.addEventListener('keydown', (e) => {
    // 日本語の変換中の Enter・Esc・矢印は、変換のもの（確定も移動もしない）
    if (e.isComposing || composing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      session.commitPlaced();
      stage.focus({ preventScroll: true });
    } else if (e.altKey && e.key.startsWith('Arrow')) {
      // Alt＋矢印は、入力欄の中でも、文字を動かす（Shift で 4 画素）
      e.preventDefault();
      e.stopPropagation();
      const n = e.shiftKey ? 4 : 1;
      session.nudgePlaced(e.key === 'ArrowLeft' ? -n : e.key === 'ArrowRight' ? n : 0, e.key === 'ArrowUp' ? -n : e.key === 'ArrowDown' ? n : 0);
    }
  });

  // ---- ポインタ ----

  let lastPointer: PointerInfo | null = null;
  const infoOf = (e: PointerEvent, button: 0 | 2, eraser: boolean): PointerInfo => {
    const p = view.toPixel(e.clientX, e.clientY);
    // 小数の座標は、手ぶれ補正のために渡す（なしのときは session が読まない）
    const f = view.toPixelF(e.clientX, e.clientY);
    // つまみの当たりは、画面の 9px ぶん（拡大率で、キャンバスの画素の単位に換算する）
    lastPointer = { x: p.x, y: p.y, button, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey, eraser, fx: f.x, fy: f.y, hr: Math.max(0.7, 9 / view.zoom) };
    return lastPointer;
  };

  stage.addEventListener('contextmenu', (e) => e.preventDefault());
  stage.addEventListener('pointerdown', (e) => {
    stage.focus({ preventScroll: true });
    if (active || panning) return;
    // 色の置き換えの元の色を、絵から取るとき
    if (pickingHandler && e.button === 0) {
      e.preventDefault();
      session.dropCursor();
      const p = view.toPixel(e.clientX, e.clientY);
      if (p.x >= 0 && p.y >= 0 && p.x < canvasSize() && p.y < canvasSize()) {
        const cb = pickingHandler;
        pickingHandler = null;
        stage.classList.remove('picking');
        cb(sampleDoc(session.doc, p.x, p.y));
      }
      return;
    }
    session.dropCursor();
    spacePending = false;
    // 初回の手引きは、描き始めたら閉じる（左上の画素に重なって、押せなくなるため）
    if (guide) dismissGuide();
    // 中ボタン・Space を押しながらのドラッグは、画面を動かす
    if (e.button === 1 || (spaceDown && e.button === 0)) {
      e.preventDefault();
      panning = { x: e.clientX, y: e.clientY };
      stage.setPointerCapture(e.pointerId);
      stage.classList.add('panning');
      return;
    }
    // ペンの消しゴム側は button が 5（buttons の 32）で来る。左ボタンと同じ扱いで、消しゴムとして使う
    const eraser = (e.buttons & 32) !== 0 || e.button === 5;
    const button = eraser ? 0 : e.button;
    if (button !== 0 && button !== 2) return;
    e.preventDefault();
    active = { id: e.pointerId, button, eraser };
    stage.setPointerCapture(e.pointerId);
    session.pointerDown(infoOf(e, button, eraser));
  });
  stage.addEventListener('pointermove', (e) => {
    if (panning) {
      view.panBy(e.clientX - panning.x, e.clientY - panning.y);
      panning = { x: e.clientX, y: e.clientY };
      syncTextInput();
      return;
    }
    if (active && e.pointerId === active.id) {
      // 速く動かしたときも、間の点を使って線をつなぐ
      const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
      for (const ev of events.length ? events : [e]) session.pointerMove(infoOf(ev, active.button, active.eraser));
    }
    session.dropCursor();
    view.cursor = null;
    const p = view.toPixel(e.clientX, e.clientY);
    view.hover = p;
    view.requestRender();
    updateCoords(p.x, p.y);
  });
  /** ポインタが離れた通知が届かなかったとき（別のウィンドウへ移った・取り込みが外れた）、そこまでを確定してドラッグを終える。 */
  const releaseDrag = () => {
    if (!active) return;
    const a = active;
    active = null;
    if (lastPointer) session.pointerUp({ ...lastPointer, button: a.button, eraser: a.eraser });
    else session.cancelDrag();
  };
  stage.addEventListener('lostpointercapture', (e) => {
    if (panning) {
      panning = null;
      stage.classList.remove('panning');
    }
    if (active && e.pointerId === active.id) releaseDrag();
  });
  const end = (e: PointerEvent) => {
    if (panning) {
      panning = null;
      stage.classList.remove('panning');
      return;
    }
    if (!active || e.pointerId !== active.id) return;
    const a = active;
    active = null;
    session.pointerUp(infoOf(e, a.button, a.eraser));
    focusTextInput();
  };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', (e) => {
    if (panning) return end(e);
    if (active && e.pointerId === active.id) {
      active = null;
      session.cancelDrag();
    }
  });
  stage.addEventListener('pointerleave', () => {
    view.hover = null;
    view.requestRender();
    coords.textContent = '';
  });
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    spacePending = false;
    if (e.ctrlKey) view.setZoom(stepZoom(view.zoom, e.deltaY < 0 ? 1 : -1), e);
    else if (e.shiftKey) view.panBy(-e.deltaY, 0);
    else view.panBy(0, -e.deltaY);
    syncCursorAttr();
    syncTextInput();
  }, { passive: false });

  // ---- キー（root で受ける。dialog には付けない） ----

  const ZOOM_KEYS: Record<string, number> = { '1': 1, '2': 2, '3': 4, '4': 8, '5': 16, '6': 32 };
  // ダイアログの中身（modal.root の capture）で受ける。フォーカスがキャンバスの外（チェックボックス・スライダー・余白）にあっても、
  // ショートカットが効き、Enter で［完了］が押されない
  modal.root.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const target = e.target as HTMLElement;
    const field = target.closest<HTMLElement>('input, select, textarea');
    const type = field instanceof HTMLInputElement ? field.type : '';
    // 文字を入力する欄と選択欄では、キーはその欄のもの。チェックボックスとスライダーでは、Space と矢印だけがその欄のもの
    if (field && (field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement || !['checkbox', 'range', 'radio', 'color', 'button'].includes(type))) return;
    if (field && (e.key === ' ' || e.key.startsWith('Arrow'))) return;
    // ツールの並びの上下の矢印は、並びの中で移る
    if (target.closest('.paint-tools') && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) return;
    if (target.closest('.paint-tabs') && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
    // レイヤーの一覧のキー（矢印・Home・End・Delete・F2・Enter・Space）は、一覧のもの（絵の選択を消したり、カーソルを動かしたりしない）。
    // Ctrl+Z などの、ほかのショートカットは通す
    if (target.closest('.paint-layer-list') && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Delete', 'Backspace', 'F2', 'Enter', ' '].includes(e.key) && !e.ctrlKey && !e.metaKey) return;
    // summary（［そのほか］の開閉）も、ボタンと同じく、Enter・Space はその要素のもの
    const onButton = target.closest('button, summary') !== null;
    // Enter・Space・矢印（カーソルの移動と描画）は、キャンバス（か、フォーカスがどこにもないとき）だけのもの。
    // チェックボックスやスライダーの上の Enter で、描いてしまわない
    const onStage = target === stage || target === document.body || target.classList.contains('modal');
    if (!onStage && (e.key === 'Enter' || e.key === ' ' || e.key.startsWith('Arrow'))) {
      if (e.key === 'Enter' && !onButton) e.preventDefault();
      return;
    }
    // Space は、ポインタと一緒ならパン、単独ならキーボードのカーソルの位置で描く。ボタンの上では、ボタンを押す（既定の動き）
    if (e.key === ' ' && !onButton) {
      e.preventDefault();
      spaceDown = true;
      stage.classList.add('space');
      // すぐには描かない。マウスのドラッグが続けばパン、何も続かずに離したら（カーソルを出しているときだけ）カーソルの位置で描く
      if (!e.repeat) {
        spacePending = true;
        spaceShift = e.shiftKey;
        spaceHadCursor = session.cursor !== null;
      }
      // カーソルを出していて、矢印で動かしながら押しているときは、押した位置から描き始める（下の矢印の処理で始める）
      return;
    }
    // Space を押したまま、ほかのキー（数字・ツールのキーなど）を使ったときは、離したときに描かない
    if (!['Shift', 'Control', 'Alt', 'Meta', ' '].includes(e.key) && !e.key.startsWith('Arrow')) spacePending = false;
    // Enter・Space でボタンを押す動きは、そのまま
    if (onButton && (e.key === 'Enter' || e.key === ' ')) return;
    const mod = e.ctrlKey || e.metaKey;
    const zoomTo = (z: number): boolean => {
      view.setZoom(z);
      return true;
    };
    let consumed = false;
    if (!mod && !e.altKey) {
      if (ZOOM_KEYS[e.key]) consumed = zoomTo(ZOOM_KEYS[e.key]!);
      else if (e.key === '0') consumed = (view.fit(), true);
      else if (e.key === '+' || e.key === '=') consumed = zoomTo(stepZoom(view.zoom, 1));
      else if (e.key === '-') consumed = zoomTo(stepZoom(view.zoom, -1));
    } else if (mod && (e.key === '=' || e.key === '+')) consumed = zoomTo(stepZoom(view.zoom, 1));
    else if (mod && e.key === '-') consumed = zoomTo(stepZoom(view.zoom, -1));
    if (consumed) {
      e.preventDefault();
      return;
    }
    // Space を押しながら矢印でカーソルを動かすときは、押した位置から描き始める
    // Space を押したまま矢印：カーソルが出ていなかったなら、矢印は動かすだけ（離したときにも描かない）
    if (spacePending && !spaceHadCursor && e.key.startsWith('Arrow')) spacePending = false;
    if (spacePending && spaceHadCursor && session.cursor !== null && e.key.startsWith('Arrow')) {
      spacePending = false;
      if (!cursorOffscreen()) session.key({ key: ' ', ctrl: false, shift: e.shiftKey, alt: false });
    }
    // カーソルが画面の外（パン・拡大で見えなくなった）なら、Enter では描かず、表示をカーソルへ寄せるだけにする
    if (e.key === 'Enter' && !mod && !session.doc.floating && cursorOffscreen()) {
      e.preventDefault();
      return;
    }
    const handled = session.key({ key: e.key, ctrl: mod, shift: e.shiftKey, alt: e.altKey, repeat: e.repeat });
    // カーソルを出すのは、キーボードのカーソルが実際に動いたり使われたとき（選択範囲を矢印で動かしただけ・浮いた選択を Enter で確定しただけでは出さない）
    // コピー・切り取りは、OS のクリップボードにも画像として入れる（ほかのアプリへ貼り付けられるように）
    if (handled && mod && (e.key === 'c' || e.key === 'C' || e.key === 'x' || e.key === 'X') && session.clipboard) void copyToOsClipboard(session.clipboard);
    // キャンバスの上の Enter は、［完了］を押さない（浮いた選択の確定だけ）
    if (handled || (e.key === 'Enter' && target === stage)) e.preventDefault();
  }, true);
  modal.root.addEventListener('keyup', (e) => {
    if (e.key === ' ') {
      spaceDown = false;
      stage.classList.remove('space');
    }
    if (e.key === ' ' && spacePending) {
      // Space だけを押して離した：カーソルを出していれば、その位置に 1 点（ツールを 1 回使う）
      spacePending = false;
      // カーソルが出ていなければ、カーソルを出すだけ（見えない場所には描かない）。出ていれば、その位置で使う
      if (stage === document.activeElement && !cursorOffscreen()) {
        session.key({ key: ' ', ctrl: false, shift: spaceShift, alt: false });
        session.keyUp(' ');
      }
      return;
    }
    if ((e.key === ' ' || e.key === 'Enter') && session.keyUp(e.key)) e.preventDefault();
  }, true);
  // フォーカスを持てない所（余白・見出し）を押したときは、フォーカスをキャンバスへ戻す（ショートカットが効き続けるように）
  modal.root.addEventListener('mousedown', (e) => {
    if ((e.target as HTMLElement).closest('input, select, textarea, button, a, [tabindex]')) return;
    e.preventDefault();
    stage.focus({ preventScroll: true });
  });

  // 貼り付け：OS のクリップボードの画像か、この画面の中でコピーした絵
  root.addEventListener('paste', (e) => {
    const target = e.target as HTMLElement;
    if (target.closest('input, textarea')) return;
    e.preventDefault();
    const file = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith('image/'));
    if (session.clipboard && (session.clipboardFresh || !file)) {
      session.pasteInternal();
      return;
    }
    if (file) void pasteImage(file);
  });
  // 別のアプリへ移ったあとは、OS のクリップボードの画像のほうが新しいかもしれない
  const onBlur = () => {
    session.clipboardFresh = false;
    // 別のウィンドウへ移ると、Space を離したことも、ポインタを離したことも届かない。押したままの状態を戻す
    spaceDown = false;
    spacePending = false;
    stage.classList.remove('space', 'panning');
    panning = null;
    releaseDrag();
    // キーボードで描いている途中なら、そこまでを確定する（次のクリックで、カーソルからの線が引かれないように）
    session.releaseKeyboard();
  };
  window.addEventListener('blur', onBlur);

  async function pasteImage(file: File): Promise<void> {
    try {
      const bmp = await createImageBitmap(file);
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(bmp, 0, 0);
      const data = ctx.getImageData(0, 0, c.width, c.height);
      session.pastePixels({ data: new Uint8ClampedArray(data.data), width: data.width, height: data.height });
    } catch {
      notify({ kind: 'error', message: t('貼り付けた画像を読み込めませんでした') });
    }
  }

  let clipboardWarned = false;
  /** 選択範囲（なければ全体）を、画像として OS のクリップボードに入れる。許可されない環境では、この画面の中の貼り付けだけになる。 */
  async function copyToOsClipboard(px: Pixels): Promise<void> {
    try {
      const blob = new Blob([encodePng(px)], { type: 'image/png' });
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    } catch {
      if (clipboardWarned) return;
      clipboardWarned = true;
      notify({ kind: 'warning', message: t('ほかのアプリ用のクリップボードにはコピーできませんでした。この画面の中では貼り付けられます') });
    }
  }

  function showHelp(): void {
    const rows: [string, string][] = [
      ['P / B / E / G / I', t('鉛筆 / ブラシ / 消しゴム / 塗りつぶし / スポイト')],
      ['Shift+G', t('グラデーション（G で塗りつぶしに戻る）')],
      ['S / T', t('スタンプ / 文字（置いている間は、矢印で動かし、[ ] で大きさ、, . で回転、Enter で確定、Delete で捨てる）')],
      ['L / R / O', t('直線 / 四角形 / 楕円（Shift で 45°・正方形・正円）')],
      ['M / Shift+M / Shift+L / W', t('四角形の選択 / 楕円の選択 / なげなわ / 自動選択（Shift で足す、Alt で引く）')],
      ['[ / ]', t('いまのツールの太さを 1 小さく / 大きく')],
      ['Shift+[ / Shift+]', t('太さを、よく使う太さのひとつ前 / ひとつ後へ')],
      ['/', t('透明部分を守る（塗り絵）の入・切')],
      ['Y', t('対称（左右・上下）の切り替え：なし → 左右 → 上下 → 両方')],
      ['X / D', t('前景色と背景色を入れ替え / 既定の色に戻す')],
      ['Ctrl+Z / Ctrl+Y', t('元に戻す / やり直す')],
      ['Ctrl+A / Ctrl+D', t('すべて選択 / 選択を解除')],
      ['Ctrl+C / X / V', t('コピー / 切り取り / 貼り付け（選択がなければ全体をコピー）')],
      ['Ctrl+Shift+C', t('見たままの絵（レイヤーを重ねた絵）をコピー')],
      ['Ctrl+Shift+N / Ctrl+J / Ctrl+E', t('レイヤー：新しいレイヤー / 複製 / 下と結合')],
      ['Ctrl+[ / Ctrl+]', t('レイヤー：作業中のレイヤーを下へ / 上へ動かす')],
      ['Alt+[ / Alt+]', t('作業中のレイヤーを、下 / 上のものに替える（レイヤーの一覧では、矢印・Home・End・Space で表示の切り替え・Enter か F2 で名前・Delete で削除・Alt+矢印で並べ替え）')],
      ['Delete', t('選択範囲を消す')],
      ['← ↑ → ↓', t('キーボードのカーソルを動かす（選択があるときは選択範囲を動かす。Ctrl でいつもカーソル。Shift で 4 ドット）')],
      ['Enter / Space', t('カーソルの位置で描く（押している間。矢印で動かすと線になる。Shift で前の点から直線）')],
      ['Esc', t('プレビュー・ドラッグの取り消し → 置いているもの・浮いた選択の確定 → 選択の解除 → 閉じる確認の順（日本語の変換中は変換のもの。レイヤーの名前を直しているときは、その入力をやめる）')],
      [t('Space + ドラッグ'), t('画面を動かす（中ボタンのドラッグ、ホイールでも）')],
      ['1〜6 / 0 / + / -', t('拡大（1・2・4・8・16・32 倍）/ 全体 / 拡大 / 縮小')],
    ];
    const m = openModal(t('ショートカットの一覧'), h('table', { class: 'paint-help' }, h('tbody', null, rows.map(([k, v]) => h('tr', null, h('th', null, h('kbd', null, k)), h('td', null, v))))), {
      size: 'sm',
      footer: [h('button', { type: 'button', 'data-initial-focus': '', onclick: () => m.close() }, t('閉じる'))],
    });
  }

  async function finish(): Promise<void> {
    // 色の変更をプレビューしたままなら、適用するか尋ねる（黙って捨てない）
    if (session.preview) {
      const effect = session.previewEffect;
      const a = await ask(effect ? t('縁取り・影をプレビューしたままです') : t('色の変更をプレビューしたままです'), effect ? t('プレビュー中の縁取り・影を適用して完了しますか？') : t('プレビュー中の色の変更を適用して完了しますか？'), [
        { value: 'apply', label: t('適用して完了'), primary: true },
        { value: 'skip', label: t('適用せずに完了') },
        { value: 'cancel', label: t('戻る') },
      ]);
      if (a === 'apply') session.commitPreview(effect ? t('縁取り・影') : t('色の変更'));
      else if (a === 'skip') session.setPreview(null);
      else return;
    }
    // 置いているもの（スタンプ・文字）は、プレビューの確認のあとで確定する（出力にそのまま入る。先に確定すると、プレビューが黙って捨てられる）
    session.commitPlaced();
    // 浮いた選択も重ねた、見たままの絵（合成）と、レイヤーを返す。絵とレイヤーは同じ複製から作る（チャンクと絵が必ず同じ状態から作られる）
    // onDone が false を返したら（確認で「戻る」・断られた）、描いた絵を残して画面を開いたままにする
    const accepted = await o.onDone({ ...session.doneResult(), canvas: canvasSize() });
    if (accepted === false) return;
    modal.close();
  }

  updateUi();
  updateZoomUi();
  return modal;
}
