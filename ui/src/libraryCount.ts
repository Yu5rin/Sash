// アイコンライブラリの登録件数。「ライブラリから選ぶ」入口を、0 件のときだけ押せなくするために使う（SPEC §25.17）。
// 件数は、PNG を読まない軽いホストの呼び出し（library.count）で取り、結果を短時間覚える（毎回の描画で問い合わせて重くならないように）。
// 件数を取り直すのは「ボタンを作るとき」と、保存・削除・保存先の変更のあとだけで、タイマーでは取り直さない。
// 保存・削除・保存先の変更のあとは invalidateLibraryCount() で捨てて取り直す。
// 取れなかったとき（ホストなし・共有フォルダにつながらない）は「分からない」とし、入口は無効にしない（0 件と確定したときだけ無効）。

import { app } from './app';
import { invoke } from './bridge';
import { notify } from './clipboard';
import { t } from './i18n';

/** 結果を使い回す時間（ミリ秒）。ほかの PC が共有フォルダに足した分は、これだけ遅れて反映される。 */
export const LIBRARY_COUNT_TTL_MS = 30_000;

/** 件数。null は「分からない」（まだ取っていない・取れなかった）。 */
let count: number | null = null;
let fetchedAt = 0;
let inflight: Promise<number | null> | null = null;
/** 取り直しの世代。取っている最中に捨てられたら、その結果は使わない。 */
let generation = 0;
const listeners = new Set<() => void>();

/** いま分かっている件数（同期）。 */
export function libraryCount(): number | null {
  return count;
}

/** 0 件と確定しているか。 */
export function libraryKnownEmpty(): boolean {
  return count === 0;
}

/** 0 件のときの、押せない理由。 */
export function libraryEmptyReason(): string {
  return t('ライブラリにアイコンがまだありません。アイコンエディタの［ライブラリに保存］で登録すると使えます');
}

/** 登録されている通知先の数（テスト用）。ボタンが消えたあとも溜まり続けないことの確認に使う。 */
export function libraryListenerCount(): number {
  return listeners.size;
}

/** 件数が変わったときに呼ばれる。戻り値で解除する。 */
export function onLibraryCount(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function set(next: number | null): void {
  const changed = next !== count;
  count = next;
  fetchedAt = Date.now();
  if (changed) for (const cb of [...listeners]) cb();
}

/** 件数を取る。force でなければ、新しい結果があればそれを返す。失敗は null（入口は無効にしない）。 */
export function refreshLibraryCount(force = false): Promise<number | null> {
  if (!force && count !== null && Date.now() - fetchedAt < LIBRARY_COUNT_TTL_MS) return Promise.resolve(count);
  if (inflight && !force) return inflight;
  const mine = ++generation;
  const p = invoke('library.count')
    .then((r) => r.count as number | null)
    .catch(() => null)
    .then((n) => {
      if (mine === generation) set(n);
      return n;
    })
    .finally(() => {
      if (inflight === p) inflight = null;
    });
  inflight = p;
  return p;
}

/** 保存・削除・保存先の変更のあと：覚えた件数を捨てて取り直す。 */
export function invalidateLibraryCount(): void {
  fetchedAt = 0;
  void refreshLibraryCount(true);
}

/** 保存・削除の結果が分かっているとき、問い合わせを待たずに件数を合わせる（画面をすぐ変えるため。あとで取り直して確かめる）。 */
export function adjustLibraryCount(delta: number): void {
  if (count !== null) set(Math.max(0, count + delta));
  invalidateLibraryCount();
}

/** テスト用：覚えた件数を忘れる。 */
export function resetLibraryCount(): void {
  count = null;
  fetchedAt = 0;
  inflight = null;
  generation++;
}

/**
 * 「ライブラリから選ぶ」ボタンの状態を、件数に合わせ続ける。0 件と確定したときだけ、見た目を無効にして理由を出す。
 * ネイティブの disabled にはしない：disabled はタブ移動で届かず、キーボードの利用者には理由が読まれないため。
 * aria-disabled="true" のままフォーカスでき（理由は title と aria-description）、押すと理由を通知して、choose は呼ばない
 * （コマンドパレットの「薄く表示＋理由」と同じ考え方）。
 * ボタンが画面から消えたら、次の通知で登録を外す（インスペクタを描き直すたびに溜まらないように）。
 */
export function bindLibraryChoice(btn: HTMLButtonElement, enabledTitle: string, choose: () => void): void {
  // 押したときの動作は、ここで受ける（0 件のときに、元の動作が一緒に走らないように）
  btn.onclick = (e) => {
    if (libraryKnownEmpty()) {
      e.preventDefault();
      notify({ kind: 'warning', message: libraryEmptyReason() });
      return;
    }
    choose();
  };
  const apply = () => {
    const empty = libraryKnownEmpty();
    if (empty) btn.setAttribute('aria-disabled', 'true');
    else btn.removeAttribute('aria-disabled');
    btn.classList.toggle('looks-disabled', empty);
    btn.title = empty ? libraryEmptyReason() : enabledTitle;
    if (empty) btn.setAttribute('aria-description', libraryEmptyReason());
    else btn.removeAttribute('aria-description');
  };
  apply();
  const off = onLibraryCount(() => {
    if (!btn.isConnected) off();
    else apply();
  });
  // 作った直後は、まだ画面に付いていない（呼び出し側が組み立てて付ける）。付け終わった後でも付いていなければ、使われなかったボタンなので外す
  queueMicrotask(() => {
    if (!btn.isConnected) off();
  });
  void refreshLibraryCount();
}

/** 保存先を選び直す（設定画面と、一覧を開けなかったときの画面で使う）。選ばなければ false。 */
export async function chooseLibraryFolder(): Promise<boolean> {
  if (!(await invoke('library.chooseFolder'))) return false;
  invalidateLibraryCount();
  app.settings = await invoke('settings.get');
  return true;
}
