// 右クリックメニューの中のコントロールの対応表。起動時の読み込みを増やさないよう catalog.ts から分け、idMso を選ぶ画面を開くときに import() で読む。
//
// 右クリックメニューの中身（contextMenuControls.json）は、同じ Microsoft の一覧（Office 2019 の excelcontrols.xlsx。MIT）のうち、
// 「Tab Set」が "None (Context Menu)" の行を「右クリックメニュー名 → コントロールの idMso」にまとめたもの（51 のメニュー・877 組）。
// 推測では足していない。この一覧には、セル（ContextMenuCell）・行・列・数式バー・ピボットテーブルなど 38 個（89 のうち。シート見出し ContextMenuWorkbookPly は載っている）の
// 中身が載っていない。そのため、それらの中に何があるかはここでは分からない（Cut などは別のメニュー（図形・グラフなど）の中身として載っている）。
// 一覧は Office 2019 の版で、Microsoft 365 の最新版とは差がありうる（実機の Excel では確かめていない）。

import { catalog } from './catalog';
import membersData from './contextMenuControls.json';

/** 右クリックメニューの名前（idMso）→ その中にある組み込みコントロールの idMso。Microsoft の一覧にあるものだけ。 */
const contextMembers = membersData as Record<string, string[]>;

/** コントロールが入っている右クリックメニュー（Microsoft の一覧にあるものだけ）。 */
const menusByControl: ReadonlyMap<string, string[]> = (() => {
  const map = new Map<string, string[]>();
  for (const [menu, ids] of Object.entries(contextMembers)) for (const id of ids) map.set(id, [...(map.get(id) ?? []), menu]);
  return map;
})();

/** Microsoft の一覧で、いずれかの右クリックメニューの中に置かれているコントロールか。 */
export function inContextMenu(id: string): boolean {
  return menusByControl.has(id);
}

/** コントロールが入っている右クリックメニューの idMso（一覧にあるもの）。 */
export function contextMenusOf(id: string): readonly string[] {
  return menusByControl.get(id) ?? [];
}

/** 中身が一覧にある右クリックメニューの数と、ない数（画面の説明に使う）。 */
export function contextMenuCoverage(): { listed: number; total: number } {
  const total = catalog.filter((c) => c.type === 'contextMenu').length;
  return { listed: Object.keys(contextMembers).length, total };
}

