// ライブラリの「選んでまとめて変える」（SPEC §29）：選ぶモードと、下の帯。動的 import の塊（［選んでまとめて変える］を押したときに読む）。
// 一覧の格子（libraryDialog.ts）に、選ぶ／外すの操作と、選んだ印（aria-selected・チェック）を足す。色をそろえるダイアログ（recolorDialog.ts）は、
// ［色をそろえる…］を押したときに、さらに別の塊として読む。状態（選んだもの）は、そのときの一覧から決まる：
// 検索・絞り込みで見えなくなったものは、選びから外す（件数と、変える対象が、見えているものと必ず一致する）。

import './recolor.css';
import { h } from '../dom';
import { addDictionary, t } from '../i18n';
import { en as enRecolor } from '../i18n/en/recolor';
import { RECOLOR_LIMIT, overLimit } from '../icon/recolorLimit';
import type { LibraryIconDto } from '../bridge';
import type { LibrarySelect, LibrarySelectHost } from './libraryDialog';

addDictionary(enRecolor);

const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

export function enterSelectMode(host: LibrarySelectHost): LibrarySelect {
  const { grid } = host;
  const selected = new Set<string>();
  /** 見えているアイコンの id（並びの順）。 */
  let visible: string[] = [];
  /** 範囲の選びの起点。 */
  let anchor: string | null = null;
  /** 色をそろえるダイアログが開いている間は、二重に開かない。 */
  let dialogOpen = false;
  let exited = false;

  const count = h('span', { class: 'library-selcount', role: 'status' });
  const recolorBtn = h('button', { type: 'button', class: 'library-recolor-open', onclick: () => void openRecolor() }, t('色をそろえる…'));
  const allBtn = h('button', { type: 'button', class: 'library-select-all', onclick: () => toggleAll() }, t('すべて選ぶ'));
  const exitBtn = h('button', { type: 'button', class: 'library-select-exit', onclick: () => api.exit() }, t('選ぶのをやめる'));
  const bar = h('div', { class: 'library-selbar', role: 'group', 'aria-label': t('選んだアイコンの操作') }, count, recolorBtn, allBtn, exitBtn);

  grid.classList.add('selecting');
  grid.setAttribute('role', 'listbox');
  grid.setAttribute('aria-multiselectable', 'true');
  grid.setAttribute('aria-label', t('アイコンの一覧（複数を選べます）'));
  host.root.insertBefore(bar, host.status);

  /** 格子の中で Tab が止まる 1 件（listbox は、Tab で全件を通らず、矢印で移る）。 */
  let current: string | null = null;
  const rove = () => {
    const items = Array.from(grid.querySelectorAll<HTMLElement>('.library-item'));
    const at = items.find((el) => el.dataset['id'] === current) ?? items[0];
    for (const el of items) el.tabIndex = el === at ? 0 : -1;
  };
  const onFocusIn = (e: FocusEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('.library-item');
    if (!el || !grid.contains(el)) return;
    current = el.dataset['id'] ?? null;
    rove();
  };
  grid.addEventListener('focusin', onFocusIn);

  /** 選びの見た目と、帯の表示を、いまの選びに合わせる（格子は作り直さない：フォーカスを保つ）。 */
  const paint = () => {
    for (const el of Array.from(grid.querySelectorAll<HTMLElement>('.library-item'))) {
      const on = selected.has(el.dataset['id'] ?? '');
      el.classList.toggle('library-picked', on);
      el.setAttribute('aria-selected', String(on));
    }
    const n = selected.size;
    const over = overLimit(n);
    count.classList.toggle('warn', over);
    count.textContent = over
      ? t('{n} 件を選んでいます。{max} 件までにしてください', { n, max: RECOLOR_LIMIT })
      : n === 0
        ? t('クリックか Space で選びます（Shift で範囲、Ctrl+A ですべて）。やめるには Esc')
        : t('{n} 件を選んでいます', { n });
    recolorBtn.disabled = n === 0 || over || dialogOpen;
    recolorBtn.title = n === 0 ? t('まず、変えるアイコンを選んでください') : over ? t('一度に変えられるのは {max} 件までです。選び直してください', { max: RECOLOR_LIMIT }) : '';
    const all = visible.length > 0 && visible.every((id) => selected.has(id));
    allBtn.textContent = all ? t('すべて外す') : t('すべて選ぶ');
    allBtn.disabled = visible.length === 0;
  };

  const toggleAll = () => {
    const all = visible.length > 0 && visible.every((id) => selected.has(id));
    for (const id of visible) {
      if (all) selected.delete(id);
      else selected.add(id);
    }
    paint();
  };

  /** 起点から id までの範囲を、選びに足す。 */
  const rangeTo = (id: string) => {
    const a = anchor !== null ? visible.indexOf(anchor) : -1;
    const b = visible.indexOf(id);
    if (a < 0 || b < 0) return false;
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) selected.add(visible[i]!);
    return true;
  };

  const openRecolor = async () => {
    if (dialogOpen || exited || selected.size === 0 || overLimit(selected.size)) return;
    dialogOpen = true;
    paint();
    try {
      const m = await import('./recolorDialog');
      const byId = new Map(host.icons().map((i) => [i.id, i] as const));
      const icons = visible.filter((id) => selected.has(id)).map((id) => byId.get(id)).filter((i): i is LibraryIconDto => i !== undefined);
      m.openRecolorDialog({
        icons,
        reload: () => host.reload(),
        toast: host.toast,
        // 閉じたとき：書き換えたなら、選ぶモードを終える（一覧が変わったので、選びは意味を失う）。何も変えなかったなら、選びを残して続けられる
        onClosed: (changed) => {
          dialogOpen = false;
          if (exited) return;
          if (changed) api.exit();
          else {
            paint();
            recolorBtn.focus();
          }
        },
      });
    } catch (e) {
      dialogOpen = false;
      paint();
      host.toast?.(t('色の一括変更の画面を読み込めませんでした：{message}', { message: (e as Error).message }), 'error');
    }
  };

  // 格子のキー操作（矢印での移動は libraryDialog 側。ここは、選ぶ操作だけを足す）
  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const item = (e.target as HTMLElement).closest<HTMLElement>('.library-item');
    if (!item || !grid.contains(item)) return;
    if (e.key === ' ') {
      // Space は、選ぶ／外す（スクロールさせない）。Shift で範囲
      e.preventDefault();
      const icon = host.icons().find((i) => i.id === item.dataset['id']);
      if (icon) api.activate(icon, e);
    } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
      // 格子の中でだけ、見えているものをすべて選ぶ（検索欄の中の Ctrl+A は、文字の全選択のまま）
      e.preventDefault();
      for (const id of visible) selected.add(id);
      paint();
    } else if (e.shiftKey && ARROWS.has(e.key)) {
      // Shift＋矢印：移った先まで範囲で選ぶ（フォーカスの移動は、libraryDialog の矢印の処理が先に済ませている）
      const now = document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>('.library-item') : null;
      if (now?.dataset['id'] && anchor === null) anchor = item.dataset['id'] ?? null;
      if (now?.dataset['id'] && rangeTo(now.dataset['id'])) paint();
    }
  };
  grid.addEventListener('keydown', onKey);

  const api: LibrarySelect = {
    has: (id) => selected.has(id),
    activate(icon, e) {
      if (e.shiftKey && anchor !== null && rangeTo(icon.id)) {
        // 範囲を足した（起点は動かさない）
      } else {
        if (selected.has(icon.id)) selected.delete(icon.id);
        else selected.add(icon.id);
        anchor = icon.id;
      }
      paint();
    },
    rendered(list) {
      visible = list.map((i) => i.id);
      rove();
      // 見えなくなったもの（絞り込み・削除）の選びは捨てる。起点も、見えなくなれば捨てる
      for (const id of [...selected]) if (!visible.includes(id)) selected.delete(id);
      if (anchor !== null && !visible.includes(anchor)) anchor = null;
      paint();
    },
    exit() {
      if (exited) return;
      exited = true;
      selected.clear();
      grid.removeEventListener('keydown', onKey);
      grid.removeEventListener('focusin', onFocusIn);
      grid.classList.remove('selecting');
      grid.removeAttribute('role');
      grid.removeAttribute('aria-multiselectable');
      grid.removeAttribute('aria-label');
      bar.remove();
      host.exited();
    },
  };
  return api;
}
