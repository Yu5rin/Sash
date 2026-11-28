// 設定済み（ブックに埋め込み済み）のアイコンを、あとから描いて編集するための入口（SPEC §25.15）。
// インスペクタ・下部パネル・右クリックメニュー・メニュー・コマンドパレットが、ここを通る。
// ここは起動時の塊に入るので小さく保ち、ペイント画面と画像の処理は、使うときに動的に読み込む（./paint/embeddedEdit）。

import { app } from '../app';
import { notify } from '../clipboard';
import { elementAt, type Path } from '../model';
import { iconTargetPath } from '../iconTarget';
import { t } from '../i18n';

export type IconEditPlan =
  | { kind: 'image'; id: string; target: Path }
  | { kind: 'mso'; name: string; target: Path };

/** 選んでいる要素のアイコンを編集する計画。できないときは、その理由。 */
export function iconEditPlan(path: Path | null | undefined): { plan: IconEditPlan } | { reason: string } {
  const store = app.store;
  if (!store || !path) return { reason: t('アイコンを持つコントロール（ボタンなど）を選ぶと使えます') };
  // 構文エラー中は、画像の保存も付け替えも断られる。描いた絵を失わないよう、入口で断る
  if (store.syncError) return { reason: t('XML に構文エラーがあるため、アイコンを編集できません。先に XML エディタでエラーを直してください') };
  const target = iconTargetPath(store.doc, path);
  const el = target ? elementAt(store.doc, target) : null;
  if (!target || !el) return { reason: t('ボタンなど、アイコンを持てるコントロールを選ぶと使えます') };
  const id = el.getAttribute('image');
  if (id) return store.images.has(id) ? { plan: { kind: 'image', id, target } } : { reason: t('画像「{id}」がブックに見つかりません', { id }) };
  const mso = el.getAttribute('imageMso');
  if (mso) return mso && app.info.excelInstalled ? { plan: { kind: 'mso', name: mso, target } } : { reason: t('組み込みアイコンを画像として取り込むには、Excel が必要です') };
  if (el.hasAttribute('getImage')) return { reason: t('VBA で返すアイコンは、ここでは編集できません') };
  return { reason: t('アイコンが設定されていません。先にアイコンを設定してください') };
}

/** 選んでいる要素のアイコンを編集する理由なしの可否（メニューの有効・無効）。 */
export function canEditIcon(path: Path | null | undefined): boolean {
  return 'plan' in iconEditPlan(path);
}

/** メニュー・コマンドパレットで無効のときの理由。 */
export function editIconHint(path: Path | null | undefined): string | undefined {
  const r = iconEditPlan(path);
  return 'reason' in r ? r.reason : undefined;
}

let loading = false;

async function run(job: (m: typeof import('./paint/embeddedEdit')) => Promise<void>): Promise<void> {
  if (loading) return;
  loading = true;
  try {
    await job(await import('./paint/embeddedEdit'));
  } catch (e) {
    notify({ kind: 'error', message: t('アイコンを編集できませんでした：{message}', { message: e instanceof Error ? e.message : String(e) }) });
  } finally {
    loading = false;
  }
}

/** 要素のアイコンを描いて編集する（埋め込み画像ならその画像、組み込みアイコンなら画像として取り込んで）。 */
export function startIconEdit(path: Path | null | undefined): void {
  const r = iconEditPlan(path);
  if ('reason' in r) {
    notify({ kind: 'warning', message: r.reason });
    return;
  }
  const p = r.plan;
  void run((m) => (p.kind === 'image' ? m.editEmbeddedImage(p.id, p.target) : m.importMsoAndEdit(p.name, p.target)));
}

/** 画像の一覧（下部パネル）から。どの要素にも付けずに、その画像だけを直す（別名にしたときは、新しい画像として足す）。 */
export function editImageById(id: string, target: Path | null): void {
  void run((m) => m.editEmbeddedImage(id, target));
}
