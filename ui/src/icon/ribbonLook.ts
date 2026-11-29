// リボンでの見え方（SPEC §26.4）。ペイント画面とアイコンエディタから、動的 import で開く（起動時に読む量を増やさない）。
// Excel のリボン風の背景（白・カラフル・濃い灰色・黒）に、16px・32px のボタンを実寸で、125%・150% の拡大想定でも並べて見せる。
// 色と縮め方は、実際の Excel に近い見た目の「想定」で、実物とは少し違うことがある（確かめていない。SPEC §26.4）。

import './ribbonLook.css';
import { h, svg } from '../dom';
import { openModal, type ModalHandle } from '../dialogs/modal';
import { addDictionary, t } from '../i18n';
import { en as enRibbon } from '../i18n/en/ribbon';
import { analyzePixels, SINK_DARK_LUMA, SINK_LIGHT_LUMA, type PixelStats } from '../imageStats';

// この画面の英語の訳は、この塊の中で足す（開くだけでは、読み込まない）
addDictionary(enRibbon);

export type RibbonThemeId = 'white' | 'colorful' | 'darkgray' | 'black';
export type RibbonScale = 100 | 125 | 150;

export interface RibbonTheme {
  id: RibbonThemeId;
  /** 暗いテーマか（暗いテーマでは、暗い単色のアイコンが沈む。明るいテーマでは、白に近い単色のアイコンが沈む）。 */
  dark: boolean;
  /** リボン本体の背景。 */
  ribbon: string;
  /** タブの帯の背景と文字。 */
  tab: string;
  tabText: string;
  /** 文字・グループの区切り線・グループ名・選んだタブの下線。 */
  text: string;
  border: string;
  subtle: string;
  accent: string;
}

/**
 * テーマの色（近い値。実機の Excel と見比べて直せるよう、ここ 1 か所の表にしてある。SPEC §26.4 にも同じ表を載せる）。
 * 白＝#ffffff、カラフル＝リボン #f3f3f3（タブの帯は Excel の緑 #217346）、濃い灰色＝#444444、黒＝#262626。
 */
export const THEMES: readonly RibbonTheme[] = [
  { id: 'white', dark: false, ribbon: '#ffffff', tab: '#ffffff', tabText: '#262626', text: '#262626', border: '#d4d4d4', subtle: '#605e5c', accent: '#217346' },
  { id: 'colorful', dark: false, ribbon: '#f3f3f3', tab: '#217346', tabText: '#ffffff', text: '#262626', border: '#d4d4d4', subtle: '#605e5c', accent: '#ffffff' },
  { id: 'darkgray', dark: true, ribbon: '#444444', tab: '#444444', tabText: '#ffffff', text: '#ffffff', border: '#5e5e5e', subtle: '#d0d0d0', accent: '#ffffff' },
  { id: 'black', dark: true, ribbon: '#262626', tab: '#1f1f1f', tabText: '#ffffff', text: '#ffffff', border: '#444444', subtle: '#bdbdbd', accent: '#ffffff' },
];

export const SCALES: readonly RibbonScale[] = [100, 125, 150];

export const themeName = (id: RibbonThemeId): string =>
  id === 'white' ? t('白') : id === 'colorful' ? t('カラフル') : id === 'darkgray' ? t('濃い灰色') : t('黒');

/** 拡大率をかけたあとの、アイコンの画素数。16 → 16・20・24、32 → 32・40・48。 */
export function scaledPx(base: 16 | 32, scale: RibbonScale): number {
  return Math.round((base * scale) / 100);
}

/**
 * デバイスの画素数 devicePx を、画面の拡大率 dpr のまま実寸で見せるための CSS の大きさ。
 * Sash の画面が 150% でも、16 画素のアイコンは 16 デバイス画素で出す（CSS の 16px で出すと、24 デバイス画素に伸びてしまう）。
 */
export function cssSizeFor(devicePx: number, dpr: number): number {
  return devicePx / dpr;
}

/**
 * 位置 coord（CSS px）を、デバイスの画素の境目にそろえるための補正量（CSS px）。画面の拡大率が 125%・150% のとき、箱の位置が端数になると、
 * 画素が 1 行・1 列ずれて出る（ブラウザは canvas の箱を丸めずに描くため）。その分だけ寄せる。
 * 補正後の位置が、丸め誤差で境目のわずかに手前にならないよう、ごく小さな量（デバイスの画素の 1/1000）を足してある。
 */
export function alignOffset(coord: number, dpr: number): number {
  const dev = coord * dpr;
  const shift = Math.round(dev) - dev;
  return Math.abs(shift) < 1e-9 ? 0 : (shift + 0.001) / dpr;
}

/**
 * このテーマで、アイコンが背景に沈むか。配布前チェック（distributionCheck.ts）と同じ基準：
 * 暗いテーマでは「暗い単色に近い」、明るいテーマでは「白に近い単色」。背景が白や黒で塗られている絵は、沈むのではなく四角く見えるので、ここでは数えない。
 */
export function themeSinks(stats: PixelStats | null, theme: Pick<RibbonTheme, 'dark'>): boolean {
  if (!stats || stats.opaque < 16 || stats.solidBackground) return false;
  return theme.dark ? stats.meanLuma < SINK_DARK_LUMA && stats.darkShare >= 0.85 : stats.meanLuma > SINK_LIGHT_LUMA && stats.lightShare >= 0.85;
}

export interface RibbonLookOptions {
  /** 見出しに出す名前（画像の名前）。 */
  name: string;
  /** ボタンの表示名（コントロールの label）。なければ「ボタン」。 */
  label?: string;
  /** 見せる絵（出力の PNG と同じもの。16〜64 画素）。開いた時点の絵を使う。 */
  canvas: HTMLCanvasElement;
  /** アイコンエディタの余白・角丸・バッジがかかった絵か（かかっていないなら、その旨を画面に書く）。 */
  processed?: boolean;
}

// 見本のアイコン（コピー・貼り付け・削除）。Sash のオリジナルの簡単な形で、テーマの文字の色で描く
const SAMPLE_ICONS: Record<'copy' | 'paste' | 'delete', string> = {
  copy: '<path d="M5.5 2.5h6.5v8H5.5zM3.5 5v8.5h6" />',
  paste: '<path d="M4 3.5h8v10H4zM6.2 2h3.6v3H6.2z" /><path d="M6 8h4M6 10.5h4" />',
  delete: '<path d="M4 4l8 8M12 4l-8 8" />',
};
const sample = (kind: keyof typeof SAMPLE_ICONS, px: number, dpr: number) => {
  const el = svg(`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SAMPLE_ICONS[kind]}</svg>`);
  el.classList.add('rl-sample');
  el.setAttribute('width', String(cssSizeFor(px, dpr)));
  el.setAttribute('height', String(cssSizeFor(px, dpr)));
  return el;
};

/** 開く。ペイント画面（inert）の上にも重ねて開ける。 */
export function openRibbonLook(o: RibbonLookOptions): ModalHandle {
  // 開いた時点の絵を写す（そのあとペイント画面で描いても、ここは変わらない。閉じて、もう一度開けば新しい絵）
  const src = document.createElement('canvas');
  src.width = o.canvas.width;
  src.height = o.canvas.height;
  src.getContext('2d')!.drawImage(o.canvas, 0, 0);
  const stats = analyzePixels(src.getContext('2d')!.getImageData(0, 0, src.width, src.height).data, src.width, src.height);

  let themeId: RibbonThemeId = 'white';
  let scaleChoice: RibbonScale | 'all' = 100;
  const label = o.label?.trim() || t('ボタン');

  const themeButtons = THEMES.map((th) => h('button', { type: 'button', role: 'radio', class: 'rl-theme-btn', dataset: { theme: th.id }, 'aria-checked': 'false', onclick: () => { themeId = th.id; update(); } },
    themeName(th.id), themeSinks(stats, th) ? h('span', { class: 'sink-mark', title: t('背景に沈む'), 'aria-label': t('背景に沈む') }, ' !') : null) as HTMLButtonElement);
  const scaleButtons = ([...SCALES, 'all'] as const).map((s) => h('button', { type: 'button', role: 'radio', class: 'rl-scale-btn', dataset: { scale: String(s) }, 'aria-checked': 'false', onclick: () => { scaleChoice = s; update(); } },
    s === 'all' ? t('並べる') : `${s}%`) as HTMLButtonElement);
  const controls = h('div', { class: 'rl-controls' },
    h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': t('リボンのテーマ') }, themeButtons),
    h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': t('拡大率') }, scaleButtons));
  /** ラジオの矢印キー：← ↑ で前、→ ↓ で次（端では回る）、Home・End で最初・最後。移ると、そのボタンを選んで、フォーカスも移す。 */
  const arrows = (buttons: HTMLButtonElement[]) => (e: KeyboardEvent) => {
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (d === 0 && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    e.stopPropagation();
    const next = e.key === 'Home' ? buttons[0]! : e.key === 'End' ? buttons.at(-1)! : buttons[(i + d + buttons.length) % buttons.length]!;
    next.click();
    next.focus();
  };
  for (const [grp, btns] of [[controls.children[0]!, themeButtons], [controls.children[1]!, scaleButtons]] as const) grp.addEventListener('keydown', arrows(btns as HTMLButtonElement[]) as EventListener);
  const sinkNote = h('p', { class: 'rl-sink', role: 'status', hidden: true });
  const stage = h('div', { class: 'rl-stack' });
  const dprNote = h('p', { class: 'muted small rl-note' });
  const content = h('div', { class: 'rl-look' }, controls, sinkNote, stage, dprNote,
    h('p', { class: 'muted small rl-note' }, t('色と、125%・150% での縮め方は、Excel の実物に近い見た目です。実機の Excel とは少し違うことがあるので、最後は［ファイルに書き込む］のあとの Excel で確かめてください。')),
    o.processed ? null : h('p', { class: 'muted small rl-note' }, t('アイコンエディタの余白・角丸・バッジはかかっていません（描いた絵そのものです）')));

  const icon = (px: number, kind: 'small' | 'large', scale: RibbonScale, dpr: number): HTMLCanvasElement => {
    const th = THEMES.find((x) => x.id === themeId)!;
    const c = h('canvas', { class: 'rl-icon', width: px, height: px, role: 'img', dataset: { kind, scale: String(scale), px: String(px) },
      'aria-label': (kind === 'large' ? t('大きいボタン、{px} ピクセル（{scale}%）、{theme}のテーマ', { px, scale, theme: themeName(th.id) }) : t('小さいボタン、{px} ピクセル（{scale}%）、{theme}のテーマ', { px, scale, theme: themeName(th.id) })) }) as HTMLCanvasElement;
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, px, px);
    c.style.width = `${cssSizeFor(px, dpr)}px`;
    c.style.height = `${cssSizeFor(px, dpr)}px`;
    return c;
  };

  const mock = (th: RibbonTheme, scale: RibbonScale, dpr: number): HTMLElement => {
    const small = scaledPx(16, scale);
    const large = scaledPx(32, scale);
    const row = (kind: keyof typeof SAMPLE_ICONS | 'mine', text: string) =>
      h('div', { class: 'rl-small' }, kind === 'mine' ? icon(small, 'small', scale, dpr) : sample(kind, small, dpr), h('span', null, text));
    const style = `--rl-ribbon:${th.ribbon};--rl-tab:${th.tab};--rl-tab-text:${th.tabText};--rl-text:${th.text};--rl-border:${th.border};--rl-subtle:${th.subtle};--rl-accent:${th.accent}`;
    return h('div', { class: 'rl-ribbon', style, dataset: { scale: String(scale), theme: th.id } },
      h('div', { class: 'rl-tabs' }, h('span', { class: 'rl-tab' }, t('ファイル')), h('span', { class: 'rl-tab' }, t('ホーム')), h('span', { class: 'rl-tab' }, t('挿入')), h('span', { class: 'rl-tab on' }, o.name)),
      h('div', { class: 'rl-body' },
        h('div', { class: 'rl-group' },
          h('div', { class: 'rl-group-row' },
            h('div', { class: 'rl-large' }, icon(large, 'large', scale, dpr), h('span', null, label)),
            h('div', { class: 'rl-col' }, row('mine', label), row('copy', t('コピー')), row('paste', t('貼り付け')))),
          h('div', { class: 'rl-group-label' }, t('グループ'))),
        h('div', { class: 'rl-group' },
          h('div', { class: 'rl-group-row' },
            h('div', { class: 'rl-large' }, sample('delete', large, dpr), h('span', null, t('削除'))),
            h('div', { class: 'rl-col' }, row('copy', t('コピー')), row('paste', t('貼り付け')))),
          h('div', { class: 'rl-group-label' }, t('グループ')))));
  };

  /** アイコンの置く位置を、デバイスの画素の境目にそろえる（相対位置で寄せる。transform だと、動かしたあとの描き直しでにじむため）。 */
  const align = () => {
    const dpr = window.devicePixelRatio || 1;
    for (const c of content.querySelectorAll<HTMLElement>('.rl-icon')) {
      c.style.left = '';
      c.style.top = '';
      const r = c.getBoundingClientRect();
      const dx = alignOffset(r.left, dpr);
      const dy = alignOffset(r.top, dpr);
      if (dx !== 0 || dy !== 0) {
        c.style.position = 'relative';
        c.style.left = `${dx}px`;
        c.style.top = `${dy}px`;
      }
    }
  };

  function update(): void {
    const dpr = window.devicePixelRatio || 1;
    const th = THEMES.find((x) => x.id === themeId)!;
    // ラジオとして：選ばれたものだけ Tab で止まり、矢印キーで移る
    for (const b of themeButtons) {
      const on = b.dataset['theme'] === themeId;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    for (const b of scaleButtons) {
      const on = b.dataset['scale'] === String(scaleChoice);
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    const scales = scaleChoice === 'all' ? SCALES : [scaleChoice];
    stage.replaceChildren(...scales.map((s) => h('div', null, scaleChoice === 'all' ? h('p', { class: 'rl-scale-label' }, `${s}%`) : null, mock(th, s, dpr))));
    const sinks = themeSinks(stats, th);
    sinkNote.hidden = !sinks;
    sinkNote.textContent = sinks ? t('このテーマでは、背景に沈んで見えにくくなります') : '';
    requestAnimationFrame(align);
    dprNote.textContent = t('実寸：この画面の拡大率（{dpr}）のまま、画素の数を合わせて並べています。16 ピクセルは 16 画素、125% では 20 画素、150% では 24 画素です（大きいボタンは 32・40・48 画素）', { dpr: `${Math.round(dpr * 100)}%` });
  }

  let mql: MediaQueryList | null = null;
  const onDpr = () => {
    mql?.removeEventListener('change', onDpr);
    mql = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    mql.addEventListener('change', onDpr);
    update();
  };
  const modal = openModal(t('リボンで確かめる：{name}', { name: o.name }), content, {
    size: 'lg',
    footer: [h('button', { type: 'button', class: 'primary', onclick: () => modal.close() }, t('閉じる'))],
    // Esc・×・背景のクリックで閉じたときも、後始末をする
    onClose: () => {
      mql?.removeEventListener('change', onDpr);
      window.removeEventListener('resize', align);
    },
  });
  update();

  // 画面の拡大率が変わったとき（別の画面へ移した・OS の設定が変わった）は、デバイスの画素数に合わせて描き直す
  if (typeof window.matchMedia === 'function') {
    mql = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    mql.addEventListener('change', onDpr);
  }
  window.addEventListener('resize', align);
  return modal;
}
