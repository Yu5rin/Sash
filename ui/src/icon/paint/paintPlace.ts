// スタンプ・文字の道具の行（SPEC §28）。DOM の組み立てだけで、値は session に渡す（置いているものの処理は session.ts と placed.ts）。
// 既存の部品と選択子がぶつからないよう、専用の class（paint-place-*）と data 属性（data-stamp・data-text）を付ける。

import { h } from '../../dom';
import { t } from '../../i18n';
import { colorField, smoothControl, type Panel } from './paintPanels';
import { TEXT_MAX_LENGTH, STAMP_SIZE_MIN } from './placed';
import type { PaintSession } from './session';
import { needsJapaneseFallback } from './text';

export interface FontOption {
  family: string;
  label: string;
  available: boolean;
}

export interface PlaceHooks {
  /** スタンプに使う絵を、アイコン集かライブラリから選び直す。 */
  pickStamp(source: 'icons' | 'library'): void;
  /** 選ぶ手段があるか（なければ、ボタンを押せなくして、理由を出す）。 */
  canPick: boolean;
  fonts: FontOption[];
}

const btn = (text: string, title: string, key: string, onclick: () => void): HTMLButtonElement =>
  h('button', { type: 'button', class: 'small paint-place-btn', title, dataset: { place: key }, onclick }, text) as HTMLButtonElement;

/**
 * 数値の欄（ラベル付き）。入力中は、欄の値を上書きしない。欄を離れたとき（change）は、範囲の外・空の値を、いまの値（current。置いていなければ null）に戻す
 * （9999 と打っても、実際は範囲に収まった値になるので、欄に 9999 が残らないように）。
 */
function numberField(label: string, title: string, key: string, onValue: (v: number) => void, current: () => number | null): { el: HTMLElement; input: HTMLInputElement } {
  const input = h('input', { type: 'number', class: 'paint-num paint-place-num', 'aria-label': label, title, dataset: { place: key } }) as HTMLInputElement;
  input.addEventListener('input', () => {
    if (input.value.trim() === '' || Number.isNaN(Number(input.value))) return;
    onValue(Number(input.value));
  });
  input.addEventListener('change', () => {
    const v = current();
    input.value = v === null ? '' : String(v);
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
  const size = numberField(t('大きさ'), t('スタンプの大きさ（正方形の 1 辺。画素）。[ ] キーでも 1 ずつ（Shift で 4）変えられます'), 'size', (v) => session.setStampSize(v), () => (session.placed?.kind === 'stamp' ? session.placed.p.size : null));
  const angle = numberField(t('回転'), t('スタンプの回転（度。時計まわりが正）。, . キーで 15°（Shift で 1°）ずつ回せます'), 'angle', (v) => session.setStampAngle(v), () => (session.placed?.kind === 'stamp' ? session.placed.p.angle : null));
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
  // 注意は、読み上げる欄（role="status"）にしない：読み上げは onAnnounce の 1 つだけにして、二重にしない（SPEC §27.7 の 7 と同じ。ドラッグ中は、ポインタが動くたびに書き直すので、読み上げが繰り返されてしまう）
  const note = h('span', { class: 'paint-place-note small', dataset: { place: 'note' } });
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

/** 文字の道具の行：フォント・大きさ・太字・縁取り・すき間・なめらか。文字の入力欄は、キャンバスの上に重ねる（paintDialog.ts）。 */
export function buildTextSettings(session: PaintSession, hooks: PlaceHooks): Panel {
  const font = h('select', { 'aria-label': t('フォント'), dataset: { text: 'font' }, title: t('フォント。この PC にないものは選べません。ないフォントを選ぶと、別のフォントで描かれます'),
    onchange: () => session.editText({ font: font.value }) },
  hooks.fonts.map((f) => h('option', { value: f.family, disabled: !f.available }, f.available ? f.label : t('{name}（この PC にありません）', { name: f.label })))) as HTMLSelectElement;
  const px = numberField(t('文字の大きさ'), t('文字の大きさ（画素）。[ ] キーでも 1 ずつ（Shift で 4）変えられます。目安：16 × 16 では漢字 1 文字、32 × 32 では 2〜3 文字までが読めます。小さい漢字は潰れるので、太字にして、なめらかを「なし」にすると読みやすくなります'), 'px', (v) => session.editText({ px: v }), () => (session.placed?.kind === 'text' ? session.placed.p.px : session.textStyle.px));
  const boldBox = h('input', { type: 'checkbox', dataset: { text: 'bold' }, onchange: () => session.editText({ bold: boldBox.checked }) }) as HTMLInputElement;
  const bold = h('label', { class: 'check', title: t('太字。小さな文字は、太字にすると潰れにくくなります') }, boldBox, t('太字'));
  const outline = h('select', { 'aria-label': t('文字の縁取り'), dataset: { text: 'outline' }, title: t('文字の外側に付ける縁取りの太さ（画素）。色は右の欄で決めます'),
    onchange: () => session.editText({ outlineWidth: Number(outline.value) as 0 | 1 | 2 }) },
  h('option', { value: '0' }, t('縁取りなし')), h('option', { value: '1' }, t('縁取り 1')), h('option', { value: '2' }, t('縁取り 2'))) as HTMLSelectElement;
  const outlineColor = colorField(t('縁取りの色'), session.textStyle.outlineColor, (c) => session.editText({ outlineColor: c }));
  const gap = gapSelect(session);
  const smooth = smoothControl(session);
  // 注意は、読み上げる欄（role="status"）にしない：読み上げは onAnnounce の 1 つだけにして、二重にしない（SPEC §27.7 の 7 と同じ。ドラッグ中は、ポインタが動くたびに書き直すので、読み上げが繰り返されてしまう）
  const note = h('span', { class: 'paint-place-note small', dataset: { place: 'note' } });
  const el = h('div', { class: 'paint-settings paint-place-settings', dataset: { placeFor: 'text' } },
    font, px.el, bold, outline, outlineColor.el, gap.el, smooth.el, note);
  return {
    el,
    sync() {
      el.hidden = session.tool !== 'text';
      const pl = session.placed?.kind === 'text' ? session.placed : null;
      const st = session.textStyle;
      const cur = pl?.p ?? { font: st.font, px: st.px, bold: st.bold, outline: { width: st.outlineWidth, color: st.outlineColor }, gap: st.gap, text: '' };
      px.input.min = '6';
      px.input.max = String(session.doc.size);
      if (document.activeElement !== px.input) px.input.value = String(cur.px);
      if (document.activeElement !== font) font.value = hooks.fonts.some((f) => f.family === cur.font && f.available) ? cur.font : (hooks.fonts.find((f) => f.available)?.family ?? '');
      boldBox.checked = cur.bold;
      outline.value = String(cur.outline.width);
      outlineColor.set(cur.outline.color);
      gap.select.value = String(cur.gap);
      smooth.sync();
      // 注意（フォント・日本語・はみ出し・色）。そのときの状態から決める
      let text = session.placedNote;
      const choice = hooks.fonts.find((f) => f.family === cur.font);
      if (!text && pl && choice && !choice.available) text = t('このフォントはこの PC にないので、別のフォントで描かれています');
      if (!text && pl && needsJapaneseFallback(pl.p.text, pl.p.font)) text = t('日本語の部分は、別のフォントで描かれます');
      if (!text && pl && session.primary.a === 0) text = t('前景色が透明なので、色は変わりません');
      if (!text && !pl) text = t('キャンバスを押すと、その位置から文字を入力できます（{n} 文字まで）', { n: TEXT_MAX_LENGTH });
      note.textContent = text ?? '';
      note.classList.toggle('warn', !!text && !!pl);
    },
  };
}
