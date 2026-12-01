// ペイント画面の右の列と、上の道具の行の、ツールごとの設定・選択範囲の色・画像の操作（第 2 段階）。DOM の組み立てだけで、
// 絵の処理は session.ts と adjust.ts にある（ここは、値を集めて session に渡す）。

import { h } from '../../dom';
import { t } from '../../i18n';
import {
  adjustHsl, grayscaleMasked, invertColorsMasked, makeTransparentMasked, monochromeMasked, opacityMasked, replaceColorMasked, type ColorOp,
} from './adjust';
import { parseRgba, rgbaToHex, type Rgba } from './color';
import type { CanvasSize } from './doc';
import { strokeSample, SAMPLE_SIZE } from './sample';
import { GRADIENT_KINDS, type GradientEnd, type GradientKind } from './gradient';
import { OUTLINE_SHAPES, OUTLINE_WIDTH_MAX, SHADOW_BLUR_MAX, SHADOW_OFFSET_MAX, outlineLayer, outlineOp, shadowLayer, shadowOp, type EffectLayerMaker, type OutlineShape } from './effects';
import { MIRROR_MODES, type MirrorMode } from './mirror';
import type { PaintSession, ToolId } from './session';
import { STABILIZER_LEVELS, type StabilizerLevel } from './stabilizer';
import { maxSize, sizePresets, type SizeKind } from './sizes';
import { SMOOTH_LEVELS, type SmoothLevel } from './stroke';
import type { ShapeFill } from './stroke';
import type { ResizeMode } from './transform';

/**
 * 「対象：…」の表示。レイヤーが 1 枚のときは、これまでと同じ文言。2 枚以上のときは、どのレイヤーに効くかを出す（SPEC §31.13）：
 * 色の変更は作業中のレイヤーの選択範囲（なければ、そのレイヤー全体）。反転・回転・キャンバスの操作（allLayers）は、選択がなければ全レイヤー。
 */
function scopeText(session: PaintSession, allLayers: boolean): string {
  const sel = session.doc.selection !== null || session.doc.floating !== null;
  if (session.layerTotal < 2) return sel ? t('対象：選択範囲') : t('対象：絵の全体（選択がないとき）');
  const name = session.layerRows[session.activeLayer]!.name;
  if (sel) return t('対象：レイヤー「{name}」の選択範囲', { name });
  return allLayers ? t('対象：全レイヤー（選択がないとき）。縁取り・影は、作業中のレイヤー') : t('対象：レイヤー「{name}」の全体（選択がないとき）', { name });
}

export interface Panel {
  el: HTMLElement;
  /** session の状態に表示を合わせる。 */
  sync(): void;
}

const small = (text: string, title: string, onclick: () => void): HTMLButtonElement =>
  h('button', { type: 'button', class: 'small', title, onclick }, text) as HTMLButtonElement;

/** スライダー＋数値の入力欄（同じ値を 2 か所から変えられる）。 */
function sliderRow(label: string, min: number, max: number, value: number, onInput: (v: number) => void, title?: string): { el: HTMLElement; set(v: number): void; get(): number } {
  const range = h('input', { type: 'range', min, max, value, 'aria-label': label, title }) as HTMLInputElement;
  const num = h('input', { type: 'number', min, max, value, class: 'paint-num', 'aria-label': t('{name}の数値', { name: label }) }) as HTMLInputElement;
  const set = (v: number) => {
    const c = Math.min(max, Math.max(min, Math.round(v)));
    range.value = String(c);
    num.value = String(c);
  };
  range.addEventListener('input', () => {
    num.value = range.value;
    onInput(Number(range.value));
  });
  num.addEventListener('input', () => {
    if (num.value.trim() === '' || Number.isNaN(Number(num.value))) return;
    set(Number(num.value));
    onInput(Number(range.value));
  });
  return { el: h('label', { class: 'paint-slider' }, h('span', { class: 'paint-slider-label' }, label), range, num), set, get: () => Number(range.value) };
}

/** 色の入力（色見本＋ #RRGGBB の欄）。 */
export function colorField(label: string, initial: Rgba | null, onChange: (c: Rgba) => void): { el: HTMLElement; set(c: Rgba | null): void } {
  const swatch = h('span', { class: 'paint-mini-swatch' });
  const input = h('input', { type: 'text', class: 'paint-hex', placeholder: '#RRGGBB', 'aria-label': label, maxlength: 9 }) as HTMLInputElement;
  const set = (c: Rgba | null) => {
    swatch.style.background = c && c.a > 0 ? `rgb(${c.r}, ${c.g}, ${c.b})` : '';
    input.value = c ? (rgbaToHex(c)?.slice(0, 7) ?? '') : '';
  };
  input.addEventListener('change', () => {
    const c = parseRgba(input.value);
    if (c) {
      set(c);
      onChange(c);
    } else input.setAttribute('aria-invalid', 'true');
  });
  input.addEventListener('input', () => input.removeAttribute('aria-invalid'));
  set(initial);
  return { el: h('span', { class: 'paint-color-field', title: label }, swatch, input), set };
}

// ---- ツールごとの設定（道具の行） ----

export function buildToolSettings(session: PaintSession): Panel {
  const s = () => session.settings;
  const group = (tools: ToolId[], ...children: HTMLElement[]) => ({ el: h('div', { class: 'paint-settings' }, children), tools });
  const check = (text: string, title: string, onchange: (v: boolean) => void) => {
    const box = h('input', { type: 'checkbox', onchange: () => onchange(box.checked) }) as HTMLInputElement;
    return { box, el: h('label', { class: 'check', title }, box, text) };
  };

  const penSize = sizeControl(session, 'pen');
  const round = check(t('丸い筆先'), t('筆先を丸くします'), (v) => session.setSettings({ round: v }));
  const brushSize = sizeControl(session, 'brush');
  const hardness = sliderRowLite(t('硬さ'), 0, 100, 100, (v) => session.setSettings({ hardness: v }), t('100 は縁までくっきり。小さいほど縁がやわらかくなります（なめらかさとは別の設定です）'));
  const smoothBrush = smoothControl(session);
  const smoothShape = smoothControl(session);
  const shapeSize = sizeControl(session, 'shape');
  const fill = h('select', { 'aria-label': t('塗り'), title: t('線だけ、塗りだけ、線と塗りの両方。線は前景色、塗りは背景色です（右ボタンのドラッグは逆）。背景色が透明のときは、線と塗りでも塗りは付きません'), onchange: (e: Event) => session.setSettings({ shapeFill: (e.target as HTMLSelectElement).value as ShapeFill }) },
    h('option', { value: 'outline' }, t('線だけ')), h('option', { value: 'fill' }, t('塗りだけ')), h('option', { value: 'both' }, t('線と塗り'))) as HTMLSelectElement;
  const tol = sliderRowLite(t('許容差'), 0, 100, 0, (v) => session.setSettings({ tolerance: v }), t('0 は同じ色だけ。上げると近い色もまとめて扱います'));
  const contig = check(t('つながった所だけ'), t('クリックした所とつながった範囲だけにします。切ると、絵の全体から同じ色を探します'), (v) => session.setSettings({ contiguous: v }));
  const gradKind = h('select', { 'aria-label': t('グラデーションの種類'), title: t('線形：始点から終点へ。円形：始点を中心に、終点までを半径とします'), dataset: { gradientKind: '' },
    onchange: () => session.setSettings({ gradientKind: gradKind.value as GradientKind }) },
  GRADIENT_KINDS.map((k) => h('option', { value: k }, k === 'linear' ? t('線形') : t('円形')))) as HTMLSelectElement;
  const gradEnd = h('select', { 'aria-label': t('グラデーションの色'), title: t('前景色から、背景色へ、または前景色のまま透明へ変わります（背景色が透明なら、どちらも透明へ）'), dataset: { gradientEnd: '' },
    onchange: () => session.setSettings({ gradientEnd: gradEnd.value as GradientEnd }) },
  h('option', { value: 'secondary' }, t('前景色 → 背景色')), h('option', { value: 'transparent' }, t('前景色 → 透明'))) as HTMLSelectElement;
  const gradDither = h('select', { 'aria-label': t('グラデーションの段'), title: t('なめらか：色を少しずつ変えます。ディザ：2 色を細かい点で混ぜます（16 × 16 など、段が目立つ小さな絵やドット絵向き）'), dataset: { gradientDither: '' },
    onchange: () => session.setSettings({ gradientDither: gradDither.value === 'dither' }) },
  h('option', { value: 'smooth' }, t('なめらか')), h('option', { value: 'dither' }, t('ディザ（ドット絵向き）'))) as HTMLSelectElement;
  const opacity = sliderRowLite(t('不透明度'), 0, 100, 100, (v) => session.setSettings({ opacity: v }), t('描く色の濃さ。100 で不透明、小さいほど下の色が透けます'));

  const groups = [
    group(['pencil', 'eraser'], penSize.el, round.el),
    group(['brush'], brushSize.el, hardness.el, smoothBrush.el),
    group(['line', 'rect', 'ellipse'], shapeSize.el, h('label', { class: 'paint-shape-fill' }, t('塗り'), fill), smoothShape.el),
    group(['fill', 'wand'], tol.el, contig.el),
    group(['gradient'], gradKind, gradEnd, gradDither),
    group(['pencil', 'brush', 'eraser', 'fill', 'gradient', 'line', 'rect', 'ellipse'], opacity.el),
  ];

  return {
    el: h('div', { class: 'paint-tool-settings-inner' }, groups.map((g) => g.el)),
    sync() {
      for (const g of groups) g.el.hidden = !g.tools.includes(session.tool);
      penSize.sync();
      brushSize.sync();
      shapeSize.sync();
      smoothBrush.sync();
      smoothShape.sync();
      round.box.checked = s().round;
      hardness.set(s().hardness);
      fill.value = s().shapeFill;
      tol.set(s().tolerance);
      contig.box.checked = s().contiguous;
      opacity.set(s().opacity);
      gradKind.value = s().gradientKind;
      gradEnd.value = s().gradientEnd;
      gradDither.value = s().gradientDither ? 'dither' : 'smooth';
    },
  };
}

const SIZE_LABEL: Record<SizeKind, () => string> = { pen: () => t('太さ'), brush: () => t('太さ'), shape: () => t('線の太さ') };

/**
 * 太さの選び方（SPEC §25.18）。よく使う太さのボタン・スライダー・数値の欄（− ＋）・実寸の見本を並べる。どれから変えても同じ値になる。
 * ボタンはキャンバスの大きさごとに変わる。見本は、いまのツールの設定そのままの画素で描く。
 */
function sizeControl(session: PaintSession, kind: SizeKind): Panel {
  const get = () => (kind === 'pen' ? session.settings.size : kind === 'brush' ? session.settings.brushSize : session.settings.shapeWidth);
  const set = (n: number) => session.setSettings(kind === 'pen' ? { size: n } : kind === 'brush' ? { brushSize: n } : { shapeWidth: n });
  const label = SIZE_LABEL[kind]();
  const presets = h('div', { class: 'paint-presets', role: 'group', 'aria-label': t('よく使う{name}', { name: label }) });
  const range = h('input', { type: 'range', min: 1, max: 8, value: 1, 'aria-label': label, title: t('太さを変えます。[ ] キーで 1 ずつ、Shift+[ ] で、よく使う太さへ動かせます'), oninput: () => set(Number(range.value)) }) as HTMLInputElement;
  const num = h('input', { type: 'number', min: 1, max: 8, value: 1, class: 'paint-num paint-size-num', 'aria-label': t('{name}の数値', { name: label }), oninput: () => {
    if (num.value.trim() === '' || Number.isNaN(Number(num.value))) return;
    set(Number(num.value));
  }, onchange: () => {
    // 欄を離れたとき、範囲の外や空の値を、いまの値に戻す
    num.value = String(get());
  } }) as HTMLInputElement;
  const minus = h('button', { type: 'button', class: 'icon-button paint-step', title: t('太さを 1 小さくします ([)'), 'aria-label': t('太さを 1 小さくする'), onclick: () => set(get() - 1) }, '−') as HTMLButtonElement;
  const plus = h('button', { type: 'button', class: 'icon-button paint-step', title: t('太さを 1 大きくします (])'), 'aria-label': t('太さを 1 大きくする'), onclick: () => set(get() + 1) }, '+') as HTMLButtonElement;
  const sample = h('canvas', { class: 'paint-sample', width: SAMPLE_SIZE, height: SAMPLE_SIZE, role: 'img', 'aria-label': t('いまの設定で描かれる線の実寸の見本'), title: t('いまの設定（太さ・筆先・硬さ・なめらかさ・不透明度）で描かれる線の、実寸の見本です') }) as HTMLCanvasElement;
  const live = h('span', { class: 'sr-only', 'aria-live': 'polite' });
  let builtFor = '';
  let lastShown = -1;
  return {
    el: h('div', { class: 'paint-size' },
      h('span', { class: 'paint-size-label' }, label),
      presets,
      h('div', { class: 'paint-size-fine' }, minus, num, plus, range),
      sample, live),
    sync() {
      const cv = session.doc.size;
      const key = `${cv}`;
      const list = sizePresets(kind, cv);
      if (builtFor !== key) {
        builtFor = key;
        presets.replaceChildren(...list.map((n) => h('button', { type: 'button', class: 'paint-preset', dataset: { size: String(n) }, title: t('太さ {n}', { n }), 'aria-label': t('太さ {n}', { n }), onclick: () => set(n) }, String(n))));
        const max = maxSize(kind, cv);
        range.max = String(max);
        num.max = String(max);
      }
      const v = get();
      for (const b of presets.children) b.setAttribute('aria-pressed', String(Number((b as HTMLElement).dataset['size']) === v));
      range.value = String(v);
      if (document.activeElement !== num) num.value = String(v);
      minus.disabled = v <= 1;
      plus.disabled = v >= maxSize(kind, cv);
      range.setAttribute('aria-valuetext', t('太さ {n}', { n: v }));
      // 現在値の読み上げ（値が変わったときだけ）
      if (v !== lastShown) {
        lastShown = v;
        live.textContent = t('太さ {n}', { n: v });
      }
      drawSample(session, sample);
    },
  };
}

/** 見本の canvas に、いまのツールの見本を出す（拡大はしない。CSS で整数倍にして、にじませない）。 */
function drawSample(session: PaintSession, canvas: HTMLCanvasElement): void {
  const px = strokeSample(session.tool, session.settings, session.tool === 'eraser' || session.primary.a === 0 ? { r: 0x42, g: 0x42, b: 0x42, a: 255 } : session.primary);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!px) return;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(px.data), px.width, px.height), 0, 0);
}

const SMOOTH_NAME: Record<SmoothLevel, () => string> = { 0: () => t('なし'), 1: () => t('弱'), 2: () => t('中'), 3: () => t('強') };
const SMOOTH_TIP: Record<SmoothLevel, () => string> = {
  0: () => t('縁をぼかさず、ドットのままにします（ドット絵向き）'),
  1: () => t('縁を約 0.5 ドット分だけぼかします'),
  2: () => t('縁を約 1 ドット分ぼかします'),
  3: () => t('縁を約 1.75 ドット分、柔らかくぼかします'),
};

/**
 * なめらかさの段階（なし／弱／中／強）。ブラシ・直線・四角形・楕円の縁のぼかし幅を変える。ブラシの「硬さ」とは別の設定。
 * 選んだ段階は次回も覚える（paintDialog.ts が保存する）。
 */
export function smoothControl(session: PaintSession): Panel {
  const buttons = SMOOTH_LEVELS.map((lv) => h('button', { type: 'button', class: 'paint-smooth-btn', dataset: { smooth: String(lv) }, 'aria-pressed': 'false',
    title: t('なめらかさ：{name}。{tip}', { name: SMOOTH_NAME[lv](), tip: SMOOTH_TIP[lv]() }), onclick: () => session.setSettings({ smooth: lv }) }, SMOOTH_NAME[lv]()) as HTMLButtonElement);
  return {
    el: h('div', { class: 'paint-smooth' }, h('span', { class: 'paint-size-label' }, t('なめらか')), h('div', { class: 'segmented', role: 'group', 'aria-label': t('なめらかさの段階') }, buttons)),
    sync() {
      for (const b of buttons) b.setAttribute('aria-pressed', String(Number(b.dataset['smooth']) === session.settings.smooth));
    },
  };
}

const STAB_TIP: Record<StabilizerLevel, () => string> = {
  0: () => t('補正しません（マウスやペンの動きのまま）'),
  1: () => t('細かいふらつきを少し抑えます'),
  2: () => t('ふらつきをかなり抑えます。線がポインタより少し遅れてついてきます'),
  3: () => t('強く抑えます。ゆっくり、なめらかな線を引きたいとき向き。線はポインタより遅れてついてきます'),
};

/**
 * 手ぶれ補正の段階（なし／弱／中／強）。鉛筆・ブラシ・消しゴムの線のふらつきを抑える（SPEC §26.3）。
 * 「なめらか」（縁のぼやけ）とは別の設定。強いほど線はポインタより遅れるが、離したときは、離した位置まで引く。
 */
export function buildStabilizerControl(session: PaintSession): Panel {
  // 4 つのボタンではなく選択欄にし、ツールごとに変わる道具の行ではなく、上の行（対称の隣）に置く。
  // ブラシの道具の行は、太さ・硬さ・なめらか・不透明度ですでに幅がいっぱいで、英語では 1 行に収まらず、ツールを替えるとキャンバスが動くため
  const select = h('select', { class: 'paint-stab', 'aria-label': t('手ぶれ補正の段階'), dataset: { stabilizerSelect: '' },
    onchange: () => session.setSettings({ stabilizer: Number(select.value) as StabilizerLevel }) },
  STABILIZER_LEVELS.map((lv) => h('option', { value: String(lv), title: STAB_TIP[lv]() }, SMOOTH_NAME[lv]()))) as HTMLSelectElement;
  return {
    el: h('label', { class: 'paint-smooth', title: t('線のふらつきを抑えます。強いほどなめらかになり、ポインタより少し遅れて線が付いてきます。離すと、離した位置まで引きます') },
      h('span', { class: 'paint-size-label' }, t('手ぶれ補正')), select),
    sync() {
      select.value = String(session.settings.stabilizer);
      select.title = t('手ぶれ補正：{name}。{tip}', { name: SMOOTH_NAME[session.settings.stabilizer](), tip: STAB_TIP[session.settings.stabilizer]() });
    },
  };
}

const MIRROR_NAME: Record<MirrorMode, () => string> = { off: () => t('なし'), h: () => t('左右'), v: () => t('上下'), both: () => t('両方') };
const MIRROR_TIP: Record<MirrorMode, () => string> = {
  off: () => t('対称に描きません'),
  h: () => t('左右対称：縦の軸で折り返して、反対側にも同じ形を描きます'),
  v: () => t('上下対称：横の軸で折り返して、反対側にも同じ形を描きます'),
  both: () => t('左右と上下の両方：4 か所に同じ形を描きます'),
};

/**
 * 対称（ミラー）の向きと、軸の位置（SPEC §26.2）。鉛筆・ブラシ・消しゴム・直線・四角形・楕円・塗りつぶしに効く。Y キーでも切り替える。
 * 軸は 0.5 刻みの数値で動かす（キャンバスの上でドラッグはしない。描く操作とぶつかるため）。軸はキャンバスに点線で出る。
 */
export function buildMirrorControl(session: PaintSession): Panel {
  // 上の行が、軸の入力欄が出ても 1 行に収まるよう、選択欄にする（Y キーでも切り替わる）
  const select = h('select', { class: 'paint-mirror-select', 'aria-label': t('対称の向き'), dataset: { mirrorSelect: '' },
    onchange: () => session.setMirror(select.value as MirrorMode) },
  MIRROR_MODES.map((m) => h('option', { value: m, title: MIRROR_TIP[m]() }, MIRROR_NAME[m]()))) as HTMLSelectElement;
  const axisInput = (label: string, key: 'x2' | 'y2') => {
    const input = h('input', { type: 'number', class: 'paint-num paint-axis', step: 0.5, min: 0.5, 'aria-label': label, title: `${label}（0.5 ${t('刻み')}）` }) as HTMLInputElement;
    input.addEventListener('input', () => {
      if (input.value.trim() === '' || Number.isNaN(Number(input.value))) return;
      session.setMirrorAxis({ [key]: Math.round(Number(input.value) * 2) });
    });
    input.addEventListener('change', () => {
      input.value = String(session.mirrorAxis[key] / 2);
    });
    return input;
  };
  const xIn = axisInput(t('縦の軸の位置（x）'), 'x2');
  const yIn = axisInput(t('横の軸の位置（y）'), 'y2');
  const xLabel = h('label', { class: 'paint-axis-field' }, 'x', xIn);
  const yLabel = h('label', { class: 'paint-axis-field' }, 'y', yIn);
  const reset = h('button', { type: 'button', class: 'small paint-axis-reset', title: t('軸を中央に戻します'), onclick: () => session.resetMirrorAxis() }, t('中央')) as HTMLButtonElement;
  const axisBox = h('span', { class: 'paint-axis', hidden: true }, h('span', { class: 'muted small' }, t('軸')), xLabel, yLabel, reset);
  return {
    el: h('div', { class: 'paint-mirror', role: 'group', 'aria-label': t('対称（ミラー）'), title: t('対称：なし・左右・上下・両方（Y キーでも切り替わります）') },
      h('span', { class: 'paint-size-label' }, t('対称')), select, axisBox),
    sync() {
      const m = session.mirror;
      select.value = m;
      select.title = `${t('対称')}：${MIRROR_NAME[m]()}。${MIRROR_TIP[m]()}`;
      axisBox.hidden = m === 'off';
      xLabel.hidden = m === 'v';
      yLabel.hidden = m === 'h';
      const max = session.doc.size - 0.5;
      xIn.max = yIn.max = String(max);
      if (document.activeElement !== xIn) xIn.value = String(session.mirrorAxis.x2 / 2);
      if (document.activeElement !== yIn) yIn.value = String(session.mirrorAxis.y2 / 2);
    },
  };
}

/** ラベル・スライダー・値（道具の行の中の、小さなもの）。 */
function sliderRowLite(label: string, min: number, max: number, value: number, onInput: (v: number) => void, title: string): { el: HTMLElement; set(v: number): void } {
  const range = h('input', { type: 'range', min, max, value, 'aria-label': label, title, oninput: () => {
    out.textContent = range.value;
    onInput(Number(range.value));
  } }) as HTMLInputElement;
  const out = h('span', { class: 'paint-tol-value' }, String(value));
  return { el: h('label', { title }, label, range, out), set: (v) => { range.value = String(v); out.textContent = String(v); } };
}

// ---- 選択範囲の色 ----

export interface AdjustHooks {
  /** 次にキャンバスをクリックした色を、cb に渡す（スポイト）。 */
  pickFromCanvas(cb: (c: Rgba) => void): void;
}

export function buildAdjustPanel(session: PaintSession, hooks: AdjustHooks): Panel & { reset(): void; setFrom(c: Rgba): void } {
  const scope = h('p', { class: 'paint-scope muted small', role: 'status' });
  const hsl = { hue: 0, saturation: 0, lightness: 0 };
  const rep: { from: Rgba | null; to: Rgba; tolerance: number } = { from: null, to: { r: 0, g: 112, b: 192, a: 255 }, tolerance: 10 };
  let opacityPct = 100;

  const preview = (op: ColorOp | null) => session.setPreview(op);
  // 適用のとき、スライダーを戻す処理（reset）が先に走っても変わらないよう、値は作る時点で写しておく
  const hslOp = (): ColorOp => {
    const v = { ...hsl };
    return (px, m) => adjustHsl(px, m, v);
  };
  const hslNeutral = () => hsl.hue === 0 && hsl.saturation === 0 && hsl.lightness === 0;
  const hueRow = sliderRow(t('色相'), -180, 180, 0, (v) => { hsl.hue = v; preview(hslNeutral() ? null : hslOp()); }, t('色相を回します（−180〜180°）'));
  const satRow = sliderRow(t('彩度'), -100, 100, 0, (v) => { hsl.saturation = v; preview(hslNeutral() ? null : hslOp()); }, t('鮮やかさ（今の彩度に掛けます）。−100 で灰色、+100 で 2 倍。灰色は変わりません'));
  const lightRow = sliderRow(t('明るさ'), -100, 100, 0, (v) => { hsl.lightness = v; preview(hslNeutral() ? null : hslOp()); }, t('−100 で黒、100 で白に近づけます'));

  const repOp = (): ColorOp | null => {
    if (!rep.from) return null;
    const { from, to, tolerance } = rep;
    return (px, m) => replaceColorMasked(px, m, from, to, tolerance);
  };
  const fromField = colorField(t('置き換える前の色'), null, (c) => { rep.from = c; preview(repOp()); });
  const toField = colorField(t('置き換えたあとの色'), rep.to, (c) => { rep.to = c; preview(repOp()); });
  const tolRow = sliderRow(t('許容差'), 0, 100, rep.tolerance, (v) => { rep.tolerance = v; preview(repOp()); }, t('0 は同じ色だけ。上げると近い色（縁の混ざった色も）まで置き換えます'));
  const needFrom = () => {
    if (rep.from) return true;
    session.onAnnounce(t('置き換える前の色を選んでください'));
    return false;
  };

  const opacityOp = (): ColorOp => {
    const pct = opacityPct;
    return (px, m) => opacityMasked(px, m, pct);
  };
  const opRow = sliderRow(t('不透明度'), 0, 100, 100, (v) => { opacityPct = v; preview(opacityPct === 100 ? null : opacityOp()); }, t('今の濃さの何 % にするか。0 で透明になります'));

  const reset = () => {
    hsl.hue = hsl.saturation = hsl.lightness = 0;
    hueRow.set(0);
    satRow.set(0);
    lightRow.set(0);
    opacityPct = 100;
    opRow.set(100);
  };
  const apply = (label: string, op: ColorOp) => {
    session.applyColor(label, op);
    reset();
  };

  const section = (title: string, ...children: (HTMLElement | null)[]) => h('section', { class: 'paint-section' }, h('h3', null, title), children);
  const el = h('div', { class: 'paint-adjust' },
    scope,
    section(t('色相・彩度・明るさ'), h('p', { class: 'muted small paint-gray-hint' }, t('灰色は、色相・彩度では変わりません')), hueRow.el, satRow.el, lightRow.el,
      h('div', { class: 'paint-actions' },
        small(t('適用'), t('選択範囲（なければ全体）に、この色の変更を適用します'), () => { if (!hslNeutral()) apply(t('色相・彩度・明るさ'), hslOp()); }),
        small(t('取り消し'), t('プレビューをやめて、スライダーを元に戻します'), () => { reset(); preview(null); }))),
    section(t('色の置き換え'),
      h('div', { class: 'paint-replace-row' }, h('span', { class: 'paint-slider-label' }, t('元の色')), fromField.el,
        small(t('絵から取る'), t('絵の中の色をクリックして、置き換える前の色にします'), () => hooks.pickFromCanvas((c) => { rep.from = c; fromField.set(c); preview(repOp()); })),
        small(t('前景色'), t('前景色を、置き換える前の色にします'), () => { rep.from = { ...session.primary }; fromField.set(rep.from); preview(repOp()); })),
      h('div', { class: 'paint-replace-row' }, h('span', { class: 'paint-slider-label' }, t('新しい色')), toField.el,
        small(t('前景色'), t('前景色を、置き換えたあとの色にします'), () => { rep.to = { ...session.primary }; toField.set(rep.to); preview(repOp()); })),
      tolRow.el,
      h('div', { class: 'paint-actions' },
        small(t('適用'), t('元の色に近い色を、新しい色に置き換えます。縁の半透明にも、近さに応じて効きます'), () => { const op = repOp(); if (needFrom() && op) apply(t('色の置き換え'), op); }),
        small(t('この色を透明にする'), t('元の色に近い色を透明にします（背景を抜くときに使います）'), () => {
          if (!needFrom()) return;
          const { from, tolerance } = rep;
          apply(t('この色を透明にする'), (px, m) => makeTransparentMasked(px, m, from!, tolerance));
        }))),
    // 使う回数が少ないので、折りたたんでおく（768px の高さでも、スクロールを減らすため）
    h('details', { class: 'paint-section paint-more', ontoggle: (e: Event) => {
      // 開いたとき、中身が見える位置までスクロールする
      const d = e.target as HTMLDetailsElement;
      if (d.open) d.lastElementChild?.scrollIntoView({ block: 'nearest' });
    } }, h('summary', null, t('そのほか')),
      h('div', { class: 'paint-actions' },
        small(t('単色化'), t('絵のシルエットを、前景色の 1 色にします（アルファは保ちます）'), () => {
          const c = { ...session.primary };
          apply(t('単色化'), (px, m) => monochromeMasked(px, m, c));
        }),
        small(t('色の反転'), t('色を反転します（アルファは保ちます）'), () => apply(t('色の反転'), invertColorsMasked)),
        small(t('グレースケール'), t('明るさだけの灰色にします'), () => apply(t('グレースケール'), grayscaleMasked))),
      opRow.el,
      h('div', { class: 'paint-actions' }, small(t('不透明度を適用'), t('選択範囲（なければ全体）の濃さを、スライダーの割合にします'), () => { if (opacityPct !== 100) apply(t('不透明度'), opacityOp()); }))));

  return {
    el,
    reset,
    setFrom(c) {
      rep.from = c;
      fromField.set(c);
      preview(repOp());
    },
    sync() {
      scope.textContent = scopeText(session, false);
    },
  };
}

// ---- 画像・選択の操作 ----

export interface ImageHooks {
  /** キャンバスの大きさが変わったあとに、表示を合わせる。 */
  afterResize(): void;
}

/** 縁取り・影（SPEC §27.3）。値を変えるとプレビュー（見た目だけ）に出て、［適用］で 1 手になる。透明部分を守るは効かない。 */
function buildEffectsSection(session: PaintSession): Panel {
  // 区画を開いているか。ダイアログごとに閉じた状態から始め、開いている間（同じ画面の中）は覚える
  let fxOpen = false;
  const outline: { width: number; shape: OutlineShape; color: Rgba } = { width: 1, shape: 'corner', color: { r: 255, g: 255, b: 255, a: 255 } };
  const shadow = { dx: 1, dy: 1, color: { r: 0, g: 0, b: 0, a: 255 } as Rgba, opacity: 40, blur: 0 };
  /** 新しいレイヤーに作る（作業中のレイヤーの下。既定は入。SPEC §31.15）。切ると、これまでどおり、作業中のレイヤーの中に重ねて書く。 */
  let toNewLayer = true;
  /** いま出しているプレビューの種類（［新しいレイヤーに作る］を切り替えたとき、同じものを出し直す）。 */
  let shown: 'outline' | 'shadow' | null = null;
  const outlineOpNow = () => outlineOp(outline.width, outline.shape, { ...outline.color });
  const shadowOpNow = () => shadowOp(shadow.dx, shadow.dy, { ...shadow.color }, shadow.opacity, shadow.blur);
  const outlineMakerNow = (): EffectLayerMaker => outlineLayer(outline.width, outline.shape, { ...outline.color });
  const shadowMakerNow = (): EffectLayerMaker => shadowLayer(shadow.dx, shadow.dy, { ...shadow.color }, shadow.opacity, shadow.blur);
  // プレビューを断られたとき（preview が null のまま）は、見える形でも知らせる
  const showPreview = (op: ReturnType<typeof outlineOpNow>, kind: 'outline' | 'shadow') => {
    shown = kind;
    session.setEffectPreview(op, toNewLayer ? { make: kind === 'outline' ? outlineMakerNow() : shadowMakerNow(), name: kind === 'outline' ? t('縁取り') : t('影') } : null);
    refused.hidden = session.preview !== null;
  };
  const previewOutline = () => showPreview(outlineOpNow(), 'outline');
  const previewShadow = () => showPreview(shadowOpNow(), 'shadow');

  const widthRow = sliderRow(t('太さ'), 1, OUTLINE_WIDTH_MAX, outline.width, (v) => { outline.width = v; previewOutline(); }, t('縁取りの太さ（画素）'));
  const shapeSel = h('select', { 'aria-label': t('縁取りの形'), title: t('角まで：斜めにも広げて、四角く囲みます（8 方向）。丸：上下左右だけに広げます（4 方向。太さ 1 では角が付きません）'), dataset: { fx: 'outline-shape' },
    onchange: () => { outline.shape = shapeSel.value as OutlineShape; previewOutline(); } },
  OUTLINE_SHAPES.map((k) => h('option', { value: k }, k === 'corner' ? t('角まで（8 方向）') : t('丸（4 方向）')))) as HTMLSelectElement;
  const outlineColor = colorField(t('縁取りの色'), outline.color, (c) => { outline.color = c; previewOutline(); });

  const dxRow = sliderRow(t('右へ'), -SHADOW_OFFSET_MAX, SHADOW_OFFSET_MAX, shadow.dx, (v) => { shadow.dx = v; previewShadow(); }, t('影を右へずらす画素数（マイナスは左）'));
  const dyRow = sliderRow(t('下へ'), -SHADOW_OFFSET_MAX, SHADOW_OFFSET_MAX, shadow.dy, (v) => { shadow.dy = v; previewShadow(); }, t('影を下へずらす画素数（マイナスは上）'));
  const shadowColor = colorField(t('影の色'), shadow.color, (c) => { shadow.color = c; previewShadow(); });
  const shadowOpacity = sliderRow(t('不透明度'), 0, 100, shadow.opacity, (v) => { shadow.opacity = v; previewShadow(); }, t('影の濃さ'));
  const blurRow = sliderRow(t('ぼかし'), 0, SHADOW_BLUR_MAX, shadow.blur, (v) => { shadow.blur = v; previewShadow(); }, t('0 はドットのまま。上げると、影の縁がぼけます'));

  const lockNote = h('p', { class: 'muted small paint-fx-note', role: 'status', hidden: true }, t('透明部分を守る設定は、縁取り・影には効きません（透明な所に足すための機能です）'));
  const fxButton = (text: string, title: string, key: string, onclick: () => void) => h('button', { type: 'button', class: 'small', title, dataset: { fx: key }, onclick }, text) as HTMLButtonElement;
  const done = (message: string) => session.onAnnounce(message);
  // ［適用］を断ったとき（浮いた選択が全部絵の外）に、画面に見える形でも知らせる欄
  const refused = h('p', { class: 'small paint-fx-refused', hidden: true }, t('動かした選択が絵の外に出ているので、縁取り・影は付けられません')) as HTMLElement;
  const applyFx = (label: string, op: ReturnType<typeof outlineOpNow>, maker: EffectLayerMaker, message: string) => {
    // 新しいレイヤーに作るときの成功の知らせは、session が出す（二重にしない）
    const ok = toNewLayer ? session.applyEffectToNewLayer(label, maker, label) : session.applyEffect(label, op);
    refused.hidden = ok || !session.floatingOutside;
    if (ok && !toNewLayer) done(message);
  };
  const newLayerBox = h('input', { type: 'checkbox', checked: true, dataset: { fx: 'new-layer' },
    onchange: () => {
      toNewLayer = newLayerBox.checked;
      // 出しているプレビューは、新しい置き先で出し直す
      if (session.preview && session.previewEffect && shown) (shown === 'outline' ? previewOutline : previewShadow)();
    } }) as HTMLInputElement;
  const newLayerRow = h('label', { class: 'check paint-fx-newlayer', title: t('オンなら、縁取り・影を、作業中のレイヤーの下の新しいレイヤー（「縁取り」「影」）に作ります。作業中のレイヤーの絵は変わりません。オフなら、作業中のレイヤーの中に重ねて書きます') }, newLayerBox, t('新しいレイヤーに作る（下に）'));
  // 新しいレイヤーに作れなかった理由（8 枚ある・付ける中身がない）。session のそのときの状態から決める
  const layerRefused = h('p', { class: 'small paint-fx-layer-refused', hidden: true }) as HTMLElement;
  return {
    // 区画が大きく、開いたままだと［選択］などの操作が表示領域の外へ押し出されるので、折りたたんでおく（開閉は、この画面を開いている間は覚える）
    el: h('details', { class: 'paint-section paint-fx', open: fxOpen, ontoggle: (e: Event) => {
      fxOpen = (e.target as HTMLDetailsElement).open;
      // 閉じると［やめる］［適用］が隠れるので、プレビュー中なら捨てる（Esc と同じ）
      if (!fxOpen && session.preview && session.previewEffect) session.setEffectPreview(null);
    } },
      h('summary', null, t('縁取り・影')),
      h('p', { class: 'muted small paint-fx-hint' }, t('選択範囲（なければ全体）の中身に付けます。値を変えるとプレビューに出て、［適用］で確定します。選択の外にもはみ出して付きます。縁がなめらかな絵に太さ 2〜3 で付けると、縁取りの内側に透けた輪が残ることがあります')),
      newLayerRow,
      lockNote,
      refused,
      layerRefused,
      h('div', { class: 'paint-fx-block' },
        h('span', { class: 'paint-size-label' }, t('縁取り')),
        widthRow.el,
        h('div', { class: 'paint-replace-row' }, h('span', { class: 'paint-slider-label' }, t('形')), shapeSel),
        h('div', { class: 'paint-replace-row' }, h('span', { class: 'paint-slider-label' }, t('色')), outlineColor.el,
          small(t('前景色'), t('前景色を、縁取りの色にします'), () => { outline.color = { ...session.primary }; outlineColor.set(outline.color); previewOutline(); })),
        h('div', { class: 'paint-actions' },
          fxButton(t('プレビュー'), t('縁取りを、見た目だけに出します'), 'outline-preview', previewOutline),
          fxButton(t('適用'), t('縁取りを付けます（元に戻せます）'), 'outline-apply', () => applyFx(t('縁取り'), outlineOpNow(), outlineMakerNow(), t('縁取りを付けました'))))),
      h('div', { class: 'paint-fx-block' },
        h('span', { class: 'paint-size-label' }, t('影')),
        dxRow.el, dyRow.el,
        h('div', { class: 'paint-replace-row' }, h('span', { class: 'paint-slider-label' }, t('色')), shadowColor.el),
        shadowOpacity.el, blurRow.el,
        h('div', { class: 'paint-actions' },
          fxButton(t('プレビュー'), t('影を、見た目だけに出します'), 'shadow-preview', previewShadow),
          fxButton(t('適用'), t('影を付けます（元に戻せます）'), 'shadow-apply', () => applyFx(t('影'), shadowOpNow(), shadowMakerNow(), t('影を付けました'))))),
      h('div', { class: 'paint-actions' },
        fxButton(t('プレビューをやめる'), t('プレビューを捨てます。値はそのまま残ります'), 'cancel', () => session.setEffectPreview(null)))),
    sync() {
      lockNote.hidden = !session.settings.lockAlpha;
      // 断りの警告は、そのときの状態から決める（元に戻す・プレビューをやめる・タブの行き来で、状況が変われば消える／出る）
      refused.hidden = !session.floatingOutside;
      const kind = session.layerRefusalKind;
      const show = toNewLayer && (kind === 'max' || kind === 'empty') && session.layerNote !== null;
      layerRefused.hidden = !show;
      layerRefused.textContent = show ? session.layerNote : '';
      if (document.activeElement !== newLayerBox) newLayerBox.checked = toNewLayer;
    },
  };
}

export function buildImagePanel(session: PaintSession, hooks: ImageHooks): Panel {
  const scope = h('p', { class: 'paint-scope muted small', role: 'status' });
  const sizeSel = h('select', { 'aria-label': t('キャンバスの大きさ') }, [16, 32, 64].map((n) => h('option', { value: String(n) }, `${n} × ${n}`))) as HTMLSelectElement;
  const modeSel = h('select', { 'aria-label': t('大きさを変えるときの補間'), title: t('最近傍はドットを保ちます。なめらかは、縮小で面積の平均、拡大で補間して混ぜます') },
    h('option', { value: 'nearest' }, t('最近傍（ドットを保つ）')), h('option', { value: 'smooth' }, t('なめらか'))) as HTMLSelectElement;
  const effects = buildEffectsSection(session);
  const invertBtn = small(t('選択範囲を反転'), t('選択している所と、していない所を入れ替えます'), () => session.invertSelectionMask());
  const section = (title: string, ...children: HTMLElement[]) => h('section', { class: 'paint-section' }, h('h3', null, title), children);

  return {
    el: h('div', { class: 'paint-image' },
      scope,
      section(t('選択'),
        h('div', { class: 'paint-actions' },
          small(t('すべて選択'), t('絵の全体を選びます (Ctrl+A)'), () => session.selectAllPixels()),
          small(t('選択を解除'), t('選択を外します (Ctrl+D)'), () => session.clearSelection()),
          invertBtn)),
      section(t('反転・回転'),
        h('div', { class: 'paint-actions' },
          small(t('左右反転'), t('選択範囲（なければ全体）を左右に反転します'), () => session.transform('flipH')),
          small(t('上下反転'), t('選択範囲（なければ全体）を上下に反転します'), () => session.transform('flipV')),
          small(t('右へ 90°'), t('選択範囲（なければ全体）を右へ 90° 回します'), () => session.transform('rotateCw')),
          small(t('左へ 90°'), t('選択範囲（なければ全体）を左へ 90° 回します'), () => session.transform('rotateCcw')))),
      section(t('キャンバス'),
        h('div', { class: 'paint-replace-row' }, sizeSel, modeSel),
        h('div', { class: 'paint-actions' },
          small(t('大きさを変える'), t('絵全体を、選んだ大きさに拡大・縮小します。出力は 16・32・64 のどれかに合わせて作られます'), () => {
            session.resizeCanvas(Number(sizeSel.value) as CanvasSize, modeSel.value as ResizeMode);
            hooks.afterResize();
          }),
          small(t('余白をカット'), t('描かれた部分の囲みを、キャンバスの中央に寄せます（大きさは変えません）'), () => session.trimMargins()))),
      // 縁取り・影は、よく使う［選択］などの操作を表示領域の外へ押し出さないよう、いちばん下に置く（閉じた区画の見出しは、スクロールすると見える）
      effects.el),
    sync() {
      effects.sync();
      scope.textContent = scopeText(session, true);
      invertBtn.disabled = !session.doc.selection;
      sizeSel.value = String(session.doc.size);
    },
  };
}
