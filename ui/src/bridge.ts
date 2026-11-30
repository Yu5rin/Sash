// ホスト（C#）とのメッセージ交換。src/Sash.App/MessageRouter.cs と対応させる。

import { lang, t } from './i18n';

export type CustomUIVersion = 'office2007' | 'office2010';

export interface AppInfo {
  version: string;
  excelInstalled: boolean;
  /** WebView2 ランタイム（Chromium）の版。ブラウザで動かしているとき（ホストなし）は無い */
  webView2Version?: string | null;
}

export interface ImageDto {
  id: string;
  contentType: string;
  base64: string;
}

export interface CustomUIPartDto {
  version: CustomUIVersion;
  xml: string;
  images: ImageDto[];
}

/** ブックのリボンの内容の照合値（パーツごと。キーは office2010 / office2007）。ホストが XML を正規化して求める（§23.4）。 */
export type Fingerprint = Record<string, string>;

export interface OpenedDocument {
  path: string;
  parts: CustomUIPartDto[];
  /** 開いた時点のリボンの内容の照合値。 */
  fingerprint?: Fingerprint | null;
  /** インターネットから取得した印（Zone.Identifier）が付いている（§23.5）。 */
  webMark?: boolean;
}

/** file.read の応答（開かずにリボンの中身だけを読む。§23.3）。 */
export interface ReadDocument {
  path: string;
  kind: 'workbook' | 'xml' | 'sashJson';
  parts: CustomUIPartDto[];
  /** kind が sashJson のときの、ファイルの中身。 */
  json?: string | null;
}

export interface PartToSave {
  version: CustomUIVersion;
  xml: string;
  addImages: { id: string; base64: string }[];
  removeImages: string[];
}

export interface RecentFile {
  path: string;
  exists: boolean;
}

export interface OpenWorkbook {
  fullPath: string;
  isAddIn: boolean;
  isDirty: boolean;
}

export type ApplyStatus =
  /** Excel で開いていたブックに反映し、開き直した。 */
  | 'applied'
  /** Excel で開いていなかったので、ファイルに書き込んだだけ。 */
  | 'written'
  /** 未保存の変更がある。保存してよいか利用者に確認が必要。 */
  | 'needsSave'
  /** 開き直したが、保護ビューかマクロの無効化で止まっている。 */
  | 'blocked';

export interface ApplyResult {
  status: ApplyStatus;
  message: string;
  backup?: string;
}

export interface Settings {
  theme: 'system' | 'light' | 'dark';
  xmlOnTop: boolean;
  iconSize: 32 | 64;
  ribbonErrorsHintShown: boolean;
  callbackPattern: string;
  callbackShared: boolean;
  callbackSharedPattern: string;
  callbackModule: string;
  language: 'ja' | 'en';
  /** アイコンライブラリの場所（表示用。変更は library.chooseFolder で行う）。 */
  iconLibraryPath: string;
  updateCheckOnStartup: boolean;
  /** 更新の確認先。空なら GitHub のリリース。 */
  updateSource: string;
  /** 未保存の編集を自動で退避する（§23.2）。 */
  autoRecovery: boolean;
  /** 開いたあとにほかでリボンが書き換えられたかを調べる（§23.4）。 */
  detectExternalChanges: boolean;
}

export interface UpdateCheckResult {
  status: 'upToDate' | 'available' | 'error' | 'disabled';
  current: string;
  latest: string | null;
  notes: string | null;
  canInstall: boolean;
  reason: string | null;
  pageUrl: string | null;
  source: string;
  managedByAdmin: boolean;
}

export interface UpdateStatus {
  current: string;
  checkOnStartup: boolean;
  source: string;
  managedByAdmin: boolean;
  logPath: string;
}

export interface LibraryIconDto {
  id: string;
  name: string;
  tags: string[];
  createdAt: string;
  hasSource: boolean;
  favorite: boolean;
  /** 前に止まった保存の回復が済んでいない（前の版を準備中。［前の版に戻す］は押せない）。 */
  previousPreparing?: boolean;
  /** PNG の base64。 */
  png: string;
  /** 上書き前の版が残っているか（［前の版に戻す］を出すか）。 */
  hasPrevious?: boolean;
}

/** 上書き・前の版への復元の結果。ok でなければ何も書き換えていない。reason は conflict / notFound / broken / denied / unreachable / pathTooLong。 */
export interface LibraryReplaceResult {
  ok: boolean;
  revision?: string | null;
  reason?: string | null;
  /** 前回の保存が途中で止まっていて、まだ回復できない（次に開くとき・次の操作で、自動で回復を試みる）。 */
  pending?: boolean;
}

/** 保存先の状態（上書きの既定を決めるのに使う）。 */
export interface LibraryProbeDto {
  root: string;
  exists: boolean;
  writable: boolean;
  /** 共有フォルダ（UNC・ネットワークドライブ）か。 */
  network: boolean;
}

export interface LibraryIconDetail {
  id: string;
  name: string;
  tags: string[];
  png: string;
  source: string | null;
  sourceName: string | null;
  sourceContentType: string | null;
  options: Record<string, unknown> | null;
  /** json・png・source の中身の指紋。上書きのとき、開いたあとに変えられていないかを見るために送り返す（中身は意味を持たない文字列として扱う）。 */
  revision: string;
  hasPrevious: boolean;
  /** 前回の保存が途中で止まっていて、回復できていない。 */
  pending?: boolean;
  /** ほかで保存中（待てば済む。回復できないのではない）。 */
  busy?: boolean;
  /** 回復待ちのとき、「保存前の版に戻す」を選べるか（有効な退避があり、journal が読めるか）。選べなければ、フォルダを手で確かめてもらう。 */
  canRestoreSaved?: boolean;
  /** アイコンのフォルダ（手で確かめてもらうときに案内する）。 */
  folder?: string;
}

/** バックアップ 1 つ分（backup.list）。 */
export interface BackupEntry {
  /** バックアップのファイルのフルパス。 */
  path: string;
  /** 作った日時（ISO 8601）。 */
  createdAt: string;
  /** バイト数。 */
  size: number;
}

export type VbaReadStatus = 'ok' | 'notOpen' | 'trustDenied' | 'locked' | 'noExcel';

export interface VbaModuleDto {
  name: string;
  type: number;
  code: string;
}

/** imageMso の取り込みの状態（仕様書 §17.7）。 */
export type IconPrefetchState =
  /** まだ取り込んでいない（中止した・一部だけ取り込んだも含む）。 */
  | 'none'
  | 'running'
  | 'done'
  | 'failed'
  /** Excel がなく、キャッシュもない。 */
  | 'unavailable';

/** icons.prefetchStatus の応答。src/Sash.App/MessageRouter.cs の PrefetchStatusDto と対応させる。 */
export interface IconPrefetchStatus {
  state: IconPrefetchState;
  /** 今回の取り込みで処理した数（名前 × 大きさ）。 */
  done: number;
  /** 今回の取り込みで処理する数。 */
  total: number;
  /** 処理中の大きさ（px）。 */
  size: number;
  /** 画像にできなかった数。 */
  failed?: number;
  /** キャッシュにある画像の数（32px）。 */
  cached: number;
  /** 取り込み済みのキャッシュを作った Excel の版。 */
  excelVersion?: string | null;
  /** 取り込みを終えた日時（ISO 8601）。 */
  cachedAt?: string | null;
  /** 失敗の理由・中止したことなど。 */
  message?: string | null;
  excelInstalled?: boolean;
  /** いま入っている Excel の版。 */
  currentExcelVersion?: string | null;
  /** キャッシュを作った Excel と、いまの Excel の版が違う（取り込み直しを勧める）。 */
  outdated?: boolean;
  /**
   * 直前の取り込みが中止で終わった。取り込み直しを中止すると前の記録が残っていて state は done になるので、
   * 「取り込みました」と出さないために別に知らせる。
   */
  cancelled?: boolean;
}

/** 退避したパーツ 1 つ分（未保存の編集。§23.2）。画像は保存済みからの差分。 */
export interface RecoveryPartDto {
  version: CustomUIVersion;
  xml: string;
  addImages: { id: string; dataUrl: string }[];
  removeImages: string[];
}

export interface RecoveryEntryDto {
  path: string;
  savedAt: string;
  editCount: number;
  parts: RecoveryPartDto[];
  /** 元のファイルが、退避のあとで変わっている（recovery.read だけが付ける）。 */
  fileNewer?: boolean;
}

export interface RecoverySummaryDto {
  path: string;
  savedAt: string;
  editCount: number;
  fileExists: boolean;
  fileModifiedAt: string | null;
  /** 元のファイルが、退避のあとで変わっている。 */
  fileNewer: boolean;
}

/** 要求の種類ごとの payload と応答の型。 */
export interface HostApi {
  'app.ready': { req: undefined; res: { initialFile: string | null; updatedFrom?: string | null; version?: string } };
  'app.info': { req: undefined; res: AppInfo };
  'app.close': { req: undefined; res: null };
  'app.titleBarTheme': { req: { dark: boolean }; res: null };
  /** ウィンドウの × で頼まれた終了を、利用者が取りやめた（未保存の確認でキャンセルなど）。ホストは次の × を受け付け直す。 */
  'app.closeCancelled': { req: undefined; res: null };
  /** 想定外の例外をホストのログ（app.log）に残す。製品版は開発者ツールが使えないため。 */
  'app.log': { req: { level: 'error' | 'warning' | 'info'; message: string; stack?: string }; res: null };
  'file.open': { req: { path?: string } | undefined; res: OpenedDocument | null };
  'file.save': { req: { path: string; parts: PartToSave[] }; res: { backup: string; fingerprint?: Fingerprint | null } };
  /** ファイルの今のリボンの照合値（ほかで書き換えられたかを調べる。読めなければ null。§23.4）。 */
  'file.fingerprint': { req: { path: string }; res: { fingerprint: Fingerprint | null } };
  /** 開かずにリボンの中身だけを読む。path がなければファイルダイアログを出す（キャンセルなら null）。最近使ったファイルには載せない（§23.3）。 */
  'file.read': { req: { path?: string } | undefined; res: ReadDocument | null };
  'file.exportText': { req: { defaultName: string; filter: string; content: string }; res: string | null };
  'file.recent': { req: undefined; res: RecentFile[] };
  'file.removeRecent': { req: { path: string }; res: null };
  'settings.get': { req: undefined; res: Settings };
  'settings.set': { req: Partial<Settings>; res: Settings };
  'excel.openWorkbooks': { req: undefined; res: OpenWorkbook[] };
  'excel.apply': { req: { path: string; parts: PartToSave[]; saveIfDirty: boolean; activateTab?: string }; res: ApplyResult };
  'excel.imageMso': { req: { names: string[]; size: number }; res: Record<string, string | null> };
  'excel.labels': { req: { ids: string[] }; res: Record<string, string> };
  'update.check': { req: undefined; res: UpdateCheckResult };
  'update.install': { req: undefined; res: null };
  'update.status': { req: undefined; res: UpdateStatus };
  'update.openPage': { req: { url: string }; res: null };
  'library.list': { req: undefined; res: { root: string; icons: LibraryIconDto[] } };
  /** 登録件数だけ（PNG を読まない）。「ライブラリが空か」を知るのに使う。 */
  'library.count': { req: undefined; res: { count: number } };
  'library.get': { req: { id: string }; res: LibraryIconDetail | null };
  'library.save': { req: { name: string; tags: string[]; png: string; source?: string; sourceName?: string; sourceContentType?: string; options?: unknown }; res: { id: string; revision: string } };
  /** 上書き保存（SPEC §26.1）。name・tags は変えるときだけ渡す。revision は開いたときのもの。 */
  'library.replace': { req: { id: string; revision: string; png: string; source?: string; sourceName?: string; sourceContentType?: string; options?: unknown; name?: string; tags?: string[] }; res: LibraryReplaceResult };
  /** 上書きする前の版に戻す（今の版と入れ替える）。 */
  'library.restorePrevious': { req: { id: string; revision: string }; res: LibraryReplaceResult };
  'library.probe': { req: undefined; res: LibraryProbeDto };
  /** 回復待ちのアイコンの出口：再試行・現在の本体を採用・退避の版に戻す。 */
  'library.resolve': { req: { id: string; choice: 'retry' | 'restoreSaved' }; res: LibraryReplaceResult };
  'library.update': { req: { id: string; name?: string; tags?: string[] }; res: unknown };
  'library.delete': { req: { id: string }; res: null };
  'library.chooseFolder': { req: undefined; res: string | null };
  'library.toggleFavorite': { req: { id: string }; res: boolean };
  'icons.fromExecutable': { req: undefined; res: { fileName: string; icons: { name: string; base64: string }[] } | null };
  'icons.prefetchStatus': { req: undefined; res: IconPrefetchStatus };
  /** 取り込みを始める（実行中ならそのまま）。force なら取り込み済みの名前も Excel から取り直す。 */
  'icons.prefetchStart': { req: { names: string[]; sizes?: number[]; force?: boolean }; res: IconPrefetchStatus };
  'icons.prefetchCancel': { req: undefined; res: IconPrefetchStatus };
  'recipes.list': { req: undefined; res: unknown[] };
  'recipes.save': { req: Record<string, unknown>; res: null };
  'recipes.delete': { req: { id: string }; res: null };
  /** 未保存の編集を退避する（§23.2）。退避は保険なので、失敗しても UI は編集を止めない。 */
  'recovery.write': { req: { path: string; editCount: number; parts: RecoveryPartDto[] }; res: null };
  'recovery.read': { req: { path: string }; res: RecoveryEntryDto | null };
  'recovery.delete': { req: { path: string }; res: null };
  /** 退避の一覧（新しい順）。古いものと壊れたものは、ホストがここで掃除する。 */
  'recovery.list': { req: undefined; res: RecoverySummaryDto[] };
  'backup.list': { req: { path: string }; res: BackupEntry[] };
  /** バックアップの中身でファイルを置き換える。backup は戻す直前の今のファイルのバックアップ。終わったら UI は開き直す。 */
  'backup.restore': { req: { path: string; backupPath: string }; res: { backup: string | null } };
  'vba.read': { req: { path: string }; res: { status: VbaReadStatus; modules: VbaModuleDto[] } };
  'vba.insert': { req: { path: string; module: string; code: string; documentModule: boolean }; res: boolean };
  'vba.replaceLine': { req: { path: string; module: string; line: number; expected: string; replacement: string }; res: boolean };
  /** VBE を表示し、module の procedure の宣言行を選ぶ（仕様書 §18.5）。 */
  'vba.reveal': { req: { path: string; module: string; procedure: string }; res: boolean };
  /**
   * Excel のウィンドウの幅を合わせる（仕様書 §18.1）。width は拡大率をかける前の画面の幅（物理 px。例：1920）、
   * scale は Windows の拡大率（1.5 = 150%。10 以上なら % とみなすので 150 でもよい）。Application.Width には width / scale × 0.75（ポイント）を入れる。
   * path を付けると、そのブックを開いている Excel を対象にする（省略時は UI が開いているファイル）。
   * モニターの作業領域より広いときは、理由を添えて失敗する。
   */
  'excel.setWindowWidth': { req: { width: number; scale: number; path?: string }; res: WindowWidthResult };
  /**
   * 開いているブックのマクロを Application.Run で実行する（試しに押す。仕様書 §18.4）。引数のない Sub はそのまま、
   * IRibbonControl を 1 つ受け取る Sub は control に Nothing を渡して実行し、ほかの形は理由を添えて失敗する。
   * argument は VBA を読めないときの呼び方（XML のコールバックの形から UI が決める）。ブックは書き換えない。
   * 実行中（MsgBox などで止まっている間も）は、Excel を使うほかの要求（反映・VBA・幅・imageMso の取得）をホストがすぐに断る。
   */
  'excel.runMacro': { req: { path: string; macro: string; controlId?: string; argument?: 'none' | 'control' }; res: boolean };
}

/** excel.setWindowWidth の応答。幅は論理 px。 */
export interface WindowWidthResult {
  /** Application.Width に入れた値（ポイント）。 */
  points: number;
  /** 合わせた幅（width / scale）。 */
  logicalWidth: number;
  /** Excel のある画面の作業領域の幅。 */
  workAreaWidth: number;
  /** 前に出したブックの名前（アドインのときは null）。 */
  workbook: string | null;
  /** 合わせた後に GetWindowRect で測ったウィンドウの幅（物理 px）。測れなかったときはない。 */
  actualWidth?: number;
  /** 狙った幅（物理 px。論理 px × モニターの dpi / 96）。 */
  expectedWidth?: number;
}

/** ホストから届く通知。 */
export type HostEvent =
  | { event: 'closeRequested' }
  | { event: 'fileDropped'; path: string }
  /** imageMso の取り込みの進み具合。まとまり（50 件）ごとと、状態が変わったときに届く。 */
  | { event: 'iconPrefetch'; state: IconPrefetchState; done: number; total: number; size?: number; failed?: number; cached?: number; message?: string | null; cancelled?: boolean };

interface HostResponse {
  id: number;
  ok: boolean;
  payload: unknown;
  error: string | null;
}

interface WebView {
  postMessage(message: unknown): void;
  postMessageWithAdditionalObjects?(message: unknown, objects: ArrayLike<File>): void;
  addEventListener(type: 'message', listener: (e: MessageEvent<HostResponse | HostEvent>) => void): void;
}

declare global {
  interface Window {
    chrome?: { webview?: WebView };
  }
}

const webview = window.chrome?.webview;

/** WebView2 の中で動いているか。ブラウザで npm run dev したときは false。 */
export const isHosted = webview !== undefined;

let nextId = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const eventListeners = new Set<(e: HostEvent) => void>();

webview?.addEventListener('message', (e) => {
  const data = e.data;
  if ('event' in data) {
    for (const l of eventListeners) l(data);
    return;
  }
  const p = pending.get(data.id);
  if (!p) return;
  pending.delete(data.id);
  if (data.ok) p.resolve(data.payload);
  else p.reject(new Error(data.error ?? t('不明なエラー')));
});

export function onHostEvent(listener: (e: HostEvent) => void): void {
  eventListeners.add(listener);
}

export function invoke<K extends keyof HostApi>(type: K, payload?: HostApi[K]['req']): Promise<HostApi[K]['res']> {
  if (!webview) return mock.invoke(type, payload);
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    webview.postMessage({ id, type, payload: payload ?? null });
  });
}

/** ドロップされたファイルのフルパスをホストに知らせる（ブラウザの File からはパスが取れないため）。 */
export function sendDroppedFiles(files: FileList): void {
  webview?.postMessageWithAdditionalObjects?.({ id: 0, type: 'file.drop', payload: null }, files);
}

// ---- ブラウザ単体で UI を確認するためのダミー ----

const sampleXml = `<customUI xmlns="http://schemas.microsoft.com/office/2009/07/customui" onLoad="Ribbon_onLoad">
  <ribbon>
    <tabs>
      <tab idMso="TabHome">
        <group id="grpQuick" label="よく使う" insertAfterMso="GroupClipboard">
          <button id="btnQuick" label="貼り付け（値）" imageMso="PasteValues" onAction="Ribbon_btnQuick_onAction" />
        </group>
      </tab>
      <tab id="tabTools" label="集計ツール" keytip="Y">
        <group id="grpSum" label="集計">
          <button id="btnSummary" label="集計する" size="large" imageMso="AutoSum" onAction="Ribbon_btnSummary_onAction" />
          <button id="btnCsv" label="CSV出力" imageMso="ExportTextFile" onAction="Ribbon_btnCsv_onAction" />
          <button id="btnClear" label="クリア" imageMso="Clear" onAction="Ribbon_btnClear_onAction" />
          <button id="btnSetting" label="設定" imageMso="ControlProperties" onAction="Ribbon_btnSetting_onAction" />
        </group>
        <group id="grpMode" label="モード">
          <toggleButton id="tglAuto" label="自動" size="large" imageMso="AutoFilter" getPressed="Ribbon_tglAuto_getPressed" onAction="Ribbon_tglAuto_onAction" />
          <!-- 出力先の選択 -->
          <dropDown id="ddnTarget" label="出力先" onAction="Ribbon_ddnTarget_onAction">
            <item id="itmSheet" label="シート" />
            <item id="itmFile" label="ファイル" />
          </dropDown>
          <checkBox id="chkHeader" label="見出しを含める" onAction="Ribbon_chkHeader_onAction" />
        </group>
      </tab>
    </tabs>
  </ribbon>
</customUI>
`;

// ?excel を付けると Excel があるものとして、?slow を付けると保存・反映を遅くして動きを確かめられる
const mockParams = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
const mockExcel = mockParams.has('excel');
const mockDelay = (ms: number) => new Promise((done) => setTimeout(done, mockParams.has('slow') ? ms : 0));

// ---- imageMso の取り込みのダミー（?excel で Excel あり、?icons で取り込み済みとして始める） ----

const mockPrefetch: IconPrefetchStatus & { timer?: number } = {
  state: mockParams.has('icons') ? 'done' : mockExcel ? 'none' : 'unavailable',
  done: 0,
  total: 0,
  size: 32,
  failed: 0,
  cached: mockParams.has('icons') ? 2081 : 0,
  excelVersion: mockParams.has('icons') ? '16.0.19029' : null,
  cachedAt: mockParams.has('icons') ? new Date().toISOString() : null,
  message: null,
  excelInstalled: mockExcel,
  currentExcelVersion: mockExcel ? '16.0.19029' : null,
  outdated: false,
};

function mockPrefetchSnapshot(): IconPrefetchStatus {
  const { timer: _timer, ...rest } = mockPrefetch;
  return { ...rest };
}

function emitMockPrefetch(): void {
  const s = mockPrefetch;
  const e: HostEvent = { event: 'iconPrefetch', state: s.state, done: s.done, total: s.total, size: s.size, failed: s.failed, cached: s.cached, message: s.message, cancelled: s.cancelled ?? false };
  for (const l of eventListeners) l(e);
}

function startMockPrefetch(names: string[], sizes: number[]): void {
  if (mockPrefetch.state === 'running') return;
  // 取り込み直しの中止を確かめられるよう、前の記録（excelVersion など）は残したまま始める
  Object.assign(mockPrefetch, { state: 'running', done: 0, total: names.length * sizes.length, size: sizes[0] ?? 32, message: null, cancelled: false });
  const step = Math.max(50, Math.ceil(mockPrefetch.total / 40));
  mockPrefetch.timer = window.setInterval(() => {
    mockPrefetch.done = Math.min(mockPrefetch.total, mockPrefetch.done + step);
    mockPrefetch.size = mockPrefetch.done * 2 > mockPrefetch.total ? (sizes[1] ?? 32) : (sizes[0] ?? 32);
    if (mockPrefetch.done >= mockPrefetch.total) {
      window.clearInterval(mockPrefetch.timer);
      Object.assign(mockPrefetch, { state: 'done', cached: names.length, excelVersion: '16.0.19029', cachedAt: new Date().toISOString() });
    }
    emitMockPrefetch();
  }, mockParams.has('slow') ? 400 : 100);
  emitMockPrefetch();
}

/** ブラウザ実行中の imageMso の代わり（名前の頭文字を色つきの四角に描く）。描けない環境（テスト）では空。 */
function mockImageMso(names: string[], size: number): Record<string, string | null> {
  if (mockPrefetch.state !== 'done' && mockPrefetch.cached === 0) return {};
  const out: Record<string, string | null> = {};
  for (const name of names) {
    let ctx: CanvasRenderingContext2D | null = null;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
    if (!ctx) return {};
    let hash = 0;
    for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    ctx.fillStyle = `hsl(${hash % 360} 55% 45%)`;
    ctx.fillRect(size * 0.1, size * 0.1, size * 0.8, size * 0.8);
    ctx.fillStyle = '#fff';
    ctx.font = `bold ${Math.round(size * 0.5)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(name.slice(0, 1), size / 2, size / 2);
    out[name] = canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
  }
  return out;
}

/** モックの「マクロを実行中」（本物のホストの ExcelService.IsMacroRunning と同じ振る舞いを確かめるため）。 */
let mockMacroRunning = false;
const mockMacroBusy = () => `${t('Excel でマクロを実行中です（Excel 側でメッセージやエラーを閉じると戻ります）。')} ${t('終わってから、もう一度やり直してください。')}`;
/** 実行中に断る要求（ホストの MessageRouter.ThrowIfMacroRunning を呼ぶもの）。 */
const MOCK_REFUSED_WHILE_MACRO: ReadonlySet<string> = new Set(['excel.apply', 'vba.read', 'vba.insert', 'vba.replaceLine', 'vba.reveal', 'excel.setWindowWidth', 'icons.prefetchStart']);

/** ?excel のときの VBA のダミー（マクロを割り当てる画面の確認用）。 */
const mockVbaModules: VbaModuleDto[] = [
  { name: 'modMain', type: 1, code: ['Public Sub 集計()', 'End Sub', '', 'Public Sub データ出力()', 'End Sub', '', 'Private Sub 内部処理()', 'End Sub', '', 'Public Sub 期間を指定(ByVal 開始 As Date)', 'End Sub', '', 'Public Function 件数() As Long', 'End Function', ''].join('\r\n') },
  { name: 'modUtil', type: 1, code: ['Public Sub 集計()', 'End Sub', '', 'Public Sub 書式を整える()', 'End Sub', ''].join('\r\n') },
  { name: 'Sheet1', type: 100, code: ['Public Sub シートを更新()', 'End Sub', ''].join('\r\n') },
];

/** ブラウザ実行中の退避の置き場（?recovery を付けると、サンプルのブックの退避が残っているものとして始める）。 */
const mockRecoveries = new Map<string, RecoveryEntryDto>();
/** ブラウザ実行中のアイコンライブラリ（このページの間だけ。保存と読み込みの流れを画面で確かめるため）。 */
type MockLibraryEntry = Omit<LibraryIconDetail, 'revision' | 'hasPrevious'> & { createdAt: string; rev: number; previous: Omit<MockLibraryEntry, 'previous'> | null };
const mockLibrary = new Map<string, MockLibraryEntry>();
const mockRevision = (e: MockLibraryEntry) => `r${e.rev}`;
/** 検査用：前に止まった保存が回復待ちのアイコン、と、上書きがいつも衝突する状態。 */
const mockPending = new Set<string>();
/** 回復待ちのうち、出口を使えない（退避が壊れている・journal が読めない）もの。 */
const mockNoExit = new Set<string>();
/** ほかで保存中（錠が取れない）のもの。 */
const mockBusy = new Set<string>();
/** 検査用：上書きだけが書き込めない（権限がない）アイコン。保存先全体を読み取り専用にする ?libraryReadonly と違い、1 件だけ試せる。 */
const mockDenied = new Set<string>();
/** 検査用：上書きが例外で失敗する（共有フォルダの切断のつもり）アイコン。 */
const mockReplaceThrows = new Set<string>();
let mockConflictAlways = false;
const mockDetail = (e: MockLibraryEntry): LibraryIconDetail => ({ id: e.id, name: e.name, tags: e.tags, png: e.png, source: e.source, sourceName: e.sourceName, sourceContentType: e.sourceContentType, options: e.options, revision: mockRevision(e), hasPrevious: e.previous !== null && !mockPending.has(e.id), pending: mockPending.has(e.id) && !mockBusy.has(e.id), busy: mockBusy.has(e.id), canRestoreSaved: mockPending.has(e.id) && !mockNoExit.has(e.id), folder: t('(ブラウザ実行中)') });
// 検査用：ほかの人が先に変えた状況を作る（開いたあとに revision だけ進める）
// 開発時（vite dev）だけ。製品のビルドからは外れる
if (import.meta.env.DEV && typeof window !== 'undefined' && !window.chrome?.webview) {
  (window as unknown as { __sashMockLibrary: unknown }).__sashMockLibrary = {
    touch: (id: string) => {
      const e = mockLibrary.get(id);
      if (e) e.rev++;
    },
    setPending: (id: string, on = true, noExit = false) => {
      if (on) mockPending.add(id);
      else mockPending.delete(id);
      if (on && noExit) mockNoExit.add(id);
      else mockNoExit.delete(id);
    },
    setBusy: (id: string, on = true) => {
      if (on) mockBusy.add(id);
      else mockBusy.delete(id);
    },
    remove: (id: string) => {
      mockLibrary.delete(id);
    },
    deny: (id: string, on = true) => {
      if (on) mockDenied.add(id);
      else mockDenied.delete(id);
    },
    throwOnReplace: (id: string, on = true) => {
      if (on) mockReplaceThrows.add(id);
      else mockReplaceThrows.delete(id);
    },
    conflictAlways: (on: boolean) => {
      mockConflictAlways = on;
    },
    rename: (id: string, name: string) => {
      const e = mockLibrary.get(id);
      if (e) {
        e.name = name;
        e.rev++;
      }
    },
    revision: (id: string) => (mockLibrary.has(id) ? mockRevision(mockLibrary.get(id)!) : null),
    png: (id: string) => mockLibrary.get(id)?.png ?? null,
    ids: () => [...mockLibrary.keys()],
  };
}
if (mockParams.has('recovery')) {
  mockRecoveries.set('C:\\sample\\集計ツール.xlam', {
    path: 'C:\\sample\\集計ツール.xlam',
    savedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
    editCount: 12,
    parts: [{ version: 'office2010', xml: sampleXml.replace('label="集計ツール"', 'label="集計ツール（編集中）"').replace('<button id="btnClear"', '<button id="btnPaste" label="貼り付け" imageMso="Paste" onAction="Ribbon_btnPaste_onAction" />\n          <button id="btnClear"'), addImages: [], removeImages: [] }],
  });
}

/** 別のブック（前任者のブック）のダミー。取り込み・比較の画面の確認用。 */
const otherBookXml = `<customUI xmlns="http://schemas.microsoft.com/office/2009/07/customui" onLoad="Ribbon_onLoad">
  <ribbon>
    <tabs>
      <tab id="tabTools" label="経理ツール" keytip="K">
        <group id="grpSum" label="月次">
          <button id="btnSummary" label="月次集計" size="large" image="rIdLogo" onAction="Ribbon_btnSummary_onAction" />
          <button id="btnClose" label="締め処理" imageMso="LockCell" onAction="Ribbon_btnClose_onAction" />
        </group>
        <group id="grpOut" label="出力">
          <button id="btnPdf" label="PDF 出力" imageMso="FileSaveAsPdfOrXps" onAction="Ribbon_btnPdf_onAction" />
        </group>
      </tab>
      <tab id="tabAdmin" label="管理">
        <group id="grpAdmin" label="管理">
          <button id="btnAdmin" label="設定" imageMso="ControlProperties" onAction="Ribbon_btnAdmin_onAction" />
        </group>
      </tab>
    </tabs>
  </ribbon>
  <contextMenus>
    <contextMenu idMso="ContextMenuCell">
      <button id="ctxSum" label="月次集計" onAction="Ribbon_ctxSum_onAction" />
    </contextMenu>
  </contextMenus>
</customUI>
`;

/** ダミーの画像（32px の緑の四角）の PNG（base64）。描けない環境（テスト）では空。 */
function mockLogoPng(): string {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.fillStyle = '#185c37';
    ctx.fillRect(2, 2, 28, 28);
    ctx.fillStyle = '#fff';
    ctx.fillRect(9, 9, 14, 14);
    return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
  } catch {
    return '';
  }
}

/** ?badimages の画像。黒一色（透明な背景）・白い背景つき・128px の大きい画像。描けない環境（テスト）では空。 */
function mockBadImages(): { id: string; contentType: string; base64: string }[] {
  const make = (w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): string => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      draw(ctx);
      return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
    } catch {
      return '';
    }
  };
  return [
    { id: 'darkIcon', contentType: 'image/png', base64: make(32, 32, (c) => { c.fillStyle = '#111'; c.fillRect(6, 6, 20, 20); }) },
    { id: 'whiteBgIcon', contentType: 'image/png', base64: make(32, 32, (c) => { c.fillStyle = '#fff'; c.fillRect(0, 0, 32, 32); c.fillStyle = '#185c37'; c.fillRect(8, 8, 16, 16); }) },
    { id: 'bigIcon', contentType: 'image/png', base64: make(128, 128, (c) => { c.fillStyle = '#c42b1c'; c.fillRect(16, 16, 96, 96); }) },
  ];
}

/** ?external のとき、再読み込み（file.open のやり直し）のあとはディスクの内容を取り込んだ扱いにする。 */
let mockReloaded = false;
let mockOpened = false;

const mock = {
  settings: { theme: 'system', xmlOnTop: false, iconSize: 32, ribbonErrorsHintShown: false, callbackPattern: 'Ribbon_{id}_{attr}', callbackShared: false, callbackSharedPattern: 'Ribbon_{attr}', callbackModule: 'modRibbon', language: lang, iconLibraryPath: t('(ブラウザ実行中)'), updateCheckOnStartup: false, updateSource: '', autoRecovery: true, detectExternalChanges: true } as Settings,
  invoke<K extends keyof HostApi>(type: K, payload: unknown): Promise<HostApi[K]['res']> {
    const r = (v: unknown) => Promise.resolve(v as HostApi[K]['res']);
    if (mockMacroRunning && MOCK_REFUSED_WHILE_MACRO.has(type)) return Promise.reject(new Error(mockMacroBusy()));
    switch (type) {
      case 'app.ready':
        return r({ initialFile: null });
      case 'app.info':
        return r({ version: 'dev', excelInstalled: mockExcel });
      case 'file.open':
        if (mockOpened) mockReloaded = true;
        mockOpened = true;
        // ?badimages を付けると、暗い単色・白い背景つき・大きすぎる画像を使っているブックとして開く（配布前チェックの確認用）
        return r({
          path: 'C:\\sample\\集計ツール.xlam',
          parts: [mockParams.has('badimages') ? { version: 'office2010', xml: sampleXml.replace('<group id="grpMode"', '<group id="grpIcons" label="アイコン"><button id="icoDark" label="黒" image="darkIcon" screentip="s" onAction="Ribbon_btnQuick_onAction" /><button id="icoWhiteBg" label="白地" image="whiteBgIcon" screentip="s" onAction="Ribbon_btnQuick_onAction" /><button id="icoBig" label="大" image="bigIcon" screentip="s" onAction="Ribbon_btnQuick_onAction" /></group>\n        <group id="grpMode"'), images: mockBadImages() } : { version: 'office2010', xml: sampleXml, images: [] }],
          fingerprint: { office2010: 'base' },
          webMark: mockParams.has('webmark'),
        });
      case 'file.fingerprint':
        // ?external を付けると、開いたあとにほかで書き換えられたものとして振る舞う（保存・反映の前の確認を確かめられる）
        return r({ fingerprint: { office2010: mockParams.has('external') && !mockReloaded ? 'changed' : 'base' } });
      case 'file.read': {
        const p = payload as { path?: string } | undefined;
        // path 付き＝ファイルの今の内容を読む（ほかでの変更の差分用）。なし＝ダイアログで選んだ別のブック（取り込み・比較用）
        if (p?.path) return r({ path: p.path, kind: 'workbook', parts: [{ version: 'office2010', xml: sampleXml.replace('label="CSV出力"', 'label="CSV 出力（変更）"').replace('<button id="btnClear"', '<button id="btnExtra" label="追加" imageMso="Paste" onAction="Ribbon_btnExtra_onAction" />\n          <button id="btnClear"'), images: [] }] });
        return r({ path: 'C:\\sample\\前任者のツール.xlam', kind: 'workbook', parts: [{ version: 'office2010', xml: otherBookXml, images: [{ id: 'rIdLogo', contentType: 'image/png', base64: mockLogoPng() }] }] });
      }
      case 'file.save':
        return mockDelay(1500).then(() => r({ backup: t('(ブラウザ実行中のため保存しません)') }));
      case 'file.exportText': {
        // ブラウザ実行中はダウンロードで代用する
        const p = payload as { defaultName: string; content: string };
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([p.content], { type: 'application/json' }));
        a.download = p.defaultName;
        a.click();
        return r(p.defaultName);
      }
      case 'file.recent':
        return r([{ path: 'C:\\sample\\集計ツール.xlam', exists: true }, { path: 'C:\\Users\\you\\Desktop\\古いツール.xlsm', exists: false }]);
      case 'settings.get':
        return r(this.settings);
      case 'settings.set':
        Object.assign(this.settings, payload);
        return r(this.settings);
      case 'excel.openWorkbooks':
        return r(mockExcel ? [{ fullPath: 'C:\\sample\\集計ツール.xlam', isAddIn: true, isDirty: false }, { fullPath: 'C:\\Users\\you\\Documents\\月次レポート.xlsm', isAddIn: false, isDirty: true }] : []);
      case 'excel.apply':
        return mockDelay(1500).then(() => r({ status: 'written', message: t('ブラウザ実行中のため反映しません') }));
      case 'excel.imageMso': {
        const p = payload as { names: string[]; size: number };
        return r(mockImageMso(p.names, p.size));
      }
      case 'excel.labels':
        return r({});
      case 'icons.prefetchStatus':
        return r(mockPrefetchSnapshot());
      case 'icons.prefetchStart': {
        if (!mockExcel) return Promise.reject(new Error(t('Excel が見つからないため、アイコンを取り込めません。')));
        const p = payload as { names: string[]; sizes?: number[] };
        startMockPrefetch(p.names, p.sizes?.length ? p.sizes : [32]);
        return r(mockPrefetchSnapshot());
      }
      case 'icons.prefetchCancel':
        if (mockPrefetch.state === 'running') {
          window.clearInterval(mockPrefetch.timer);
          // 取り込み直しの中止なら、本物のホストと同じく前の記録が残って done になる
          Object.assign(mockPrefetch, {
            state: mockPrefetch.cachedAt ? 'done' : 'none',
            cached: Math.max(mockPrefetch.cached, mockPrefetch.done),
            message: t('取り込みを中止しました。取り込めた分は使えます。'),
            cancelled: true,
          });
          emitMockPrefetch();
        }
        return r(mockPrefetchSnapshot());
      case 'recipes.list':
        return r([]);
      case 'update.status':
        return r({ current: 'dev', checkOnStartup: false, source: 'https://github.com/Yu5rin/Sash', managedByAdmin: false, logPath: '' });
      case 'update.check':
        return r({ status: 'upToDate', current: 'dev', latest: null, notes: null, canInstall: false, reason: null, pageUrl: 'https://github.com/Yu5rin/Sash/releases/latest', source: 'https://github.com/Yu5rin/Sash', managedByAdmin: false });
      case 'library.list':
        // ?libraryError：共有フォルダにつながらないときの動きを確かめるため、一覧の取得を失敗させる
        if (mockParams.has('libraryError')) return Promise.reject(new Error(t('ライブラリの保存先に接続できません')));
        return r({
          root: t('(ブラウザ実行中)'),
          icons: [...mockLibrary.values()].map((d): LibraryIconDto => ({ id: d.id, name: d.name, tags: d.tags, createdAt: d.createdAt, hasSource: d.source !== null, favorite: false, png: d.png, hasPrevious: d.previous !== null && !mockPending.has(d.id), previousPreparing: mockPending.has(d.id) })),
        });
      case 'library.count':
        if (mockParams.has('libraryError')) return Promise.reject(new Error(t('ライブラリの保存先に接続できません')));
        return r({ count: mockLibrary.size });
      case 'library.delete':
        mockLibrary.delete((payload as { id: string }).id);
        return r(null);
      case 'library.get':
        return r(mockLibrary.has((payload as { id: string }).id) ? mockDetail(mockLibrary.get((payload as { id: string }).id)!) : null);
      case 'library.resolve': {
        // 本物のホストと同じく：回復待ちでなければ、何もせず alreadyResolved。回復待ちのときだけ、選んだ操作を行う（再試行は、回復待ちのまま）
        const p = payload as { id: string; choice: string };
        const cur = mockLibrary.get(p.id);
        if (!cur) return r({ ok: false, reason: 'notFound' });
        if (!mockPending.has(p.id)) return r({ ok: true, revision: mockRevision(cur), reason: 'alreadyResolved' });
        if (p.choice === 'retry') return r({ ok: false, revision: mockRevision(cur), reason: 'pending', pending: true });
        if (mockNoExit.has(p.id)) return r({ ok: false, revision: mockRevision(cur), reason: 'noExit', pending: true });
        mockPending.delete(p.id);
        return r({ ok: true, revision: mockRevision(cur) });
      }
      case 'library.probe':
        // ?libraryShared：共有フォルダのつもり。?libraryReadonly：書き込めない共有フォルダのつもり
        return r({ root: t('(ブラウザ実行中)'), exists: true, writable: !mockParams.has('libraryReadonly'), network: mockParams.has('libraryShared') || mockParams.has('libraryReadonly') });
      case 'library.replace': {
        const p = payload as { id: string; revision: string; png: string; source?: string; sourceName?: string; sourceContentType?: string; options?: unknown; name?: string; tags?: string[] };
        const cur = mockLibrary.get(p.id);
        if (!cur) return r({ ok: false, reason: 'notFound' });
        if (mockParams.has('libraryReadonly') || mockDenied.has(p.id)) return r({ ok: false, reason: 'denied' });
        if (mockReplaceThrows.has(p.id)) return Promise.reject(new Error(t('共有フォルダにつながりません')));
        if (mockPending.has(p.id)) return r({ ok: false, reason: 'pending', pending: true });
        if (mockConflictAlways) {
          cur.rev++;
          return r({ ok: false, reason: 'conflict' });
        }
        if (mockRevision(cur) !== p.revision) return r({ ok: false, reason: 'conflict' });
        const { previous: _drop, ...snap } = cur;
        mockLibrary.set(p.id, { ...cur, previous: snap, rev: cur.rev + 1, png: p.png, source: p.source ?? null, sourceName: p.source ? (p.sourceName ?? null) : null, sourceContentType: p.source ? (p.sourceContentType ?? null) : null, options: (p.options as Record<string, unknown> | undefined) ?? null, name: p.name?.trim() || cur.name, tags: p.tags ?? cur.tags });
        return r({ ok: true, revision: mockRevision(mockLibrary.get(p.id)!) });
      }
      case 'library.restorePrevious': {
        const p = payload as { id: string; revision: string };
        const cur = mockLibrary.get(p.id);
        if (!cur) return r({ ok: false, reason: 'notFound' });
        if (mockRevision(cur) !== p.revision) return r({ ok: false, reason: 'conflict' });
        if (!cur.previous) return r({ ok: false, reason: 'notFound' });
        const { previous, ...now } = cur;
        mockLibrary.set(p.id, { ...previous, createdAt: cur.createdAt, rev: cur.rev + 1, previous: now });
        return r({ ok: true, revision: mockRevision(mockLibrary.get(p.id)!) });
      }
      case 'library.save': {
        // 本物のホストと同じく、同じ名前は上書きせず -2 を付けた別のアイコンにする
        const p = payload as { name: string; tags: string[]; png: string; source?: string; sourceName?: string; sourceContentType?: string; options?: unknown };
        let id = p.name;
        for (let n = 2; mockLibrary.has(id); n++) id = `${p.name}-${n}`;
        mockLibrary.set(id, { id, name: p.name, tags: p.tags, png: p.png, source: p.source ?? null, sourceName: p.sourceName ?? null, sourceContentType: p.sourceContentType ?? null, options: (p.options as Record<string, unknown> | undefined) ?? null, createdAt: new Date().toISOString(), rev: 1, previous: null });
        return r({ id, revision: 'r1' });
      }
      case 'vba.read':
        // ?excel を付けると、Excel で開いているブックの VBA（引数なしの Sub・Private・引数あり・Function・シートのもの）があるものとして動かせる
        return r(mockExcel ? { status: 'ok', modules: mockVbaModules } : { status: 'noExcel', modules: [] });
      case 'vba.insert':
        return r(true);
      case 'backup.restore':
        return r({ backup: null });
      case 'recovery.write': {
        const p = payload as { path: string; editCount: number; parts: RecoveryPartDto[] };
        mockRecoveries.set(p.path, { path: p.path, savedAt: new Date().toISOString(), editCount: p.editCount, parts: p.parts });
        return r(null);
      }
      case 'recovery.read':
        return r(mockRecoveries.get((payload as { path: string }).path) ?? null);
      case 'recovery.delete':
        mockRecoveries.delete((payload as { path: string }).path);
        return r(null);
      case 'recovery.list':
        return r([...mockRecoveries.values()].map((e): RecoverySummaryDto => ({ path: e.path, savedAt: e.savedAt, editCount: e.editCount, fileExists: true, fileModifiedAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(), fileNewer: false })));
      case 'excel.setWindowWidth': {
        // 本物のホストと同じ換算と断り方を確かめられるよう、作業領域は 1920px（100%）とみなす
        const p = payload as { width: number; scale: number };
        const logical = p.width / (p.scale >= 10 ? p.scale / 100 : p.scale);
        if (!mockExcel) return Promise.reject(new Error(t('Excel が見つからないため、ウィンドウの幅を合わせられません。')));
        if (logical > 1920.5) return Promise.reject(new Error(t('幅 {width}px は、Excel のある画面の作業領域（{work}px）より広いため、Excel のウィンドウを合わせられません。', { width: p.width, work: 1920 })));
        return r({ points: Math.round(logical * 0.75 * 100) / 100, logicalWidth: logical, workAreaWidth: 1920, workbook: '集計ツール.xlam', actualWidth: Math.round(logical), expectedWidth: Math.round(logical) });
      }
      case 'excel.runMacro': {
        if (!mockExcel) return Promise.reject(new Error(t('Excel が見つからないため、マクロを実行できません。')));
        if (mockMacroRunning) return Promise.reject(new Error(mockMacroBusy()));
        // 本物のホストと同じく、実行中（MsgBox を閉じるまで）は Excel を使うほかの要求をすぐに断る
        mockMacroRunning = true;
        return mockDelay(2500).then(() => {
          mockMacroRunning = false;
          return r(true);
        });
      }
      case 'vba.reveal':
        return mockExcel ? r(true) : Promise.reject(new Error(t('Excel が見つからないため、VBA を読み書きできません。')));
      case 'backup.list': {
        // ブラウザ実行中の見た目の確認用。ホストは新しい順に返す
        const day = 24 * 60 * 60 * 1000;
        const now = Date.now();
        return r([
          { path: 'C:\\Users\\you\\AppData\\Roaming\\Sash\\backups\\集計ツール_20261123.xlam', createdAt: new Date(now - 60 * 60 * 1000).toISOString(), size: 49102 },
          { path: 'C:\\Users\\you\\AppData\\Roaming\\Sash\\backups\\集計ツール_20261120.xlam', createdAt: new Date(now - 3 * day).toISOString(), size: 48213 },
        ]);
      }
      default:
        return r(null);
    }
  },
};
