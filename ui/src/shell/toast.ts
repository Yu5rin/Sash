// 通知（トースト）。画面右下に最大 3 件まで積む。
// - エラーは role="alert" で読み上げ、利用者が閉じるまで残す（読み逃すと原因が分からなくなるため）
// - それ以外は 4〜6 秒で消える。マウスを乗せている間・フォーカスがある間は止める
// - 「元に戻す」「開く」などのボタンを 1 つ付けられる

import { h, svg } from '../dom';
import { t } from '../i18n';
import { uiIcons } from '../icons';
import { shellIcons } from './icons';

export type ToastKind = 'info' | 'success' | 'warning' | 'error';

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface ToastOptions {
  /** ボタン付きでも、同じ内容が出ていれば重ねない。 */
  once?: boolean;
  kind?: ToastKind;
  message: string;
  action?: ToastAction;
  /** 消えるまでのミリ秒。0 なら閉じるまで残す。省略時は種類ごとの既定値（エラーは残す）。 */
  timeout?: number;
}

export interface ToastHandle {
  close(): void;
  /** 文言を差し替える（「反映しています…」→ 結果、のように同じ通知を使い回す）。 */
  update(opts: ToastOptions): void;
}

const MAX_TOASTS = 3;

/** 種類ごとの既定の表示時間。警告は読む量が多いことが多いので長めにする。 */
export const DEFAULT_TIMEOUT: Readonly<Record<ToastKind, number>> = { info: 5000, success: 4000, warning: 6000, error: 0 };

const ICONS: Readonly<Record<ToastKind, string>> = { info: uiIcons.info, success: shellIcons.success, warning: uiIcons.warning, error: uiIcons.error };

interface Entry {
  el: HTMLElement;
  opts: Required<Pick<ToastOptions, 'kind' | 'message'>> & ToastOptions;
  timer: number | undefined;
  remaining: number;
  startedAt: number;
  paused: boolean;
  close: () => void;
  /** 文言の要素。update で文言だけを差し替えるために持つ。 */
  messageEl?: HTMLElement;
  actionEl?: HTMLButtonElement;
}

const entries: Entry[] = [];

function container(): HTMLElement {
  let host = document.getElementById('toasts');
  if (!host) {
    // #app の外に置く（ダイアログを開いて #app を inert にしても通知は操作できるように）
    host = h('div', { id: 'toasts', class: 'toasts' });
    document.body.append(host);
  }
  return host;
}

function schedule(entry: Entry): void {
  window.clearTimeout(entry.timer);
  entry.timer = undefined;
  if (entry.remaining <= 0 || entry.paused) return;
  entry.startedAt = Date.now();
  // テスト環境の破棄後に遅れて発火しても DOM を触らない
  entry.timer = window.setTimeout(() => {
    if (typeof window !== 'undefined') entry.close();
  }, entry.remaining);
}

function pause(entry: Entry): void {
  if (entry.paused) return;
  entry.paused = true;
  if (entry.timer !== undefined) {
    window.clearTimeout(entry.timer);
    entry.timer = undefined;
    entry.remaining = Math.max(1000, entry.remaining - (Date.now() - entry.startedAt));
  }
}

function resume(entry: Entry): void {
  if (!entry.paused) return;
  // 中にフォーカスが残っている間は止めたままにする
  if (entry.el.matches(':hover') || entry.el.contains(document.activeElement)) return;
  entry.paused = false;
  schedule(entry);
}

function render(entry: Entry): void {
  const { kind, message, action } = entry.opts;
  entry.el.className = `toast ${kind}`;
  // エラーはすぐに読み上げる。それ以外は控えめに
  entry.el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  entry.el.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');
  entry.messageEl = h('span', { class: 'toast-message' }, message);
  // 押したときの処理は、その時点の opts から引く（update で文言だけ差し替えたときも、新しい処理が走るように）
  entry.actionEl = action
    ? h('button', { type: 'button', class: 'toast-action', onclick: () => { const run = entry.opts.action?.run; entry.close(); run?.(); } }, action.label) as HTMLButtonElement
    : undefined;
  entry.el.replaceChildren(
    h('span', { class: 'toast-icon' }, svg(ICONS[kind])),
    entry.messageEl,
    ...(entry.actionEl ? [entry.actionEl] : []),
    h('button', { type: 'button', class: 'icon-button toast-close', title: t('通知を閉じる'), 'aria-label': t('通知を閉じる'), onclick: () => entry.close() }, svg(uiIcons.close)),
  );
}

/**
 * 種類とボタンの有無が同じなら、文言（とボタンの文字）だけを差し替える。
 * 進み具合のように何度も update される通知でボタンを作り直すと、押している最中（mousedown と mouseup の間）に
 * ボタンが入れ替わってクリックにならず、フォーカスも失われ、読み上げも毎回やり直しになるため。
 */
function patch(entry: Entry, prev: Entry['opts']): boolean {
  const next = entry.opts;
  if (prev.kind !== next.kind || !prev.action !== !next.action || !entry.messageEl) return false;
  if (entry.messageEl.textContent !== next.message) entry.messageEl.textContent = next.message;
  if (next.action && entry.actionEl && entry.actionEl.textContent !== next.action.label) entry.actionEl.textContent = next.action.label;
  return true;
}

/** 通知を出す。 */
export function toast(opts: ToastOptions): ToastHandle {
  const kind = opts.kind ?? 'info';
  const host = container();

  // 出ている通知と同じ内容なら、新しく積まずに時間だけ延ばす（連打で同じ通知が並ばないように）
  // ボタン付きは、状態が違えば別の知らせになりうるので、呼び出し側が once を指定したときだけまとめる
  const last = !opts.action || opts.once ? entries.find((e) => e.el.isConnected && e.opts.message === opts.message && e.opts.kind === kind) : undefined;
  if (last) {
    // 押したときの処理は、新しいほうにする
    last.opts = { ...last.opts, ...opts, kind };
    last.remaining = opts.timeout ?? DEFAULT_TIMEOUT[kind];
    schedule(last);
    return { close: last.close, update: (o) => updateEntry(last, o) };
  }

  const el = h('div', { class: `toast ${kind}` });
  const entry: Entry = {
    el,
    opts: { ...opts, kind },
    timer: undefined,
    remaining: opts.timeout ?? DEFAULT_TIMEOUT[kind],
    startedAt: Date.now(),
    paused: false,
    close: () => {
      const i = entries.indexOf(entry);
      if (i < 0) return;
      entries.splice(i, 1);
      window.clearTimeout(entry.timer);
      // 閉じた通知にフォーカスがあったら、行き場を失わないよう本文へ戻す
      const hadFocus = el.contains(document.activeElement);
      el.remove();
      if (hadFocus) (document.querySelector<HTMLElement>('.modal:last-of-type') ?? document.body).focus?.();
    },
  };
  el.addEventListener('mouseenter', () => pause(entry));
  el.addEventListener('mouseleave', () => resume(entry));
  el.addEventListener('focusin', () => pause(entry));
  el.addEventListener('focusout', () => window.setTimeout(() => resume(entry), 0));
  render(entry);
  entries.push(entry);
  host.append(el);

  // 多すぎるときは古いものから消す。閉じるまで残すエラーは、ほかがあればなるべく残す。
  // いま出した通知は候補から外す（エラーが 3 件残っているときに、新しい通知が出た瞬間に消えてしまわないように）。
  // ほかがすべてエラーなら、いちばん古いエラーを閉じる
  while (entries.length > MAX_TOASTS) {
    const others = entries.filter((e) => e !== entry);
    const victim = others.find((e) => e.opts.kind !== 'error') ?? others[0]!;
    victim.close();
  }
  schedule(entry);
  return { close: entry.close, update: (o) => updateEntry(entry, o) };
}

function updateEntry(entry: Entry, opts: ToastOptions): void {
  if (!entries.includes(entry)) {
    toast(opts);
    return;
  }
  const kind = opts.kind ?? 'info';
  const prev = entry.opts;
  entry.opts = { ...opts, kind };
  entry.remaining = opts.timeout ?? DEFAULT_TIMEOUT[kind];
  if (!patch(entry, prev)) render(entry);
  schedule(entry);
}

/** すべての通知を閉じる（テスト用）。 */
export function clearToasts(): void {
  for (const e of [...entries]) e.close();
}

/**
 * 従来の呼び出し形（toast(message, kind)）。views/bottom.ts やダイアログに渡している関数と同じ形。
 * 'error' 以外の種類も受け付ける。
 */
export function notify(message: string, kind: ToastKind = 'info'): void {
  toast({ kind, message });
}
