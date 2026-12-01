// レイヤーのパネル（右の列の 4 つ目のタブ。SPEC §31.12）：一覧・追加・複製・削除・名前・並べ替え・結合・表示・不透明度。DOM の組み立てだけで、
// 絵と履歴の処理は session.ts にある（ここは、状態を表示に写し、操作を session に渡す）。
// 一覧は role="listbox"（上が前面）。矢印・Home・End で作業中のレイヤーを替え、Space で表示の切り替え、Enter／F2 で名前、Delete で削除、Alt＋上下で並べ替え。
// 断りと注意の表示は、session のそのときの状態から決める（古い断りが残らない）。読み上げは session.onAnnounce の 1 つだけにして、表示の欄は role を付けない（二重にしない）。

import { h } from '../../dom';
import { t } from '../../i18n';
import { MAX_LAYERS, type Layer } from './layers';
import type { Panel } from './paintPanels';
import type { PaintSession } from './session';

export interface LayerPanelHooks {
  /** 中身のあるレイヤーを消す前の確認。続けてよければ true。 */
  confirmDelete(name: string): Promise<boolean>;
}

export interface LayerPanel extends Panel {
  /** 名前を直している最中か（Esc は、名前の入力を閉じるものになる）。 */
  readonly renaming: boolean;
  /** 名前の入力を取り消す。取り消したら true。 */
  cancelRename(): boolean;
  /** 一覧の作業中の行へフォーカスを移す。 */
  focusActive(): void;
  /** タブが開いている・閉じているか（閉じている間は、縮小の絵を描かない。開いたら描き直す）。 */
  setVisible(v: boolean): void;
}

const EYE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5c2 0 3.7.6 5.2 1.4M22 12s-3.6 6.5-10 6.5c-2 0-3.7-.6-5.2-1.4"/><path d="M4 4l16 16"/></svg>';

const THUMB = 24;

export function buildLayerPanel(session: PaintSession, hooks: LayerPanelHooks): LayerPanel {
  const rows = new Map<number, HTMLElement>();
  let renaming: { id: number; input: HTMLInputElement } | null = null;
  let thumbTimer = 0;
  let visible = false;

  const scope = h('p', { class: 'paint-layer-scope muted small' });
  const list = h('div', { class: 'paint-layer-list', role: 'listbox', 'aria-label': t('レイヤー（上が前面）'), 'aria-orientation': 'vertical' });

  // ---- 不透明度（作業中のレイヤー）。動かしている間は見た目だけ、離したら 1 手 ----
  const range = h('input', { type: 'range', min: 0, max: 100, value: 100, class: 'paint-layer-opacity-range', 'aria-label': t('不透明度'), dataset: { layer: 'opacity' } }) as HTMLInputElement;
  const num = h('input', { type: 'number', min: 0, max: 100, value: 100, class: 'paint-num paint-layer-opacity-num', 'aria-label': t('{name}の数値', { name: t('不透明度') }) }) as HTMLInputElement;
  const apply = (v: number, final: boolean) => {
    if (Number.isNaN(v)) return;
    session.setLayerOpacity(session.activeLayer, v, final);
  };
  range.addEventListener('input', () => {
    num.value = range.value;
    apply(Number(range.value), false);
  });
  range.addEventListener('change', () => apply(Number(range.value), true));
  // 動かして元の値に戻して離すと change が出ないことがある：離したとき・フォーカスが外れたときにも、1 手にまとめる
  range.addEventListener('pointerup', () => apply(Number(range.value), true));
  range.addEventListener('blur', () => apply(Number(range.value), true));
  num.addEventListener('change', () => {
    if (num.value.trim() === '') return;
    apply(Number(num.value), true);
  });
  const opacityRow = h('label', { class: 'paint-slider paint-layer-opacity' }, h('span', { class: 'paint-slider-label' }, t('不透明度')), range, num);

  // ---- ボタン ----
  const act = (key: string, text: string, title: string, onclick: () => void): HTMLButtonElement => {
    const btn = h('button', { type: 'button', class: 'small paint-layer-btn', title, dataset: { layerAction: key },
      // 押した結果、そのボタンが押せなくなる（最後の 1 枚になった・いちばん下になった）と、フォーカスが失われて、キーが届かなくなる：一覧の行へ移す
      onclick: () => {
        onclick();
        keepFocus(btn);
      } }, text) as HTMLButtonElement;
    return btn;
  };
  /** ボタンが押せなくなって、フォーカスが失われたら、作業中の行へ移す。 */
  function keepFocus(btn: HTMLButtonElement): void {
    window.setTimeout(() => {
      if (btn.disabled && (document.activeElement === btn || document.activeElement === document.body || !document.activeElement)) focusRow(session.activeLayer);
    }, 0);
  }
  const addBtn = act('add', t('＋追加'), t('空のレイヤーを、作業中のレイヤーの上に足します (Ctrl+Shift+N)'), () => session.addLayer());
  const dupBtn = act('duplicate', t('複製'), t('作業中のレイヤーを複製します (Ctrl+J)'), () => session.duplicateLayer());
  const delBtn = act('delete', t('削除'), t('作業中のレイヤーを削除します（中身があるときは確かめます）(Delete)'), () => void deleteActive());
  const upBtn = act('up', t('上へ'), t('作業中のレイヤーを 1 つ上（前面）へ動かします (Ctrl+])'), () => session.moveLayer(1));
  const downBtn = act('down', t('下へ'), t('作業中のレイヤーを 1 つ下（背面）へ動かします (Ctrl+[)'), () => session.moveLayer(-1));
  const mergeBtn = act('merge-down', t('下と結合'), t('作業中のレイヤーを、すぐ下のレイヤーと 1 枚にします (Ctrl+E)。非表示のレイヤーとは結合できません'), () => session.mergeDownLayer());
  const mergeAllBtn = act('merge-all', t('すべて結合'), t('すべてのレイヤーを 1 枚にします。非表示のレイヤーがあるときは結合できません'), () => session.mergeAllLayers());
  const actions = h('div', { class: 'paint-actions paint-layer-actions' }, addBtn, dupBtn, delBtn, upBtn, downBtn, mergeBtn, mergeAllBtn);

  // 断り（表示のための欄。読み上げは onAnnounce の 1 つだけ：role を付けない）と、非表示のレイヤーがあるときの注意
  const note = h('p', { class: 'small paint-layer-note', hidden: true });
  const hint = h('p', { class: 'muted small paint-layer-hint', hidden: true });

  // スタンプ・文字を確定するときの置き先（SPEC §31.14）
  const placeBox = h('input', { type: 'checkbox', dataset: { layer: 'place-new' }, onchange: () => { session.placeToNewLayer = placeBox.checked; sync(); } }) as HTMLInputElement;
  const placeNote = h('p', { class: 'muted small paint-layer-place-note', hidden: true });
  const placeRow = h('label', { class: 'check paint-layer-place', title: t('オンなら、確定するスタンプ・文字が新しいレイヤー（「スタンプ」「文字」）になります。オフなら、作業中のレイヤーに焼き込みます') }, placeBox, t('スタンプ・文字は新しいレイヤーに置く'));

  // ---- 行 ----
  const rowOf = (el: EventTarget | null): HTMLElement | null => (el instanceof Element ? el.closest<HTMLElement>('.paint-layer-row') : null);
  const indexOf = (row: HTMLElement | null): number => (row ? session.layerRows.findIndex((l) => String(l.id) === row.dataset['id']) : -1);

  function focusRow(index: number): void {
    const l = session.layerRows[index];
    if (!l) return;
    rows.get(l.id)?.focus({ preventScroll: false });
  }

  async function deleteActive(index = session.activeLayer): Promise<void> {
    if (session.layerTotal < 2) {
      // 断りも session が理由を残す（見える形で出る）
      session.deleteLayer(index);
      return;
    }
    // 置いているものが、空のレイヤーに確定されて、中身になることがある：確定してから、空かどうかを決める
    const target = session.layerRows[index];
    if (!target) return;
    session.commitPending();
    const at = session.layerRows.findIndex((x) => x.id === target.id);
    const l = session.layerRows[at];
    if (!l) return;
    if (!session.isLayerBlank(at) && !(await hooks.confirmDelete(l.name))) return;
    const now = session.layerRows.findIndex((x) => x.id === l.id);
    if (now >= 0) session.deleteLayer(now);
    keepFocus(delBtn);
  }

  function startRename(index: number): void {
    const l = session.layerRows[index];
    const row = l ? rows.get(l.id) : null;
    if (!l || !row || renaming) return;
    const nameEl = row.querySelector<HTMLElement>('.paint-layer-name')!;
    const input = h('input', { type: 'text', class: 'paint-layer-name-input', value: l.name, maxlength: 64, spellcheck: false, 'aria-label': t('レイヤーの名前') }) as HTMLInputElement;
    renaming = { id: l.id, input };
    nameEl.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (commit: boolean, refocus = true) => {
      if (done) return;
      done = true;
      renaming = null;
      const id = l.id;
      const value = input.value;
      // 先に表示を戻してから、名前を渡す（渡すと再描画が起きる）
      input.replaceWith(nameEl);
      if (commit) {
        const at = session.layerRows.findIndex((x) => x.id === id);
        if (at >= 0) session.renameLayer(at, value);
      }
      sync();
      // Enter・Esc で終えたときだけ、一覧の行へフォーカスを戻す（キャンバスなどを押して外れたときは、押した先のフォーカスを奪わない）
      if (refocus) rows.get(id)?.focus();
    };
    input.addEventListener('keydown', (e) => {
      // 日本語の変換中の Enter・Esc は、変換のもの
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      }
    });
    input.addEventListener('blur', () => finish(true, false));
    cancel = () => finish(false);
  }
  let cancel: (() => void) | null = null;

  list.addEventListener('click', (e) => {
    const eye = (e.target as HTMLElement).closest<HTMLElement>('.paint-layer-eye');
    const row = rowOf(e.target);
    const i = indexOf(row);
    if (i < 0) return;
    if (eye) {
      session.toggleLayerVisible(i);
      return;
    }
    if (renaming) return;
    session.selectLayer(i);
    // 確定でレイヤーが差し込まれても、いま作業中の行（押したレイヤー）へ
    focusRow(session.activeLayer);
  });
  list.addEventListener('dblclick', (e) => {
    if ((e.target as HTMLElement).closest('.paint-layer-eye')) return;
    const i = indexOf(rowOf(e.target));
    if (i >= 0) startRename(i);
  });
  list.addEventListener('keydown', (e) => {
    if (renaming || e.isComposing) return;
    const row = rowOf(e.target);
    const i = indexOf(row);
    if (i < 0 || e.target !== row) return;
    const n = session.layerTotal;
    const go = (to: number) => {
      e.preventDefault();
      e.stopPropagation();
      const k = Math.min(Math.max(to, 0), n - 1);
      session.selectLayer(k);
      // 確定でレイヤーが差し込まれても、いま作業中の行（選んだレイヤー）へ
      focusRow(session.activeLayer);
    };
    // 一覧は上が前面（index が大きい）。上の矢印は、1 つ上（前面）のレイヤーへ
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      e.stopPropagation();
      if (i !== session.activeLayer) session.selectLayer(i);
      session.moveLayer(e.key === 'ArrowUp' ? 1 : -1);
      focusRow(session.activeLayer);
    } else if (e.key === 'ArrowUp') go(i + 1);
    else if (e.key === 'ArrowDown') go(i - 1);
    else if (e.key === 'Home') go(n - 1);
    else if (e.key === 'End') go(0);
    else if (e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      session.toggleLayerVisible(i);
    } else if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault();
      e.stopPropagation();
      startRename(i);
    } else if (e.key === 'Delete') {
      e.preventDefault();
      e.stopPropagation();
      // 選ぶと、置いているものの確定でレイヤーが差し込まれて番号がずれることがある：id で追う
      const target = session.layerRows[i]!;
      if (i !== session.activeLayer) session.selectLayer(i);
      void deleteActive(session.layerRows.findIndex((x) => x.id === target.id));
    }
  });

  function buildRow(l: Layer): HTMLElement {
    const eye = h('button', { type: 'button', class: 'paint-layer-eye', tabIndex: -1 }) as HTMLButtonElement;
    const thumb = h('canvas', { class: 'paint-layer-thumb', width: THUMB, height: THUMB, 'aria-hidden': 'true' });
    const name = h('span', { class: 'paint-layer-name' });
    const meta = h('span', { class: 'paint-layer-meta muted small' });
    return h('div', { class: 'paint-layer-row', role: 'option', tabIndex: -1, dataset: { id: String(l.id) } }, eye, thumb, name, meta);
  }

  function syncRow(row: HTMLElement, l: Layer, index: number, activeIndex: number): void {
    const isActive = index === activeIndex;
    row.setAttribute('aria-selected', String(isActive));
    row.tabIndex = isActive ? 0 : -1;
    row.classList.toggle('active', isActive);
    row.classList.toggle('hidden-layer', !l.visible);
    row.dataset['index'] = String(index);
    const eye = row.querySelector<HTMLButtonElement>('.paint-layer-eye')!;
    eye.setAttribute('aria-pressed', String(l.visible));
    eye.setAttribute('aria-label', l.visible ? t('表示：{name}（押すと非表示）', { name: l.name }) : t('非表示：{name}（押すと表示）', { name: l.name }));
    eye.title = l.visible ? t('表示しています。押すと非表示にします (Space)') : t('非表示です。完了した絵には入りません。押すと表示します (Space)');
    // 目の絵は、表示の状態が変わったときだけ入れ替える（描いている間は、同期が何度も走る）
    if (eye.dataset['vis'] !== (l.visible ? '1' : '0')) {
      eye.dataset['vis'] = l.visible ? '1' : '0';
      eye.innerHTML = l.visible ? EYE : EYE_OFF;
    }
    const nameEl = row.querySelector<HTMLElement>('.paint-layer-name');
    if (nameEl) nameEl.textContent = l.name;
    row.querySelector<HTMLElement>('.paint-layer-meta')!.textContent = l.opacity < 100 ? `${l.opacity}%` : '';
    // 読み上げは、名前・表示・不透明度・番号（上から）を 1 つの名前にまとめる
    row.setAttribute('aria-label', t('{name}、{state}、不透明度 {opacity}%、上から {n} 枚目', { name: l.name, state: l.visible ? t('表示') : t('非表示'), opacity: l.opacity, n: session.layerTotal - index }));
  }

  function drawThumbs(): void {
    thumbTimer = 0;
    if (!visible) return;
    const size = session.doc.size;
    const tmp = document.createElement('canvas');
    tmp.width = size;
    tmp.height = size;
    const tctx = tmp.getContext('2d');
    if (!tctx) return;
    session.layerRows.forEach((l) => {
      const c = rows.get(l.id)?.querySelector<HTMLCanvasElement>('.paint-layer-thumb');
      const ctx = c?.getContext('2d');
      if (!c || !ctx || l.pixels.width !== size) return;
      tctx.putImageData(new ImageData(new Uint8ClampedArray(l.pixels.data), size, size), 0, 0);
      ctx.clearRect(0, 0, THUMB, THUMB);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tmp, 0, 0, THUMB, THUMB);
    });
  }

  function scheduleThumbs(): void {
    if (!visible || thumbTimer) return;
    thumbTimer = window.setTimeout(drawThumbs, 80);
  }

  function sync(): void {
    const layers = session.layerRows;
    const n = layers.length;
    const activeIndex = session.activeLayer;
    // 行は、レイヤーの id で作り・使い回す（並べ替えても、フォーカスと縮小の絵が残る）
    const live = new Set(layers.map((l) => l.id));
    for (const [id, row] of rows) {
      if (!live.has(id)) {
        row.remove();
        rows.delete(id);
      }
    }
    const hadFocus = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset['id'] : undefined;
    const ordered = [...layers].reverse(); // 上が前面
    ordered.forEach((l, k) => {
      let row = rows.get(l.id);
      if (!row) {
        row = buildRow(l);
        rows.set(l.id, row);
      }
      syncRow(row, l, n - 1 - k, activeIndex);
      if (list.children[k] !== row) list.insertBefore(row, list.children[k] ?? null);
    });
    if (hadFocus && rows.get(Number(hadFocus)) && document.activeElement !== rows.get(Number(hadFocus)) && !renaming) rows.get(Number(hadFocus))!.focus({ preventScroll: true });

    const cur = layers[activeIndex]!;
    scope.title = '';
    scope.textContent = n === 1 ? t('レイヤーは 1 枚です（追加すると、重ねて描けます）') : t('作業中：「{name}」（上から {i} 枚目／全 {n} 枚）', { name: cur.name, i: n - activeIndex, n });
    if (session.activeInvisible) scope.textContent = `${scope.textContent}${t('（非表示）')}`;
    scope.title = scope.textContent ?? '';
    // 動かしている最中（離す前）でなければ、いつも状態に合わせる（元に戻すで値が戻る。フォーカスが残っていても）
    if (!session.opacityPending) {
      range.value = String(cur.opacity);
      num.value = String(cur.opacity);
    }
    addBtn.title = n >= MAX_LAYERS ? t('レイヤーは 8 枚までです。下と結合するか、削除してから足してください') : t('空のレイヤーを、作業中のレイヤーの上に足します (Ctrl+Shift+N)');
    delBtn.disabled = n < 2;
    upBtn.disabled = activeIndex >= n - 1;
    downBtn.disabled = activeIndex <= 0;
    mergeBtn.disabled = activeIndex <= 0;
    mergeAllBtn.disabled = n < 2;
    // 断りは、そのときの状態から決まる（session.layerNote は、状態が変わると null になる）
    const text = session.layerNote;
    note.hidden = text === null;
    note.textContent = text ?? '';
    const anyHidden = layers.some((l) => !l.visible);
    hint.hidden = !anyHidden;
    hint.textContent = anyHidden ? t('非表示のレイヤーは、完了した絵に入りません') : '';
    placeBox.checked = session.placeToNewLayer;
    const placeText = session.placedLayerNote;
    placeNote.hidden = placeText === null;
    placeNote.textContent = placeText ?? '';
    scheduleThumbs();
  }

  return {
    el: h('div', { class: 'paint-layers' },
      scope,
      list,
      opacityRow,
      actions,
      note,
      hint,
      placeRow,
      placeNote),
    get renaming() {
      return renaming !== null;
    },
    cancelRename() {
      if (!renaming) return false;
      cancel?.();
      return true;
    },
    focusActive() {
      focusRow(session.activeLayer);
    },
    setVisible(v: boolean) {
      visible = v;
      if (v) scheduleThumbs();
    },
    sync,
  };
}
