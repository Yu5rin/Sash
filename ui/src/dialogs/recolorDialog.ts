// 色をそろえるダイアログ（SPEC §29）：変え方を選び、選んだアイコンの前後を並べて見て、まとめて書き込み、結果を見て、元に戻す。
// 動的 import の塊（［色をそろえる…］を押したときに読む）。書き込みは、既存の library.get / replace / save / probe だけを通す（C# は変えない）。
//
// 流れ：開く → 1 件ずつ library.get して前処理（描いた絵か・出力から焼き直すか。requestAnimationFrame で 1 件ずつ画面へ制御を返す）
//   → 変え方を動かすたびに、全件のプレビュー（書き込む中身と同じ関数が作る）→ ［そろえる］→ 1 件ずつ get → 処理 → replace
//   （プレビューのあとに変えられたもの・回復待ち・保存中・書き込めないものは、上書きせず飛ばす）→ 結果（理由ごとの件数と名前）→ ［元に戻す］。
// 結果の知らせは、この画面の見出し 1 か所だけ（フォーカスを移して読ませる）。通知（トースト）と読み上げ領域の二重にしない。

import { h } from '../dom';
import { t } from '../i18n';
import { invoke, type LibraryIconDetail, type LibraryIconDto, type LibraryProbeDto } from '../bridge';
import { adjustLibraryCount } from '../libraryCount';
import { STANDARD_COLORS, normalizeHex } from '../fluent/iconPalette';
import type { ToastKind } from '../shell/toast';
import {
  applyRecolor, browserEnv, isNoopOp, planApply, prepare, recolorPrepared, summarize, undoRecolor,
  type ApplyResult, type Prepared, type RecolorHost, type RecolorOp, type RecolorOutcome, type SaveStyle, type SkipReason, type Skipped, type UndoResult, type Written,
} from '../icon/recolor';
import { RECOLOR_LIMIT, overLimit } from '../icon/recolorLimit';
import { openModal } from './modal';

export interface RecolorDialogOptions {
  /** 変えるアイコン（一覧の並びの順）。 */
  icons: readonly LibraryIconDto[];
  /** 書き込んだあと、一覧を読み直す。 */
  reload(): Promise<void>;
  toast?: (m: string, k?: ToastKind) => void;
  /** 閉じたとき。changed は、ライブラリを書き換えたか（元に戻したものを含む）。 */
  onClosed(changed: boolean): void;
}

type Mode = 'colorize' | 'hsl' | 'mono' | 'replace' | 'gray';
type Phase = 'setup' | 'running' | 'done' | 'undoing' | 'undone';

/** 1 件ごとに画面へ制御を返す（requestAnimationFrame）。ウィンドウが隠れて止まっても、固まらないよう、短い待ちで先へ進める。 */
const nextFrame = () =>
  new Promise<void>((resolve) => {
    let done = false;
    const fin = () => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    requestAnimationFrame(fin);
    window.setTimeout(fin, 250);
  });

const host: RecolorHost = {
  get: (id) => invoke('library.get', { id }),
  replace: (req) => invoke('library.replace', req),
  save: (req) => invoke('library.save', req),
  nextFrame,
};

/** 色の入力（色の選び・#RRGGBB の入力・標準の色）。 */
function colorField(label: string, initial: string, onChange: () => void): { el: HTMLElement; get(): string } {
  let value = initial;
  const picker = h('input', { type: 'color', value, 'aria-label': label, class: 'recolor-picker' });
  const hex = h('input', { type: 'text', value, maxLength: 7, class: 'recolor-hex', 'aria-label': t('{label}（#RRGGBB）', { label }) });
  const set = (c: string) => {
    value = c;
    picker.value = c;
    hex.value = c;
    onChange();
  };
  picker.addEventListener('input', () => set(picker.value));
  hex.addEventListener('change', () => {
    const c = normalizeHex(hex.value);
    if (c) set(c);
    else hex.value = value;
  });
  const swatches = h('span', { class: 'recolor-swatches', role: 'group', 'aria-label': t('{label}：標準の色', { label }) },
    ...STANDARD_COLORS.map((c) => {
      const b = h('button', { type: 'button', class: 'recolor-swatch', title: `${t(c.label)} ${c.color}`, 'aria-label': `${t(c.label)} ${c.color}`, onclick: () => set(c.color) });
      b.style.background = c.color;
      return b;
    }));
  roving(swatches);
  return { el: h('div', { class: 'recolor-color' }, h('span', { class: 'recolor-label' }, label), picker, hex, swatches), get: () => value };
}

/** 並んだボタンを、Tab では 1 か所だけ止まり、矢印・Home・End で移る形にする（10 色ぶんの Tab を連打させない）。 */
function roving(group: HTMLElement): void {
  const items = Array.from(group.querySelectorAll<HTMLButtonElement>('button'));
  items.forEach((b, i) => (b.tabIndex = i === 0 ? 0 : -1));
  group.addEventListener('keydown', (e) => {
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    const next = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    const to = items[(next + items.length) % items.length]!;
    items.forEach((b) => (b.tabIndex = b === to ? 0 : -1));
    to.focus();
  });
  group.addEventListener('focusin', (e) => {
    const b = e.target as HTMLButtonElement;
    if (items.includes(b)) items.forEach((x) => (x.tabIndex = x === b ? 0 : -1));
  });
}

/** スライダー（値の表示つき）。 */
function slider(label: string, min: number, max: number, initial: number, onChange: () => void): { el: HTMLElement; get(): number } {
  const out = h('output', { class: 'recolor-value' }, String(initial));
  const input = h('input', { type: 'range', min: String(min), max: String(max), value: String(initial), 'aria-label': label });
  input.addEventListener('input', () => {
    out.textContent = input.value;
    onChange();
  });
  return { el: h('label', { class: 'recolor-slider' }, h('span', { class: 'recolor-label' }, label), input, out), get: () => Number(input.value) };
}

interface Row {
  icon: LibraryIconDto;
  li: HTMLElement;
  afterLight: HTMLImageElement;
  afterDark: HTMLImageElement;
  note: HTMLElement;
  state: 'loading' | 'ready' | 'busy' | 'pending' | 'gone' | 'error';
  detail?: LibraryIconDetail;
  prepared?: Prepared;
  outcome?: RecolorOutcome;
  message?: string;
}

/** 飛ばした理由の説明（結果の画面）。 */
function skipText(reason: SkipReason): string {
  switch (reason) {
    case 'conflict': return t('ほかの人が先に変えていたため、飛ばしました');
    case 'blocked': return t('書き込めなかったため、飛ばしました（書き込み権限がない、つながらない、パスが長い、のどれか）');
    case 'pending': return t('前の保存が途中で止まっているため、飛ばしました（ライブラリの一覧から開くと、回復の方法を選べます）');
    case 'busy': return t('ほかで保存中のため、飛ばしました（少し待って、もう一度試してください）');
    case 'gone': return t('見つからない、または壊れていたため、飛ばしました');
    case 'newer': return t('もっと新しい版の Sash で描いた絵のため、飛ばしました');
    case 'size': return t('出力が 32 × 32・64 × 64 の正方形でないため、飛ばしました');
    case 'unreadable': return t('画像を読めなかったため、飛ばしました');
    case 'vanish': return t('色を変えると絵が消えてしまうため、飛ばしました');
    case 'unchanged': return t('変わらないため、書きませんでした');
    case 'error': return t('失敗したため、飛ばしました');
    case 'notRun': return t('中止したため、行っていません');
  }
}

const SHOWN_NAMES = 12;

export function openRecolorDialog(opts: RecolorDialogOptions): void {
  const env = browserEnv();
  const icons = opts.icons;
  let phase: Phase = 'setup';
  let mode: Mode = 'colorize';
  let probe: LibraryProbeDto | null = null;
  let style: SaveStyle = 'overwrite';
  /** プレビューの世代（変え方が変わった・閉じたとき、古い処理を止める）。 */
  let gen = 0;
  let loading = true;
  let refreshing = false;
  let closed = false;
  let changed = false;
  /** 元に戻す対象（中止して残ったものがあれば、続きができる）。 */
  let undoTargets: Written[] = [];
  /** 元に戻す（続きを含む）で、戻せなかったもの（中止して手を付けなかったものは含まない）と、戻した件数の合計。 */
  let undoFailed: Skipped[] = [];
  let undoRestored = 0;
  let abort = { aborted: false };
  let abortNoted = false;

  // ---- 変え方 ----
  const onParam = () => schedule();
  const colorizeColor = colorField(t('色調'), '#1e7145', onParam);
  const colorizeLight = slider(t('明るさ'), -100, 100, 0, onParam);
  const hue = slider(t('色相'), -180, 180, 0, onParam);
  const sat = slider(t('彩度'), -100, 100, 0, onParam);
  const light = slider(t('明るさ'), -100, 100, 0, onParam);
  const monoColor = colorField(t('単色の色'), '#1e7145', onParam);
  const fromColor = colorField(t('元の色'), '#424242', onParam);
  const toColor = colorField(t('新しい色'), '#1e7145', onParam);
  const tolerance = slider(t('許容差'), 0, 100, 25, onParam);

  const MODES: { id: Mode; label: string; help: string; fields: HTMLElement[] }[] = [
    { id: 'colorize', label: t('色調をそろえる'), help: t('色相と彩度を、選んだ色にそろえます。明るさは、各画素のままです（灰色にも色が付きます。黒と白は、色のない色なので変わりません）'), fields: [colorizeColor.el, colorizeLight.el] },
    { id: 'hsl', label: t('色相・彩度・明るさ'), help: t('色相を回し、彩度と明るさを増やしたり減らしたりします'), fields: [hue.el, sat.el, light.el] },
    { id: 'mono', label: t('単色にする'), help: t('絵の色をすべて、選んだ 1 色にします（透明な所は、透明のままです）'), fields: [monoColor.el] },
    { id: 'replace', label: t('色を置き換える'), help: t('「元の色」に近い色を、「新しい色」に置き換えます'), fields: [fromColor.el, toColor.el, tolerance.el] },
    { id: 'gray', label: t('グレースケール'), help: t('彩度をなくして、灰色にします'), fields: [] },
  ];
  const modeBox = h('div', { class: 'recolor-modes', role: 'radiogroup', 'aria-label': t('変え方') });
  const panes = new Map<Mode, HTMLElement>();
  for (const m of MODES) {
    const input = h('input', { type: 'radio', name: 'recolor-mode', value: m.id, checked: m.id === mode, onchange: () => { mode = m.id; showMode(); schedule(); } });
    modeBox.append(h('label', { class: 'recolor-mode' }, input, h('span', null, m.label)));
    panes.set(m.id, h('div', { class: 'recolor-pane', hidden: m.id !== mode }, h('p', { class: 'recolor-help' }, m.help), h('div', { class: 'recolor-fields' }, ...m.fields)));
  }
  const showMode = () => {
    for (const [id, el] of panes) el.hidden = id !== mode;
  };

  const readOp = (): RecolorOp => {
    switch (mode) {
      case 'colorize': return { kind: 'colorize', color: colorizeColor.get(), lightness: colorizeLight.get() };
      case 'hsl': return { kind: 'hsl', hue: hue.get(), saturation: sat.get(), lightness: light.get() };
      case 'mono': return { kind: 'mono', color: monoColor.get() };
      case 'replace': return { kind: 'replace', from: fromColor.get(), to: toColor.get(), tolerance: tolerance.get() };
      case 'gray': return { kind: 'gray' };
    }
  };

  // ---- プレビュー ----
  const list = h('ul', { class: 'recolor-list', 'aria-label': t('変更前と変更後') });
  const rows: Row[] = icons.map((icon) => {
    const before = (cls: string) => h('img', { src: `data:image/png;base64,${icon.png}`, width: 32, height: 32, alt: '', class: cls });
    const after = () => h('img', { width: 32, height: 32, alt: '', class: 'recolor-after', hidden: true });
    const afterLight = after();
    const afterDark = after();
    const note = h('span', { class: 'recolor-note' }, t('読み込み中…'));
    const li = h('li', { class: 'recolor-row' },
      h('span', { class: 'recolor-name', title: icon.name }, icon.name),
      h('span', { class: 'recolor-pair recolor-light' }, before('recolor-before'), h('span', { class: 'recolor-arrow', 'aria-hidden': 'true' }, '→'), afterLight),
      h('span', { class: 'recolor-pair recolor-dark', 'aria-hidden': 'true' }, before('recolor-before'), h('span', { class: 'recolor-arrow' }, '→'), afterDark),
      note);
    return { icon, li, afterLight, afterDark, note, state: 'loading' as const };
  });
  list.append(...rows.map((r) => r.li));
  const previewHead = h('div', { class: 'recolor-previewhead' },
    h('span', null, t('変更前 → 変更後（左：明るい背景、右：暗い背景）')),
    h('span', { class: 'recolor-progresstext' }));
  const progressText = previewHead.querySelector<HTMLElement>('.recolor-progresstext')!;
  const summaryBox = h('div', { class: 'recolor-summary' });
  const hint = h('p', { class: 'recolor-hint' });

  const noteOf = (r: Row): { text: string; warn: boolean } => {
    if (r.state === 'loading') return { text: t('読み込み中…'), warn: false };
    if (r.state === 'busy') return { text: t('ほかで保存中のため、変えません'), warn: true };
    if (r.state === 'pending') return { text: t('前の保存が途中で止まっているため、変えません'), warn: true };
    if (r.state === 'gone') return { text: t('見つからないため、変えません'), warn: true };
    if (r.state === 'error') return { text: t('読めませんでした：{message}', { message: r.message ?? '' }), warn: true };
    const o = r.outcome;
    if (!o) return { text: '', warn: false };
    if (!o.ok) return { text: o.reason === 'newer' ? t('もっと新しい版の Sash で描いた絵のため、変えません') : o.reason === 'size' ? t('出力が 32 × 32・64 × 64 の正方形でないため、変えません') : o.reason === 'vanish' ? t('色を変えると絵が消えてしまうため、変えません') : t('画像を読めないため、変えません'), warn: true };
    if (o.unchanged) return { text: readOp().kind === 'colorize' ? t('変わりません（黒と白には色が付きません）') : t('変わりません'), warn: false };
    // レイヤー付きの絵は、1 枚にまとめた絵に色をかけて保存する（レイヤーの情報は失われる。SPEC §30.4）。黙って落とさない
    const lost = o.layersNewer ? t('⚠ 新しい版のレイヤー情報は、1 枚にまとめて保存するため、失われます') : (o.layers ?? 0) > 0 ? t('⚠ レイヤー {n} 枚を 1 枚にまとめて保存します（レイヤーの情報は失われます）', { n: o.layers ?? 0 }) : '';
    const join = (text: string) => (lost ? `${text} ${lost}` : text);
    if (o.route === 'flatten') return { text: join(o.why === 'replace' ? t('⚠ 色の置き換えの設定があるため、今の見た目に色をかけて、描いた絵として保存し直します') : t('⚠ 描いた絵として保存し直します')), warn: true };
    if (o.mono) return { text: join(t('単色の設定があるため、単色の色を変えます')), warn: lost !== '' };
    return { text: lost, warn: lost !== '' };
  };

  const paintRow = (r: Row) => {
    const n = noteOf(r);
    r.note.textContent = n.text;
    r.note.classList.toggle('warn', n.warn);
    const o = r.outcome;
    const show = !!o && o.ok && !o.unchanged;
    for (const img of [r.afterLight, r.afterDark]) {
      img.hidden = !show;
      if (show) img.src = `data:image/png;base64,${o.png}`;
    }
  };

  const previewRows = () => rows.map((r) => ({ id: r.icon.id, name: r.icon.name, state: r.state, revision: r.detail?.revision ?? null, hasPrevious: r.detail?.hasPrevious === true, outcome: r.outcome, message: r.message }));

  /** 変えるもの・飛ばすものの数を数え、まとめと［そろえる］の可否を決める。いまの状況から毎回決める。 */
  const updateSummary = () => {
    let willChange = 0;
    let flatten = 0;
    let layered = 0;
    let unchanged = 0;
    let cannot = 0;
    for (const r of rows) {
      if (r.state !== 'ready') {
        if (r.state !== 'loading') cannot++;
        continue;
      }
      const o = r.outcome;
      if (!o) continue;
      if (!o.ok) cannot++;
      else if (o.unchanged) unchanged++;
      else {
        willChange++;
        if (o.route === 'flatten') flatten++;
        if ((o.layers ?? 0) > 0 || o.layersNewer) layered++;
      }
    }
    summaryBox.replaceChildren();
    const line = (text: string, warn = false) => summaryBox.append(h('p', { class: warn ? 'warn' : '' }, text));
    if (!loading && !refreshing) {
      line(t('{n} 件を変えます', { n: willChange }));
      if (flatten > 0) {
        line(style === 'overwrite'
          ? t('⚠ {n} 件は、描いた絵として保存し直します（元の SVG・写真・余白などの設定は、前の版に残ります）', { n: flatten })
          : t('⚠ {n} 件は、描いた絵として新しく保存します（元のアイコンは変わりません）', { n: flatten }), true);
      }
      if (layered > 0) line(t('⚠ {n} 件は、レイヤーを 1 枚にまとめて保存します（レイヤーの情報は失われます）', { n: layered }), true);
      const replacing = planApply(previewRows()).replacesPrevious;
      if (style === 'overwrite' && replacing > 0) {
        line(t('⚠ {n} 件は、いまある前の版が置き換わります（前の版は 1 つだけ残ります。すでに一度上書きしたアイコンは、その前の版〔元の SVG・写真など〕に戻せなくなります）', { n: replacing }), true);
      }
      if (unchanged > 0) line(t('{n} 件は、変わらないので書きません', { n: unchanged }));
      if (cannot > 0) line(t('{n} 件は、変えられません（上の一覧に理由があります）', { n: cannot }), true);
    }
    const op = readOp();
    let reason = '';
    if (overLimit(icons.length)) reason = t('{max} 件までにしてください（いま {n} 件）', { max: RECOLOR_LIMIT, n: icons.length });
    else if (probe && !probe.writable) reason = t('保存先に書き込めないため、変えられません');
    else if (loading || refreshing) reason = t('プレビューを作っています…');
    else if (isNoopOp(op)) reason = t('いまの設定では、何も変わりません');
    else if (willChange === 0) reason = t('変えられるアイコンがありません');
    hint.textContent = reason;
    applyBtn.disabled = phase !== 'setup' || reason !== '';
    applyBtn.title = reason;
  };

  /** 変え方を動かしたあと、少し待ってから、全件のプレビューを作り直す。 */
  let timer: number | undefined;
  function schedule() {
    gen++;
    window.clearTimeout(timer);
    refreshing = true;
    updateSummary();
    timer = window.setTimeout(() => void refresh(), 150);
  }

  async function refresh(): Promise<void> {
    if (closed || loading) {
      refreshing = false;
      return;
    }
    const my = ++gen;
    refreshing = true;
    updateSummary();
    const op = readOp();
    let n = 0;
    for (const r of rows) {
      if (r.state !== 'ready' || !r.detail || !r.prepared) continue;
      await nextFrame();
      if (my !== gen || closed) return;
      try {
        r.outcome = await recolorPrepared(r.detail, r.prepared, op, env);
      } catch (e) {
        r.outcome = undefined;
        r.state = 'error';
        r.message = (e as Error).message;
      }
      paintRow(r);
      progressText.textContent = t('プレビュー {n} / {total}', { n: ++n, total: rows.filter((x) => x.state === 'ready' || x.state === 'error').length });
    }
    if (my !== gen || closed) return;
    progressText.textContent = '';
    refreshing = false;
    updateSummary();
  }

  /** 開いたとき：1 件ずつ get して、前処理まで済ませる（変え方を動かすたびに、読み直さないため）。 */
  async function load(): Promise<void> {
    probe = await invoke('library.probe').catch(() => null);
    if (closed) return;
    renderSaveNotes();
    let n = 0;
    for (const r of rows) {
      await nextFrame();
      if (closed) return;
      progressText.textContent = t('読み込み中 {n} / {total}', { n: ++n, total: rows.length });
      try {
        const d = await invoke('library.get', { id: r.icon.id });
        if (!d) r.state = 'gone';
        else if (d.busy) r.state = 'busy';
        else if (d.pending) r.state = 'pending';
        else {
          r.detail = d;
          r.prepared = await prepare(d, env);
          r.state = 'ready';
        }
      } catch (e) {
        r.state = 'error';
        r.message = (e as Error).message;
      }
      paintRow(r);
    }
    if (closed) return;
    loading = false;
    progressText.textContent = '';
    await refresh();
  }

  // ---- 保存のしかた ----
  const radio = (value: SaveStyle, label: string) => {
    const input = h('input', { type: 'radio', name: 'recolor-save', value, checked: value === style, onchange: () => { style = value; updateSummary(); } });
    return { input, el: h('label', { class: 'recolor-saveopt' }, input, h('span', null, label)) };
  };
  const overwrite = radio('overwrite', t('上書き（前の版を残す）'));
  const asNew = radio('new', t('元を残して、新しいアイコンとして保存'));
  const saveNote = h('p', { class: 'recolor-savenote' });
  const renderSaveNotes = () => {
    const unwritable = probe !== null && !probe.writable;
    overwrite.input.disabled = unwritable;
    asNew.input.disabled = unwritable;
    saveNote.classList.toggle('warn', unwritable);
    if (unwritable) saveNote.textContent = t('保存先に書き込めません（書き込み権限がない、またはフォルダがありません）。プレビューは見られますが、保存はできません。保存先：{root}', { root: probe!.root });
    else if (probe?.network) saveNote.textContent = t('共有フォルダのアイコンです。上書きすると、ほかの人のライブラリでも変わります（前の版を 1 つ残します）');
    else saveNote.textContent = '';
    updateSummary();
  };

  // ---- 画面の組み立て ----
  const setup = h('div', { class: 'recolor-setup' },
    modeBox,
    ...panes.values(),
    previewHead, list, summaryBox, hint,
    h('div', { class: 'recolor-save', role: 'radiogroup', 'aria-label': t('保存のしかた') }, h('span', { class: 'recolor-label' }, t('保存のしかた')), overwrite.el, asNew.el),
    saveNote);
  const progressBar = h('progress', { class: 'recolor-progress', value: 0, max: 1, 'aria-label': t('書き込みの進み具合') });
  const progressLabel = h('p', { class: 'recolor-progresslabel' });
  const running = h('div', { class: 'recolor-running', hidden: true, tabIndex: -1 }, h('p', null, t('書き込んでいます。途中で止めても、書いた分は［元に戻す］で戻せます。')), progressBar, progressLabel);
  const result = h('div', { class: 'recolor-result', hidden: true });
  const root = h('div', { class: 'recolor' }, setup, running, result);

  const cancelBtn = h('button', { type: 'button', dataset: { role: 'cancel' }, onclick: () => modal.requestClose() }, t('キャンセル'));
  const applyBtn = h('button', { type: 'button', class: 'primary recolor-apply', disabled: true, onclick: () => void start() }, t('そろえる'));
  const abortBtn = h('button', { type: 'button', class: 'recolor-abort', hidden: true, onclick: () => requestAbort() }, t('中止する'));
  const undoBtn = h('button', { type: 'button', class: 'recolor-undo', hidden: true, onclick: () => void undo() }, t('元に戻す'));

  const requestAbort = () => {
    abort.aborted = true;
    if (!abortNoted) {
      abortNoted = true;
      progressLabel.textContent = `${progressLabel.textContent ?? ''} ${t('（中止しています。いまの 1 件が終わると止まります）')}`;
    }
  };

  const setPhase = (p: Phase) => {
    phase = p;
    setup.hidden = p !== 'setup';
    running.hidden = p !== 'running' && p !== 'undoing';
    result.hidden = p === 'setup' || p === 'running' || p === 'undoing';
    applyBtn.hidden = p !== 'setup';
    abortBtn.hidden = p !== 'running' && p !== 'undoing';
    cancelBtn.hidden = p === 'running' || p === 'undoing';
    cancelBtn.textContent = p === 'setup' ? t('キャンセル') : t('閉じる');
    undoBtn.hidden = !((p === 'done' || p === 'undone') && style === 'overwrite' && undoTargets.length > 0);
    undoBtn.textContent = p === 'undone' ? t('残りを元に戻す') : t('元に戻す');
    updateSummary();
  };

  const names = (items: readonly Skipped[], reason: SkipReason): HTMLElement => {
    const shown = items.slice(0, SHOWN_NAMES).map((s) => (reason === 'error' && s.message ? `${s.name}（${s.message}）` : s.name));
    const more = items.length - shown.length;
    return h('ul', { class: 'recolor-names' }, ...shown.map((n) => h('li', null, n)), more > 0 ? h('li', { class: 'recolor-more' }, t('ほか {n} 件', { n: more })) : null);
  };

  const skippedBlocks = (skipped: readonly Skipped[]): HTMLElement[] => {
    const sum = summarize({ written: [], skipped: [...skipped] });
    return (Object.keys(sum.skipped) as SkipReason[]).flatMap((reason) => [
      h('p', { class: 'recolor-reason' }, `${skipText(reason)}（${t('{n} 件', { n: sum.skipped[reason]!.length })}）`),
      names(sum.skipped[reason]!, reason),
    ]);
  };

  /** 結果。知らせは見出し 1 か所（フォーカスを移して読ませる）。飛ばしたものがあれば、成功の言い方にしない。 */
  const showResult = (res: ApplyResult) => {
    const sum = summarize(res);
    const bad = sum.skippedTotal > 0 || res.aborted;
    const headline = [
      res.aborted ? t('中止しました。') : '',
      sum.changed > 0
        ? sum.skippedTotal > 0 ? t('{n} 件を変えました。{m} 件は飛ばしました。', { n: sum.changed, m: sum.skippedTotal }) : t('{n} 件を変えました。', { n: sum.changed })
        : t('変えたものはありません。{m} 件を飛ばしました。', { m: sum.skippedTotal }),
    ].join('');
    const title = h('h3', { class: `recolor-result-title${bad ? ' warn' : ''}`, tabIndex: -1 }, headline);
    const pending = res.written.filter((w) => w.promotionPending).length;
    result.replaceChildren(...[
      title,
      style === 'new' && sum.changed > 0 ? h('p', null, t('元のアイコンは、変わっていません。新しく作った {n} 件は、ライブラリの一覧から削除できます。', { n: sum.changed })) : null,
      style === 'overwrite' && sum.changed > 0 ? h('p', null, t('前の版を 1 つだけ残してあります（もとから前の版があったものは、その版が、書く前の版に置き換わっています）。［元に戻す］で、書く前の中身に書き直します（ほかの人が変えたものは戻しません）。あとからは、アイコンごとの［前の版に戻す］でも戻せます。')) : null,
      pending > 0 ? h('p', { class: 'warn' }, t('{n} 件は、前の版の準備が途中で止まっています（次に開くとき、自動で完了します）。', { n: pending })) : null,
      ...skippedBlocks(res.skipped)].filter((x): x is HTMLElement => x !== null));
    title.focus();
  };

  const showUndoResult = (left: number) => {
    const failed = undoFailed.length;
    // 中止して手を付けなかった分は、警告にしない（［残りを元に戻す］で続けられる）。戻せなかったものがあるときだけ警告の見た目
    const head = left > 0
      ? t('中止しました。{n} 件を元に戻しました。残り {k} 件は［残りを元に戻す］で戻せます。', { n: undoRestored, k: left }) + (failed > 0 ? ` ${t('{m} 件は戻せませんでした。', { m: failed })}` : '')
      : failed > 0 ? t('{n} 件を元に戻しました。{m} 件は戻せませんでした。', { n: undoRestored, m: failed }) : t('{n} 件を元に戻しました。', { n: undoRestored });
    const title = h('h3', { class: `recolor-result-title${failed > 0 ? ' warn' : ''}`, tabIndex: -1 }, head);
    result.replaceChildren(
      title,
      h('p', null, t('戻したあとも、ホストの前の版には、色を変えた版が残ります（アイコンごとの［前の版に戻す］で、もう一度行き来できます）。')),
      ...skippedBlocks(undoFailed));
    title.focus();
  };

  // ---- 書き込む・元に戻す ----
  async function start(): Promise<void> {
    if (phase !== 'setup' || applyBtn.disabled) return;
    const op = readOp();
    abort = { aborted: false };
    abortNoted = false;
    // 書き込むのは、プレビューで「変える」と見せたものだけ。ほかは、ホストを呼ばずに、プレビューで見せた理由のまま飛ばす
    const plan = planApply(previewRows());
    setPhase('running');
    running.focus();
    progressBar.max = plan.items.length;
    progressBar.value = 0;
    progressLabel.textContent = t('0 / {total} 件', { total: plan.items.length });
    let res: ApplyResult;
    try {
      res = await applyRecolor(plan.items, op, style, env, host, {
        signal: abort,
        newNameSuffix: t('（色違い）'),
        onProgress: (done, total) => {
          progressBar.value = done;
          progressLabel.textContent = `${t('{n} / {total} 件', { n: done, total })}${abortNoted ? ` ${t('（中止しています。いまの 1 件が終わると止まります）')}` : ''}`;
        },
      });
    } catch (e) {
      // applyRecolor は 1 件の失敗を飛ばして進むので、ここへ来るのは想定外だけ
      res = { written: [], skipped: plan.items.map((r) => ({ id: r.id, name: r.name, reason: 'error' as const, message: (e as Error).message })), aborted: false };
    }
    // 書かなかったもの（プレビューで飛ばしたもの）を、一覧の並びの順に混ぜる
    const order = new Map(rows.map((r, i) => [r.icon.id, i] as const));
    res = { ...res, skipped: [...plan.skipped, ...res.skipped].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)) };
    undoTargets = res.written.filter((w) => w.before !== null);
    undoFailed = [];
    undoRestored = 0;
    changed = res.written.length > 0;
    if (style === 'new' && res.written.length > 0) adjustLibraryCount(res.written.length);
    setPhase('done');
    showResult(res);
    if (changed) await reloadList();
  }

  async function undo(): Promise<void> {
    if ((phase !== 'done' && phase !== 'undone') || undoTargets.length === 0) return;
    abort = { aborted: false };
    abortNoted = false;
    setPhase('undoing');
    running.focus();
    const written = undoTargets;
    progressBar.max = written.length;
    progressBar.value = 0;
    progressLabel.textContent = t('元に戻しています…');
    let u: UndoResult;
    try {
      u = await undoRecolor(written, host, {
        signal: abort,
        onProgress: (done, total) => {
          progressBar.value = done;
          progressLabel.textContent = `${t('{n} / {total} 件', { n: done, total })}${abortNoted ? ` ${t('（中止しています。いまの 1 件が終わると止まります）')}` : ''}`;
        },
      });
    } catch (e) {
      u = { restored: [], skipped: written.map((w) => ({ id: w.id, name: w.name, reason: 'error' as const, message: (e as Error).message })) };
    }
    // 中止して残ったものは、続きができるよう取っておく
    const left = new Set(u.skipped.filter((x) => x.reason === 'notRun').map((x) => x.id));
    undoTargets = written.filter((w) => left.has(w.id));
    undoRestored += u.restored.length;
    undoFailed = [...undoFailed, ...u.skipped.filter((x) => x.reason !== 'notRun')];
    setPhase('undone');
    showUndoResult(undoTargets.length);
    await reloadList();
  }

  async function reloadList(): Promise<void> {
    try {
      await opts.reload();
    } catch (e) {
      // 書き込みは済んでいる。一覧が古いままなので、見える形で知らせる
      opts.toast?.(t('一覧を読み直せませんでした：{message}', { message: (e as Error).message }), 'error');
    }
  }

  const modal = openModal(t('色をそろえる（{n} 件）', { n: icons.length }), root, {
    size: 'lg',
    footer: [applyBtn, undoBtn, abortBtn, cancelBtn],
    // Enter で、そろえる（書き込む）が走らないよう、Enter での決定は使わない（スライダー・色の入力の上の Enter で書き込んでしまわない）
    submitOnEnter: false,
    // 書き込み中に閉じようとしたら、閉じずに、中止にする（途中で消えて、結果が見えなくならないため）
    beforeClose: () => {
      if (phase === 'running' || phase === 'undoing') {
        requestAbort();
        return false;
      }
      return true;
    },
    onClose: () => {
      closed = true;
      gen++;
      window.clearTimeout(timer);
      opts.onClosed(changed);
    },
  });
  setPhase('setup');
  updateSummary();
  void load().catch((e: unknown) => {
    loading = false;
    refreshing = false;
    opts.toast?.(t('プレビューを作れませんでした：{message}', { message: (e as Error).message }), 'error');
    updateSummary();
  });
}
