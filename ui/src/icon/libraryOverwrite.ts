// ライブラリの上書き保存の判定（SPEC §26.1）。DOM とホストの呼び出しを持たない純粋な部分だけ（テストできるよう分けてある）。

import type { LibraryProbeDto } from '../bridge';

/** 保存のしかた：既存のアイコンへ上書き／別のアイコンとして保存。 */
export type SaveMode = 'overwrite' | 'new';

/**
 * 既定の保存のしかた。自分のフォルダなら上書き、共有フォルダなら別のアイコン。
 * 保存先の状態がまだ分からないとき（probe が返る前・取れなかったとき）は、何も消さない側（別のアイコン）にする。
 * 書き込めない保存先も別のアイコン（上書きはできない）。
 */
export function defaultSaveMode(probe: Pick<LibraryProbeDto, 'writable' | 'network'> | null): SaveMode {
  if (!probe || !probe.writable || probe.network) return 'new';
  return 'overwrite';
}

/** 上書きを選べるか。保存先の状態が分からないときは選べる（実際に書けるかは、ホストが理由つきで答える）。 */
export function canOverwrite(probe: Pick<LibraryProbeDto, 'writable'> | null): boolean {
  return !probe || probe.writable;
}

/** 開いたときの元画像と設定の指紋（上書きが要るかの判定に使う）。 */
export interface Baseline {
  /** 元画像の Blob（同じ object か）。 */
  source: Blob;
  /** 加工設定の JSON。 */
  options: string;
  /** タグ欄の正規化した文字列。 */
  tags: string;
}

/** タグ欄の文字列を、タグの並びにする。 */
export function parseTags(text: string): string[] {
  return text.split(/[,、]/).map((t) => t.trim()).filter(Boolean);
}

/** 元画像・設定・タグのどれも、開いたときと同じか。同じなら、何もせずに［設定する］を押しただけなので、ライブラリには書かない。 */
export function isUnchanged(base: Baseline | null, now: { source: Blob; options: unknown; tags: string }): boolean {
  if (!base) return false;
  return base.source === now.source && base.options === JSON.stringify(now.options) && base.tags === normalizeTags(now.tags);
}

export function normalizeTags(text: string): string {
  return parseTags(text).join(',');
}

/** 失敗の理由（ホストの reason）から、利用者に出す短い言葉。衝突以外。 */
export type FailureKind = 'conflict' | 'gone' | 'blocked';

/** reason を、画面の分かれ（衝突／アイコンが消えた・壊れた／書き込めない・つながらない）に分ける。 */
export function failureKind(reason: string | null | undefined): FailureKind {
  if (reason === 'conflict') return 'conflict';
  if (reason === 'notFound' || reason === 'broken') return 'gone';
  return 'blocked';
}
