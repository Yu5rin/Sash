import { describe, expect, it } from 'vitest';
import { COMMON_IDS, search } from '../src/catalog/catalog';
import { breakdownText, type CheckSection } from '../src/distributionCheck';
import { toast } from '../src/shell/toast';

describe('画面の批評の 4 本目', () => {
  it('よく使う id はすべて一覧にあり、検索語がなければその順で先頭に出る', () => {
    const all = search('', () => true, 100000).map((c) => c.id);
    for (const id of COMMON_IDS) expect(all, id).toContain(id);
    expect(all.slice(0, COMMON_IDS.length)).toEqual(COMMON_IDS);
    expect(all.at(-1)!.startsWith('_')).toBe(true);
    expect(all[COMMON_IDS.length]!.startsWith('_')).toBe(false);
  });

  it('内訳は、エラー以外の確認・見直し・参考の件数を出す', () => {
    const item = (level: 'must' | 'should' | 'info', severity?: 'error') => ({ level, severity, text: '', target: 'none' as const });
    const s = [{ id: 'x', title: '', items: [item('must', 'error'), item('must'), item('should'), item('info')] }] as unknown as CheckSection[];
    expect(breakdownText(s)).toBe('ほかに確認が必要なもの 1 件 ・ 見直すとよいもの 1 件 ・ 参考 1 件');
  });

  it('出ている通知と同じ内容は重ねない', () => {
    document.body.replaceChildren();
    const a = toast({ kind: 'info', message: 'あ' });
    const b = toast({ kind: 'info', message: 'い' });
    const c = toast({ kind: 'info', message: 'あ' });
    expect(document.querySelectorAll('.toast')).toHaveLength(2);
    [a, b, c].forEach((x) => x.close());
  });
});
