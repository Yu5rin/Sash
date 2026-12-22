import { describe, expect, it } from 'vitest';
import { findUnclosedTag, parseXml } from '../src/model';

describe('閉じ忘れたタグの特定', () => {
  it('外側の閉じタグに対応したとき、内側に残ったタグの行を示す', () => {
    expect(findUnclosedTag('<a>\n<oops>\n<b></b>\n</a>')).toEqual({ tag: 'oops', line: 2 });
  });

  it('末尾まで閉じなければ、いちばん内側を示す', () => {
    expect(findUnclosedTag('<a>\n  <b>\n')).toEqual({ tag: 'b', line: 2 });
  });

  it('コメント・CDATA・引用符の中の「<」「>」と、空要素は数えない', () => {
    expect(findUnclosedTag('<a x="1>0" y=\'</a>\'>\n<!-- <c> -->\n<![CDATA[<d>]]>\n<e/>\n</a>')).toBeNull();
  });

  it('原因が一つに決まらないとき（余分な閉じタグ・綴り違い）は null', () => {
    expect(findUnclosedTag('<a></b></a>')).toBeNull();
    expect(findUnclosedTag('<a></a></a>')).toBeNull();
  });

  it('parseXml は、閉じ忘れを開いた行で知らせる', () => {
    const r = parseXml('<a>\n<oops>\n<b/>\n</a>');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.line).toBe(2);
      expect(r.message).toContain('<oops>');
    }
  });
});
