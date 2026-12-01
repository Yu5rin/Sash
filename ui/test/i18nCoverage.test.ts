import { describe, expect, it } from 'vitest';
import { missingKeys } from '../src/i18n';

// 0.3.0 で足した画面の文言に、英語の訳があるか（辞書にない文言は日本語のまま出てしまう）。
// 文言は t('…') の第 1 引数の文字列そのものがキー。ここに挙げたファイルの t('…') を全部確かめる。

const FILES = [
  '../src/macroAssign.ts',
  '../src/dialogs/macroDialog.ts',
  '../src/recovery.ts',
  '../src/dialogs/recoveryDialog.ts',
  '../src/dialogs/externalChangeDialog.ts',
  '../src/shell/externalWatch.ts',
  '../src/importFlow.ts',
  '../src/dialogs/importDialog.ts',
  '../src/ribbonImport.ts',
  '../src/distributionCheck.ts',
  // 0.4.0：アイコンのペイント機能（SPEC §25）
  '../src/libraryCount.ts',
  '../src/icon/editIcon.ts',
  '../src/icon/paint/embeddedEdit.ts',
  '../src/icon/paint/paintDialog.ts',
  '../src/icon/paint/session.ts',
  '../src/icon/paint/paintPanels.ts',
  // 0.6.0：レイヤーのパネル（SPEC §31.12）
  '../src/icon/paint/layerPanel.ts',
  // 0.5.2：スタンプ・文字（SPEC §28）
  '../src/icon/paint/paintPlace.ts',
  '../src/icon/paint/stampSource.ts',
  '../src/icon/stampPick.ts',
  // 0.5.0：リボンでの見え方（動的 import の塊。訳はその塊の中で足される）
  '../src/icon/ribbonLook.ts',
  // 0.5.3：ライブラリの色の一括変更（SPEC §29。動的 import の塊。訳は選ぶモードの塊の中で足される）
  '../src/dialogs/libraryRecolor.ts',
  '../src/dialogs/recolorDialog.ts',
  // 0.6.0：レイヤーの保存形式の知らせ（SPEC §31。元画像を読み書きする塊。訳はその塊の中で足される）
  '../src/icon/paint/paintSource.ts',
];

// ペイント画面の英語の訳は、画面の塊を読み込んだときに足される（起動時の辞書に入れない）。その経路のまま確かめる
await import('../src/icon/paint/paintDialog');
await import('../src/icon/ribbonLook');
await import('../src/dialogs/libraryRecolor');
await import('../src/icon/paint/paintSource');

const sources = import.meta.glob(['../src/**/*.ts'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

/** t('…') の文字列を取り出す（エスケープした \' を含む）。変数の差し込みは {name} のまま。 */
function keysOf(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?<![\w.$])t\('((?:[^'\\\n]|\\.)*)'/g)) out.push(m[1]!.replace(/\\'/g, "'").replace(/\\\\/g, '\\'));
  return out;
}

describe('英語の辞書（0.3.0 の文言）', () => {
  it.each(FILES)('%s の t(…) の文言がすべて辞書にある', (file) => {
    const text = sources[file];
    expect(text, `${file} を読めない`).toBeTypeOf('string');
    const keys = keysOf(text!);
    expect(keys.length).toBeGreaterThan(0);
    expect(missingKeys(keys)).toEqual([]);
  });
});

// iconDialog.ts の文言は別名 tr('…') で書かれていて、上の数え方（t('…'）に入らない。ペイント機能で足した分を、ここに挙げて確かめる
describe('英語の辞書（アイコンエディタに足した、描いて編集の文言）', () => {
  it('tr(…) の文言がすべて辞書にある', () => {
    const text = sources['../src/icon/iconDialog.ts']!;
    const used = [
      '新しく描く', '描いて編集…', '描いた絵（{canvas} × {canvas}）',
      '空の絵を、鉛筆や塗りつぶしで一から描きます（16 × 16 のドット絵も描けます）',
      '今の見た目を下絵にして、鉛筆や塗りつぶしで直します',
      '描く絵の大きさを選んでください。16 × 16 はドット絵向きで、出力の大きさに合わせて拡大されます。',
      '描いた絵を捨てますか？', '描いた絵は、［設定する］を押さないと、ブックに入りません。', '捨てる', '戻る',
      '今の加工の結果を下絵にします。余白や色の設定は初期化されます（描いたあとに、もう一度かけられます）',
      'もっと新しい版の Sash で描いた絵です。見た目はそのまま使えますが、描き直しはできません',
    ];
    // 挙げた文言が、実際に iconDialog.ts にあること（書き換えて、この一覧が古くならないように）
    for (const k of used) expect(text, k).toContain(`tr('${k}'`);
    expect(missingKeys(used)).toEqual([]);
  });
});

// 0.5.0：ライブラリの上書き保存（SPEC §26.1）。iconDialog.ts・libraryDialog.ts の tr('…') は、上の t('…') の数え方に入らないので、
// ここでファイルの tr('…') を全部取り出して、英語の訳があることを確かめる（手で挙げた一覧が古くならないよう、ファイルから取る）。
describe('英語の辞書（tr(…) の文言：アイコンエディタとライブラリの画面）', () => {
  const trKeys = (text: string): string[] => {
    const out: string[] = [];
    for (const m of text.matchAll(/(?<![\w.$])tr\('((?:[^'\\\n]|\\.)*)'/g)) out.push(m[1]!.replace(/\\n/g, '\n').replace(/\\'/g, "'").replace(/\\\\/g, '\\'));
    return out;
  };
  it.each(['../src/icon/iconDialog.ts', '../src/dialogs/libraryDialog.ts'])('%s の tr(…) の文言がすべて辞書にある', (file) => {
    const keys = trKeys(sources[file]!);
    expect(keys.length).toBeGreaterThan(0);
    expect(missingKeys(keys)).toEqual([]);
  });
  it('上書き保存の文言（保存のしかた・注記・衝突と失敗の確認・通知・前の版に戻す）が、ファイルにあり、辞書にもある', () => {
    const icon = sources['../src/icon/iconDialog.ts']!;
    const lib = sources['../src/dialogs/libraryDialog.ts']!;
    const used: [string, string][] = [
      [icon, 'ライブラリへの保存のしかた'], [icon, '上書き保存「{name}」'], [icon, '別のアイコンとして保存'],
      [icon, 'この保存先には書き込めないため、上書きできません。別のアイコンとして保存します'],
      [icon, '共有フォルダのアイコンです。上書きすると、ほかの人のライブラリでも変わります（前の版を 1 つ残します）'],
      [icon, 'ほかで先に変更されています'], [icon, 'それでも上書き'], [icon, 'リボンで確かめる…'],
      [lib, '前の版に戻す'], [lib, '「{name}」を前の版に戻しました'],
    ];
    for (const [text, k] of used) expect(text, k).toContain(`tr('${k}'`);
    expect(missingKeys(used.map(([, k]) => k))).toEqual([]);
  });
});
