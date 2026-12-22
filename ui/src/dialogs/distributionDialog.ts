// 配布前チェックのダイアログ（ツール メニュー。仕様書 §18.2）。集計は distributionCheck.ts、ここは表示と移動だけ。
// 開いている間に問題・VBA の照合・キャンバスの見積もりが変わったら、描き直す（直しながら見られるように）。

import { matchCallbacks } from '../vba';
import { allStatuses, insertStubs, stubTargets } from '../callbacks';
import { notify } from '../clipboard';
import { app } from '../app';
import { vba } from '../callbacks';
import { breakdownText, collectChecks, otherPartItems, syntaxSection, summaryLevel, summaryText, type CheckItem, type CheckLevel, type CheckSection, type FitInput } from '../distributionCheck';
import { h, svg } from '../dom';
import { t } from '../i18n';
import { ensurePixelStats, imageInfoMap } from '../imageStats';
import { uiIcons } from '../icons';
import { getFitReport, widthLabel } from '../views/ribbonFit';
import { openModal } from './modal';

export interface DistributionDialogOptions {
  /** 項目を押したときに、その場所へ移る（ダイアログは閉じてから呼ぶ）。 */
  onNavigate: (item: CheckItem) => void;
}

/** キャンバスが測った結果を、集計に渡す形にする。まだ幅を測っていなければ null。 */
export function currentFitInput(): FitInput | null {
  const r = getFitReport();
  if (r.checkedWidths.length === 0) return null;
  const label = (w: number) => widthLabel(w, r.scale);
  return { entries: r.overflowing, widthLabel: label, widths: r.checkedWidths.map(label).join(t('、')) };
}

const partFile = (v: string): string => (v === 'office2007' ? 'customUI.xml' : 'customUI14.xml');

/** いまの状態で集計する。 */
export function currentChecks(): CheckSection[] {
  const store = app.store;
  if (!store) return [];
  const broken = [...(app.session?.parts.values() ?? [])].flatMap((p) => (p.syncError ? [{ part: partFile(p.version), ...p.syncError }] : []));
  const sections = collectChecks({
    doc: store.doc,
    problems: app.problems,
    statuses: vba.statuses(),
    vbaChecked: vba.status === 'ok',
    vbaNote: vba.statusMessage(),
    imageIds: [...store.images.keys()],
    fit: currentFitInput(),
    modules: vba.status === 'ok' ? vba.modules : null,
    images: imageInfoMap([...store.images.values()]),
    webMark: app.session?.webMark ?? false,
  });
  if (vba.status === 'ok') {
    const others = [...(app.session?.parts.values() ?? [])].filter((p) => p !== store)
      .map((p) => ({ part: partFile(p.version), statuses: matchCallbacks(p.doc, vba.modules) }));
    sections.find((s) => s.id === 'callbacks')?.items.push(...otherPartItems(others));
  }
  return broken.length ? [syntaxSection(broken), ...sections] : sections;
}

const LEVEL_ICON: Readonly<Record<CheckLevel, string>> = { must: uiIcons.warning, should: uiIcons.info, info: uiIcons.info };

/** 項目の印。must のうち severity が error のものは、警告の三角ではなく赤い丸にする（配ってはいけないものだと分かるように）。 */
export const itemIcon = (item: CheckItem): string => (item.level === 'must' && item.severity === 'error' ? uiIcons.error : LEVEL_ICON[item.level]);

export function openDistributionCheck(opts: DistributionDialogOptions): void {
  if (!app.store) return;
  const body = h('div', { class: 'dist-check' });
  // 足りないコールバックは、この画面からもまとめて挿入できる（問題パネルと同じ処理）
  let inserting = false;
  const bulk = h('button', { type: 'button', class: 'footer-start dist-bulk', hidden: true, onclick: () => void insertAll() }) as HTMLButtonElement;
  const syncBulk = (): void => {
    // 構文エラー中は、画面の XML と違う名前の Sub を書いてしまうので挿入させない
    const broken = [...(app.session?.parts.values() ?? [])].some((p) => p.syncError);
    const n = vba.canWrite && !broken ? stubTargets(allStatuses()).targets.length : 0;
    const hadFocus = document.activeElement === bulk;
    bulk.hidden = n === 0;
    bulk.disabled = inserting;
    bulk.textContent = t('未実装 {n} 件をモジュールに挿入', { n });
    if (hadFocus && (bulk.hidden || bulk.disabled)) bulk.closest('.modal')?.querySelector<HTMLElement>('[data-initial-focus]')?.focus();
  };
  const insertAll = async (): Promise<void> => {
    if (inserting) return;
    inserting = true;
    syncBulk();
    try {
      notify({ kind: 'success', message: await insertStubs(allStatuses()) });
    } catch (e) {
      notify({ kind: 'error', message: (e as Error).message });
    } finally {
      inserting = false;
      if (body.isConnected) render();
    }
  };
  const render = () => {
    const sections = currentChecks();
    const level = summaryLevel(sections);
    const header = h('div', { class: `dist-summary ${level === 'ok' ? 'ok' : level}`, role: 'status' },
      svg(level === 'ok' ? uiIcons.info : level === 'error' ? uiIcons.error : uiIcons.warning),
      h('div', null,
        h('strong', null, summaryText(sections)),
        h('span', { class: 'muted' }, breakdownText(sections))));
    const list = sections.map((s) => {
      const count = s.items.length;
      return h('section', { class: `dist-section${count === 0 ? ' empty' : ''}` },
        h('h3', null, h('span', null, s.title), h('span', { class: `dist-count${s.items.some((i) => i.level === 'must' && i.severity === 'error') ? ' error' : s.items.some((i) => i.level === 'must') || (s.unverified ?? 0) > 0 ? ' must' : ''}` }, (s.unverified ?? 0) > 0 ? (count ? `${count} ・ ` : '') + t('未確認 {n}', { n: s.unverified! }) : String(count))),
        s.note ? h('p', { class: 'dist-note muted' }, s.note) : null,
        count === 0 ? null : h('ul', { class: 'dist-items' }, s.items.map((item) =>
          h('li', null, item.target === 'none'
            // 移る先のない案内は、押せるものに見えないよう、ボタンにしない
            ? h('div', { class: `dist-item static ${item.level}` }, svg(itemIcon(item)), h('span', { class: 'dist-text' }, item.text), item.detail ? h('span', { class: 'dist-detail' }, item.detail) : null)
            : h('button', {
            type: 'button',
            class: `dist-item ${item.level}${item.severity === 'error' ? ' error' : ''}`,
            title: item.target === 'callbacks' ? t('コールバックの一覧を開く') : item.target === 'images' ? t('アイコンの一覧を開く') : t('この要素を選ぶ'),
            onclick: () => {
              handle.close();
              opts.onNavigate(item);
            },
          }, svg(itemIcon(item)), h('span', { class: 'dist-text' }, item.text), item.detail ? h('span', { class: 'dist-detail' }, item.detail) : null, h('span', { class: 'dist-go', 'aria-hidden': 'true' }, '›'))))));
    });
    body.replaceChildren(header, ...list);
    syncBulk();
  };
  render();
  // 画像の色合い（暗いテーマで沈むか）は、画像を描いて調べる。調べ終えたら描き直す
  void ensurePixelStats([...(app.store?.images.values() ?? [])]).then((changed) => {
    if (changed && body.isConnected) render();
  });
  const rerender = () => {
    if (body.isConnected) render();
  };
  const footer = [
    bulk,
    app.info.excelInstalled ? h('button', { type: 'button', class: 'footer-start', onclick: () => void vba.refresh() }, t('VBA を再読み込み')) : null,
    // 閉じるだけのボタンは主ボタンにしない（緑は「何かを実行する」ものだけ）。最初のフォーカスは modal 側が決める
    h('button', { type: 'button', 'data-initial-focus': '', onclick: () => handle.close() }, t('閉じる')),
  ].filter((b): b is HTMLButtonElement => b !== null);
  const handle = openModal(t('配布前チェック'), body, {
    size: 'lg',
    key: 'distributionCheck',
    footer,
    onClose: () => {
      app.off('problems', rerender);
      app.off('vba', rerender);
      window.removeEventListener('sash:fitreport', rerender);
    },
  });
  app.on('problems', rerender);
  app.on('vba', rerender);
  window.addEventListener('sash:fitreport', rerender);
}
