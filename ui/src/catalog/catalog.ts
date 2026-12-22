// idMso / imageMso のカタログ（仕様書 §9.1）。
// コマンドの一覧は Microsoft の office-fluent-ui-command-identifiers（MIT）の Excel 分から作った。
// 日本語の表示名は、Excel がある環境で GetLabelMso から取得してキャッシュする。
//
// 右クリックメニューの中身の対応表は、起動時に読み込まないよう contextMenuIndex.ts に分けてある（idMso を選ぶ画面を開くときに読む）。

import data from './excelControls.json';
import { invoke } from '../bridge';

export interface CatalogEntry {
  id: string;
  /** コントロールの種類（button、tab、group など）。 */
  type: string;
  /** 置かれているタブ（idMso）。リボンにないものは空。 */
  tab: string;
  /** 置かれているグループ（idMso）。 */
  group: string;
}

export const catalog: readonly CatalogEntry[] = (data as [string, string, string, string][]).map(([id, type, tab, group]) => ({ id, type, tab, group }));

export const knownIdMso: ReadonlySet<string> = new Set(catalog.map((c) => c.id));

/** 画像を持たない種類。タブ・タブの組・右クリックメニューそのものには imageMso がない。 */
const NO_IMAGE_TYPES: ReadonlySet<string> = new Set(['tab', 'tabSet', 'contextMenu']);

/**
 * Excel から一括で取り込む imageMso の名前（仕様書 §17.7）。imageMso の名前は idMso と同じものが多いので、
 * コマンドの一覧から画像を持ちうるものを選ぶ。グループは縮んだときにアイコンを出すので含める。
 * 一覧にない名前は、使われたときに個別に取りに行く。
 */
export function imageMsoNames(): string[] {
  return [...new Set(catalog.filter((c) => !NO_IMAGE_TYPES.has(c.type)).map((c) => c.id))];
}

const LABEL_CACHE_KEY = 'sash.catalog.labels';

/** idMso → Excel での表示名。 */
export const labels = new Map<string, string>(loadLabels());

/**
 * Excel から取れないときの代わりの日本語名。日本語版の Excel の画面での呼び名として確実なものだけ（曖昧なものは入れない）。
 * Excel から取れた名前が常に優先される。実機の GetLabelMso が同じ名前を返すかは、確認できていない。
 */
export const FALLBACK_LABELS: Readonly<Record<string, string>> = {
  Cut: '切り取り',
  Copy: 'コピー',
  Paste: '貼り付け',
  Undo: '元に戻す',
  Redo: 'やり直し',
  Bold: '太字',
  Italic: '斜体',
};

/** 表示する日本語名。Excel から取れた名前、なければ代わりの名前。 */
export function labelOf(id: string): string | undefined {
  return labels.get(id) ?? FALLBACK_LABELS[id];
}

/**
 * 右クリックメニューそのもの（ContextMenuCell など）の日本語の呼び名。キャンバスの見出し（canvas.ts の contextMenuTitle）と、
 * idMso を選ぶ画面が、この 1 つの表を使う（食い違わないように）。Excel の GetLabelMso が返す表示名ではなく、Sash が名前から付けた目印。
 * 名前から意味が明らかなものだけ。意味がはっきりしないもの（CellLayout・MacroCell・Previewer など）は入れない。
 * ContextMenuPly は、キャンバスの表にもともとあった名前（カタログにあるのは ContextMenuWorkbookPly）。
 */
export const CONTEXT_MENU_JA: Readonly<Record<string, string>> = {
  ContextMenuCell: 'セル',
  ContextMenuRow: '行',
  ContextMenuColumn: '列',
  ContextMenuWorkbookPly: 'シート見出し',
  ContextMenuPly: 'シート見出し',
  ContextMenuListRange: 'テーブル',
  ContextMenuFormulaBar: '数式バー',
  ContextMenuPivotTable: 'ピボットテーブル',
  ContextMenuPicture: '図',
  ContextMenuShape: '図形',
  ContextMenuInk: 'インク',
  ContextMenuChartArea: 'グラフ（グラフエリア）',
  ContextMenuChartAxis: 'グラフの軸',
  ContextMenuChartTitle: 'グラフのタイトル',
  ContextMenuChartLegend: 'グラフの凡例',
  ContextMenuChartPlotArea: 'グラフのプロットエリア',
  ContextMenuChartDataSeries: 'グラフのデータ系列',
  ContextMenuChartDataLabel: 'グラフのデータラベル',
  ContextMenuChartGridlines: 'グラフの目盛線',
  ContextMenuSlicer: 'スライサー',
  ContextMenuTimeSlicer: 'タイムライン',
};

export type LabelState = 'idle' | 'noExcel' | 'loading' | 'ok' | 'failed';
let labelState: LabelState = labels.size > 0 ? 'ok' : 'idle';

/** 日本語名の取得の状態（画面で、日本語が出ない理由を示すため）。 */
export function labelStatus(excelInstalled: boolean): LabelState {
  if (labelState === 'ok' || labelState === 'loading' || labelState === 'failed') return labelState;
  return excelInstalled ? labelState : 'noExcel';
}

function loadLabels(): [string, string][] {
  try {
    const raw = localStorage.getItem(LABEL_CACHE_KEY);
    return raw ? (Object.entries(JSON.parse(raw)) as [string, string][]) : [];
  } catch {
    return [];
  }
}

let labelsLoading: Promise<void> | null = null;
const labelsListeners = new Set<() => void>();

/**
 * Excel から表示名が届いたときに呼ぶ処理を登録する。キャンバスは idMso のコントロールの表示名で幅を測るので、
 * 届いたら測った幅を捨てて描き直す（測り直さないと、表示名の長さの違いが畳まれ方の見積もりに入らないため）。
 */
export function onLabelsLoaded(fn: () => void): void {
  labelsListeners.add(fn);
}

/** Excel から表示名を取得する。取得済みなら何もしない。 */
export function ensureLabels(excelInstalled: boolean): Promise<void> {
  if (!excelInstalled || labels.size > 0) return Promise.resolve();
  // 取得中ならその続きを待つ。終わっているなら（結果が空・失敗でも）取り直す
  if (labelsLoading) return labelsLoading;
  labelState = 'loading';
  const load = invoke('excel.labels', { ids: catalog.map((c) => c.id) })
    .then((res) => {
      let changed = false;
      for (const [k, v] of Object.entries(res)) {
        if (v && labels.get(k) !== v) {
          labels.set(k, v);
          changed = true;
        }
      }
      // 1 件も取れなかったときは、取得できなかったものとして扱う（「取得しています」のまま止まらない。次に開いたときに取り直す）
      labelState = labels.size > 0 ? 'ok' : 'failed';
      if (changed) for (const fn of labelsListeners) fn();
      try {
        localStorage.setItem(LABEL_CACHE_KEY, JSON.stringify(Object.fromEntries(labels)));
      } catch {
        // 保存できなくても次回また取得するだけ
      }
    })
    .catch(() => {
      labelState = 'failed';
    })
    .finally(() => {
      labelsLoading = null;
    });
  labelsLoading = load;
  return load;
}

/**
 * あいまい検索。部分一致を最優先し、次に文字が順番どおり含まれるもの（例：asum → AutoSum）を拾う。
 * 表示名（日本語）も検索対象にする。
 */
export function fuzzyScore(query: string, target: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const t = target.toLowerCase();
  const idx = t.indexOf(q);
  if (idx === 0) return 1000 - t.length;
  if (idx > 0) return 800 - idx - t.length / 10;
  let ti = 0;
  let score = 0;
  let streak = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return 0;
    streak = found === ti ? streak + 1 : 0;
    score += 10 + streak * 5 - Math.min(found - ti, 10);
    // 単語の先頭（大文字）に当たると加点
    if (/[A-Z]/.test(target[found] ?? '')) score += 8;
    ti = found + 1;
  }
  return Math.max(1, score - t.length / 5);
}

/** 検索語がないときに先頭へ出す、よく使うコントロール（この順）。 */
export const COMMON_IDS: readonly string[] = [
  'Copy', 'Cut', 'Paste', 'PasteValues', 'FileSave', 'FileSaveAs', 'FileOpen', 'FileNew', 'FilePrint', 'FilePrintPreview',
  'Undo', 'Redo', 'Bold', 'SortDialog', 'Filter', 'AutoSum', 'ReplaceDialog', 'Refresh', 'RefreshAll',
  'PivotTableInsert', 'ChartInsert', 'MacroPlay', 'ControlProperties', 'ZoomDialog',
];

export function search(query: string, filter: (c: CatalogEntry) => boolean, limit = 300): CatalogEntry[] {
  const q = query.trim();
  const scored: { c: CatalogEntry; s: number }[] = [];
  for (const c of catalog) {
    if (!filter(c)) continue;
    const s = Math.max(fuzzyScore(q, c.id), fuzzyScore(q, labelOf(c.id) ?? '') * 0.95, fuzzyScore(q, CONTEXT_MENU_JA[c.id] ?? '') * 0.9);
    if (s > 0) scored.push({ c, s });
  }
  // _ で始まる内部向けの項目は末尾に。検索語がなければ、よく使うものを先頭にする
  const rank = (id: string): number => {
    if (id.startsWith('_')) return COMMON_IDS.length + 1;
    const i = q ? -1 : COMMON_IDS.indexOf(id);
    return i < 0 ? COMMON_IDS.length : i;
  };
  scored.sort((a, b) => b.s - a.s || rank(a.c.id) - rank(b.c.id) || a.c.id.localeCompare(b.c.id));
  return scored.slice(0, limit).map((x) => x.c);
}

// ---- 最近使ったもの・お気に入り ----

const RECENT_KEY = 'sash.catalog.recent';
const FAV_KEY = 'sash.catalog.favorites';

function readList(key: string): string[] {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '[]') as string[];
  } catch {
    return [];
  }
}

function writeList(key: string, list: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // 保存できない環境では記録しない
  }
}

export const recent = {
  list: () => readList(RECENT_KEY),
  add(id: string) {
    writeList(RECENT_KEY, [id, ...readList(RECENT_KEY).filter((x) => x !== id)].slice(0, 30));
  },
};

export const favorites = {
  list: () => readList(FAV_KEY),
  has: (id: string) => readList(FAV_KEY).includes(id),
  toggle(id: string) {
    const list = readList(FAV_KEY);
    writeList(FAV_KEY, list.includes(id) ? list.filter((x) => x !== id) : [id, ...list]);
  },
};
