import { describe, expect, it } from 'vitest';
import { canOverwrite, defaultSaveMode, failureKind, isUnchanged, normalizeTags, parseTags } from '../src/icon/libraryOverwrite';

// ライブラリの上書き保存の判定（SPEC §26.1）。画面とホストの呼び出しは Playwright（ui/scripts/verify-paint.mjs の 24・25 節）で確かめる。

describe('既定の保存のしかた', () => {
  it('自分のフォルダ（書き込めて、共有フォルダでない）なら上書き', () => {
    expect(defaultSaveMode({ writable: true, network: false })).toBe('overwrite');
  });
  it('共有フォルダなら別のアイコン', () => {
    expect(defaultSaveMode({ writable: true, network: true })).toBe('new');
  });
  it('書き込めない保存先は別のアイコン', () => {
    expect(defaultSaveMode({ writable: false, network: false })).toBe('new');
    expect(defaultSaveMode({ writable: false, network: true })).toBe('new');
  });
  it('保存先の状態がまだ分からないときは、何も消さない別のアイコン', () => {
    expect(defaultSaveMode(null)).toBe('new');
  });
});

describe('上書きを選べるか', () => {
  it('書き込めないとき以外は選べる（状態が分からないときも。実際に書けるかはホストが理由つきで答える）', () => {
    expect(canOverwrite(null)).toBe(true);
    expect(canOverwrite({ writable: true })).toBe(true);
    expect(canOverwrite({ writable: false })).toBe(false);
  });
});

describe('変更があったか', () => {
  const blob = new Blob(['a']);
  const base = { source: blob, options: JSON.stringify({ padding: 8, shape: 'none' }), tags: '社内,集計' };

  it('元画像・設定・タグが同じなら、変更なし', () => {
    expect(isUnchanged(base, { source: blob, options: { padding: 8, shape: 'none' }, tags: '社内, 集計' })).toBe(true);
  });
  it('設定が違えば変更あり', () => {
    expect(isUnchanged(base, { source: blob, options: { padding: 9, shape: 'none' }, tags: '社内,集計' })).toBe(false);
  });
  it('元画像が別の Blob なら変更あり（描き直した）', () => {
    expect(isUnchanged(base, { source: new Blob(['a']), options: { padding: 8, shape: 'none' }, tags: '社内,集計' })).toBe(false);
  });
  it('タグが違えば変更あり', () => {
    expect(isUnchanged(base, { source: blob, options: { padding: 8, shape: 'none' }, tags: '社内' })).toBe(false);
  });
  it('開いたときの指紋がなければ、変更ありとして書く', () => {
    expect(isUnchanged(null, { source: blob, options: {}, tags: '' })).toBe(false);
  });
});

describe('タグ欄', () => {
  it('、と , で分け、空は捨てる', () => {
    expect(parseTags(' 社内、集計 ,, a ')).toEqual(['社内', '集計', 'a']);
    expect(normalizeTags('a, b')).toBe('a,b');
    expect(parseTags('')).toEqual([]);
  });
});

describe('失敗の理由の分け方', () => {
  it('衝突・消えた／壊れた・書き込めない／つながらない に分ける', () => {
    expect(failureKind('conflict')).toBe('conflict');
    expect(failureKind('notFound')).toBe('gone');
    expect(failureKind('broken')).toBe('gone');
    expect(failureKind('denied')).toBe('blocked');
    expect(failureKind('unreachable')).toBe('blocked');
    expect(failureKind('pathTooLong')).toBe('blocked');
    expect(failureKind(undefined)).toBe('blocked');
  });
});
