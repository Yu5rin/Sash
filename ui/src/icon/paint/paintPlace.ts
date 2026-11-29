// スタンプ・文字の道具の行（SPEC §28）。DOM の組み立てだけで、値は session に渡す（置いているものの処理は session.ts と placed.ts）。
// 既存の部品と選択子がぶつからないよう、専用の class（paint-place-*）と data 属性（data-stamp・data-text）を付ける。

import { h } from '../../dom';
import { t } from '../../i18n';
import { smoothControl, type Panel } from './paintPanels';
import { STAMP_SIZE_MIN } from './placed';
import type { PaintSession } from './session';

export interface PlaceHooks {
  /** スタンプに使う絵を、アイコン集かライブラリから選び直す。 */
  pickStamp(source: 'icons' | 'library'): void;
  /** 選ぶ手段があるか（なければ、ボタンを押せなくして、理由を出す）。 */
  canPick: boolean;
}

const btn = (text: string, title: string, key: string, onclick: () => void): HTMLButtonElement =>
  h('button', { type: 'button', class: 'small paint-place-btn', title, dataset: { place: key }, onclick }, text) as HTMLButtonElement;

/** 数値の欄（ラベル付き）。入力中は、欄の値を上書きしない。 */
function numberField(label: string, title: string, key: string, onValue: (v: number) => void): { el: HTMLElement; input: HTMLInputElement } {
  const input = h('input', { type: 'number', class: 'paint-num paint-place-num', 'aria-label': label, title, dataset: { place: key } }) as HTMLInputElement;
  input.addEventListener('input', () => {
    if (input.value.trim() === '' || Number.isNaN(Number(input.value))) return;
    onValue(Number(input.value));
  });
  return { el: h('label', { class: 'paint-place-field', title }, h('span', { class: 'paint-size-label' }, label), input), input };
}

function gapSelect(session: PaintSession): { el: HTMLElement; select: HTMLSelectElement } {
  const select = h('select', { 'aria-label': t('すき間'), dataset: { place: 'gap' },
    title: t('すき間：置いたものの形を 1 画素広げた範囲だけ、下の絵を透明にしてから重ねます。重ねたものが、下の絵に埋もれず、くっきり見えます'),
    onchange: () => session.setPlacedGap(select.value === '1' ? 1 : 0) },
  h('option', { value: '0' }, t('なし')), h('option', { value: '1' }, t('1 画素'))) as HTMLSelectElement;
  return { el: h('label', { class: 'paint-place-field' }, h('span', { class: 'paint-size-label' }, t('すき間')), select), select };
}

/** スタンプの道具の行：選び直す・大きさ・回転・位置・色・すき間・なめらか。選択範囲と［透明を守る］は効かない（新しく置くものなので）。 */
export function buildStampSettings(session: PaintSession, hooks: PlaceHooks): Panel {
  const pickIcons = btn(t('アイコン集…'), hooks.canPick ? t('アイコン集から選び直します（色と、線／塗りは選ぶ画面で決めます）') : t('この画面では、スタンプに使う絵を選べません'), 'pick-icons', () => hooks.pickStamp('icons'));
  const pickLibrary = btn(t('ライブラリ…'), hooks.canPick ? t('ライブラリのアイコンから選び直します（元の色のまま置けます）') : t('この画面では、スタンプに使う絵を選べません'), 'pick-library', () => hooks.pickStamp('library'));
  pickIcons.disabled = pickLibrary.disabled = !hooks.canPick;
  const size = numberField(t('大きさ'), t('スタンプの大きさ（正方形の 1 辺。画素）。[ ] キーでも 1 ずつ（Shift で 4）変えられます'), 'size', (v) => session.setStampSize(v));
  const angle = numberField(t('回転'), t('スタンプの回転（度。時計まわりが正）。, . キーで 15°（Shift で 1°）ずつ回せます'), 'angle', (v) => session.setStampAngle(v));
  angle.input.min = '-180';
  angle.input.max = '180';
  const center = btn(t('中央に'), t('スタンプを絵の中央に置きます'), 'center', () => session.alignStamp('center'));
  const corner = btn(t('右下に'), t('スタンプを絵の右下にそろえます'), 'corner', () => session.alignStamp('bottomRight'));
  const tint = btn(t('前景色にする'), t('スタンプを、前景色の 1 色で塗ります（形のアルファだけを使います）。前景色を変えると、色もついてきます'), 'tint', () => {
    if (session.primary.a === 0) {
      session.onAnnounce(t('前景色が透明なので、スタンプの色にできません'));
      return;
    }
    session.setStampTint(session.primary);
  });
  const original = btn(t('元の色に戻す'), t('スタンプを、選んだ絵の元の色に戻します'), 'original', () => session.setStampTint(null));
  const gap = gapSelect(session);
  const smooth = smoothControl(session);
  const note = h('span', { class: 'paint-place-note small', role: 'status', dataset: { place: 'note' } });
  const el = h('div', { class: 'paint-settings paint-place-settings', dataset: { placeFor: 'stamp' } },
    pickIcons, pickLibrary, size.el, angle.el, center, corner, tint, original, gap.el, smooth.el, note);
  return {
    el,
    sync() {
      el.hidden = session.tool !== 'stamp';
      const pl = session.placed?.kind === 'stamp' ? session.placed : null;
      const cv = session.doc.size;
      size.input.min = String(STAMP_SIZE_MIN);
      size.input.max = String(cv * 2);
      const fields: [HTMLInputElement, number | null][] = [[size.input, pl?.p.size ?? null], [angle.input, pl?.p.angle ?? null]];
      for (const [input, v] of fields) {
        input.disabled = !pl;
        if (document.activeElement !== input) input.value = v === null ? '' : String(v);
      }
      for (const b of [center, corner, tint, original]) b.disabled = !pl;
      tint.setAttribute('aria-pressed', String(!!pl?.p.tint));
      original.setAttribute('aria-pressed', String(!!pl && !pl.p.tint));
      gap.select.disabled = !pl;
      gap.select.value = String(pl?.p.gap ?? 1);
      smooth.sync();
      // 注意は、そのときの状態から決める（元に戻す・確定・ツールの切り替えで、状況が変われば消える／出る）
      let text = session.placedNote;
      if (!text && pl && session.primary.a === 0) text = pl.p.tint ? t('前景色が透明なので、色は変わりません') : t('前景色が透明なので、［前景色にする］は使えません');
      if (!text && !pl) text = !hooks.canPick ? t('この画面では、スタンプに使う絵を選べません') : session.lastStamp ? t('キャンバスを押すと、同じスタンプを置きます') : t('［アイコン集…］か［ライブラリ…］で、絵を選んでください');
      note.textContent = text ?? '';
      note.classList.toggle('warn', !!session.placedNote);
    },
  };
}
