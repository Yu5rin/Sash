// コールバックと VBA の同期（仕様書 §8.2）。VBA の読み込み状態を持ち、挿入とリネームを行う。

import { app } from './app';
import { invoke, type VbaReadStatus } from './bridge';
import { notifyIfSlow } from './shell/slowCall';
import { ask } from './dialogs/modal';
import { t } from './i18n';
import { allElements, elementAt, type Path } from './model';
import { canWrapAttr, fixableMacro, planWrappers, type AssignTarget, type MacroEntry } from './macroAssign';
import { attributes, attrsOfEl, callbackSignature, isVbaIdentifier } from './schema';
import { reportRefusal } from './store';
import {
  bareCallbackName, callbackName, generateStub, matchCallbacks, parseProcedures, renameDeclaration,
  RIBBON_HOLDER_MODULE, RIBBON_HOLDER_MODULE_NAME, type CallbackStatus, type NamingRule, type VbaModule, compareSignature } from './vba';

/** VBA の読み書きは、Excel が応答しないと返らない。15 秒を超えたら知らせる（総点検 W-5）。 */
const vbaInvoke: typeof invoke = (type, payload) => notifyIfSlow(invoke(type, payload));

class VbaState {
  status: VbaReadStatus | 'idle' = 'idle';
  modules: VbaModule[] | null = null;
  loading = false;

  /** VBA を読み直す。Excel で開いていなければ notOpen になる。 */
  async refresh(): Promise<void> {
    const s = app.session;
    // ファイルのないセッション（サンプル）は、Excel で開かれていることがないので読みに行かない（空のパスを送らない）
    if (!s || !s.path) return;
    this.loading = true;
    app.emit('vba');
    try {
      const r = await vbaInvoke('vba.read', { path: s.path });
      this.status = r.status;
      this.modules = r.status === 'ok' ? r.modules : null;
    } catch {
      this.status = 'idle';
      this.modules = null;
    } finally {
      this.loading = false;
      app.emit('vba');
    }
  }

  get canWrite(): boolean {
    return this.status === 'ok';
  }

  statusMessage(): string {
    switch (this.status) {
      case 'ok':
        return t('VBA と照合しています');
      case 'notOpen':
        return t('ブックが Excel で開かれていないため、VBA と照合できません。Excel で開いてから再読み込みしてください');
      case 'trustDenied':
        return t('Excel の［トラスト センター］→［マクロの設定］で「VBA プロジェクト オブジェクト モデルへのアクセスを信頼する」をオンにすると、VBA と照合できます');
      case 'locked':
        return t('VBA プロジェクトがパスワードで保護されているため、照合できません');
      case 'noExcel':
        return t('Excel が見つからないため、VBA とは照合できません。雛形のコピーは使えます');
      default:
        return '';
    }
  }

  private memo: { doc: Document; text: string; modules: VbaModule[] | null; result: CallbackStatus[] } | null = null;

  /**
   * XML と VBA の照合結果。描画のたび・行ごとに呼ばれるので、文書（と XML の文字列）と VBA のモジュールが
   * 変わらない間は前の結果を返す。返した配列は書き換えないこと。
   */
  statuses(): CallbackStatus[] {
    const store = app.store;
    if (!store) return [];
    const modules = this.status === 'ok' ? this.modules : null;
    const m = this.memo;
    if (m && m.doc === store.doc && m.text === store.text && m.modules === modules) return m.result;
    const result = matchCallbacks(store.doc, modules);
    this.memo = { doc: store.doc, text: store.text, modules, result };
    return result;
  }
}

export const vba = new VbaState();

app.on('session', () => {
  vba.status = 'idle';
  vba.modules = null;
  // パスのないセッション（同梱のサンプル）は Excel で開かれていないので、VBA を読みに行かない
  if (app.session && app.session.path && app.info.excelInstalled) void vba.refresh();
});

export function namingRule(): NamingRule {
  const s = app.settings;
  return { pattern: s.callbackPattern, shared: s.callbackShared, sharedPattern: s.callbackSharedPattern };
}

/**
 * 要素と属性から、命名規則に沿ったコールバック名を作る。
 * ほかの要素が使っているコールバック名と重なるとき（id の記号を _ にした結果が同じになったときなど）は番号を付けて避ける。
 */
export function defaultCallbackName(el: Element, attr: string): string {
  const id = el.getAttribute('id') ?? el.getAttribute('idMso') ?? el.localName;
  const taken = new Set<string>();
  for (const other of allElements(el.ownerDocument)) {
    if (other === el) continue;
    for (const a of Array.from(other.attributes)) if (attributes.get(a.name)?.kind === 'callback' && a.value) taken.add(bareCallbackName(a.value));
  }
  return callbackName(namingRule(), id, attr, el.localName, taken);
}

/** 共通コード（modRibbonCore）がまだ VBA になければ入れる。入れたら true。 */
async function ensureCoreModule(path: string): Promise<boolean> {
  if (vba.modules!.some((m) => m.name === RIBBON_HOLDER_MODULE_NAME)) return false;
  await vbaInvoke('vba.insert', { path, module: RIBBON_HOLDER_MODULE_NAME, code: RIBBON_HOLDER_MODULE, documentModule: false });
  return true;
}

/** Sub の名前にすると構文エラーになる VBA の予約語。 */
const VBA_RESERVED = new Set(('abs addressof alias and any append array as attribute base binary boolean byref byte byval call case cbool cbyte ccur cdate cdbl cdec cint circle clng clnglng clngptr close compare const csng cstr currency cvar cverr date debug decimal declare defbool defbyte defcur defdate defdbl defint deflng deflnglng deflngptr defobj defsng defstr defvar dim do doevents double each else elseif empty end endif enum eqv erase error event exit explicit false fix for friend function get global gosub goto if imp implements in input inputb int integer is lbound len lenb let lib like line local lock long longlong longptr loop lset me mid midb mod module new next not nothing null object on open option optional or output paramarray preserve print private property pset public put raiseevent random read redim rem reset resume return rset scale seek select set sgn shared single spc static step stop string sub tab text then to true type typeof ubound unlock until variant wend while width with withevents write xor').split(' '));

/** 雛形の Sub の名前にできるか（文字で始まり、予約語でないこと）。 */
const canBeSubName = (name: string): boolean => isVbaIdentifier(name) && /^\p{L}/u.test(name) && !VBA_RESERVED.has(name.toLowerCase());

/**
 * 雛形を作る単位にまとめる。VBA は大文字小文字と修飾（modRibbon. など）を区別しないので、Foo・modRibbon.Foo・foo は 1 つの Sub になる。
 * Sub 名にできないものと、引数の形が食い違うものは作れないので、数だけ返す。
 */
export function stubTargets(statuses: CallbackStatus[]): { targets: CallbackStatus[]; skipped: number } {
  const key = (x: CallbackStatus) => bareCallbackName(x.name).toLowerCase();
  const conflicting = new Set(statuses.filter((x) => x.state === 'mismatch' && !x.procedure).map(key));
  const byName = new Map<string, CallbackStatus>();
  for (const x of statuses) {
    if (x.state !== 'missing' || x.uses.length === 0) continue;
    const prev = byName.get(key(x));
    byName.set(key(x), prev ? { ...prev, uses: [...prev.uses, ...x.uses] } : x);
  }
  const all = [...byName.values()];
  const targets = all.filter((x) => {
    const expected = callbackSignature(x.uses[0]!.attr, x.uses[0]!.tag);
    return !conflicting.has(key(x)) && canBeSubName(bareCallbackName(x.name)) && x.uses.every((u) => compareSignature(expected, callbackSignature(u.attr, u.tag)) === null);
  });
  return { targets, skipped: all.length - targets.length };
}

/** VBA にコードを足す操作の順番待ち。 */
let vbaQueue: Promise<unknown> = Promise.resolve();

/**
 * VBA にコードを足す操作は、この順番待ちに入れて 1 件ずつ行う。ホストが順番に処理するのは要求ごとなので、
 * 「読み直す→書く」が重なると、両方が「まだない」と読んで同じ Sub が 2 つ入る。job の中から、もう一度ここに入らないこと（終わらなくなる）。
 */
export function queueVbaWrite<T>(job: () => Promise<T>): Promise<T> {
  const next = vbaQueue.then(job);
  vbaQueue = next.catch(() => undefined);
  return next;
}

/** 未実装のコールバックの雛形を、まとめてモジュールに挿入する。onLoad があれば共通コードも入れる。 */
/** 反映するすべてのパーツの照合結果（編集していないほうのパーツも Excel は使う）。 */
export function allStatuses(): CallbackStatus[] {
  return vba.canWrite ? [...(app.session?.parts.values() ?? [])].flatMap((p) => matchCallbacks(p.doc, vba.modules)) : [];
}

export function insertStubs(statuses: CallbackStatus[], options: { core?: boolean } = {}): Promise<string> {
  const s = app.session;
  return queueVbaWrite(() => insertStubsNow(s, statuses, options));
}

async function insertStubsNow(s: typeof app.session, statuses: CallbackStatus[], options: { core?: boolean }): Promise<string> {
  if (!s || !vba.canWrite) throw new Error(vba.statusMessage() || t('VBA に書き込めません'));
  // 構文エラー中は、画面の XML と違う名前の Sub を書いてしまうので、どの入口からでも断る
  const broken = () => [...s.parts.values()].some((p) => p.syncError);
  const refuse = () => new Error(t('XML に構文エラーがあるため、この操作はできません。先に XML エディタでエラーを直してください'));
  if (broken()) throw refuse();
  // 先の挿入で入ったものを二重に入れないよう、書く直前に読み直す
  await vba.refresh();
  if (app.session !== s) throw new Error(t('その間にファイルが切り替わったため、VBA には書き込みませんでした'));
  if (!vba.canWrite) throw new Error(vba.statusMessage() || t('VBA に書き込めません'));
  if (broken()) throw refuse();
  const present = new Set(vba.modules!.flatMap(parseProcedures).map((p) => p.name.toLowerCase()));
  const { targets, skipped } = stubTargets(statuses);
  // 作れない名前を黙って落とすと「挿入しました」と読めるので、数を伝える
  const skippedNote = skipped > 0 ? t('{n} 件は、名前や引数の形のため雛形を作れません。', { n: skipped }) : '';
  const missing = targets.filter((x) => !present.has(bareCallbackName(x.name).toLowerCase()));
  const wantsCore = options.core === true || missing.some((x) => x.uses.some((u) => u.attr === 'onLoad'));
  const addedCore = wantsCore ? await ensureCoreModule(s.path) : false;
  if (missing.length === 0) {
    if (addedCore) await vba.refresh();
    else if (skippedNote) throw new Error(skippedNote);
    return (addedCore ? t('共通コード {core} を追加しました。Excel でブックを保存してください', { core: RIBBON_HOLDER_MODULE_NAME }) : t('挿入するものはありません')) + skippedNote;
  }
  const code = missing.map((x) => generateStub({ ...x, name: bareCallbackName(x.name) })).join('\r\n');
  await vbaInvoke('vba.insert', { path: s.path, module: app.settings.callbackModule, code, documentModule: false });
  await vba.refresh();
  return (addedCore
    ? t('{n} 件の雛形を {module} に追加しました（共通コード {core} も追加）。Excel でブックを保存してください', { n: missing.length, module: app.settings.callbackModule, core: RIBBON_HOLDER_MODULE_NAME })
    : t('{n} 件の雛形を {module} に追加しました。Excel でブックを保存してください', { n: missing.length, module: app.settings.callbackModule })) + skippedNote;
}

/**
 * インスペクタでコールバック名を変えたとき、VBA 側の Sub 名も変えるかを確認する（仕様書 §8.2）。
 * 変える場合は宣言行だけを書き換え、同じ名前を使っている他のコントロールのコールバック属性もそろえる
 * （label や tag に同じ文字列があっても書き換えない）。
 * 呼び出し側は await してもしなくてもよい。失敗は例外にせず、トーストで知らせる。
 * 戻り値は、XML を書き換えたかどうか。
 */
export async function renameCallback(path: Path, attr: string, oldName: string, newName: string): Promise<boolean> {
  try {
    return await renameCallbackUnsafe(path, attr, oldName, newName);
  } catch (e) {
    reportRefusal(t('コールバック名を変えられませんでした：{message}', { message: (e as Error).message }));
    return false;
  }
}

async function renameCallbackUnsafe(path: Path, attr: string, oldName: string, newName: string): Promise<boolean> {
  const store = app.store;
  const s = app.session;
  if (!store || !s) return false;
  const newBare = bareCallbackName(newName);
  if (!isVbaIdentifier(newBare)) {
    reportRefusal(t('「{name}」は VBA の Sub 名として使えません', { name: newBare }));
    return false;
  }
  const label = t('コールバック名の変更（{old} → {name}）', { old: oldName, name: newName });
  const apply = (all: boolean) =>
    store.edit('inspector', (doc) => {
      const targets = all
        ? allElements(doc).flatMap((el) =>
            Array.from(el.attributes)
              .filter((a) => a.value === oldName && attributes.get(a.name)?.kind === 'callback')
              .map((a) => ({ el, name: a.name })),
          )
        : [];
      const self = elementAt(doc, path);
      if (self) self.setAttribute(attr, newName);
      for (const x of targets) x.el.setAttribute(x.name, newName);
      return undefined;
    }, label);

  const oldBare = bareCallbackName(oldName).toLowerCase();
  const proc = vba.canWrite ? vba.modules!.flatMap(parseProcedures).find((p) => p.name.toLowerCase() === oldBare) : undefined;
  if (!proc) return apply(false);
  const r = await ask(t('VBA の Sub 名も変えますか？'), t('VBA の {module} に {name} があります。宣言行の名前も {newName} に変えますか？（Sub の中身や、ほかの場所からの呼び出しは書き換えません）', { module: proc.module, name: proc.name, newName: newBare }), [
    { value: 'both', label: t('VBA も変える'), primary: true },
    { value: 'xml', label: t('XML だけ変える') },
    { value: 'cancel', label: t('キャンセル') },
  ]);
  if (r === 'cancel' || r === null) return false;
  if (r === 'xml') return apply(false);
  // VBA を先に書き換えるので、XML を書き換えられない状態（構文エラー中）なら VBA にも触らない
  if (store.syncError) {
    reportRefusal(t('XML に構文エラーがあるため、この操作はできません。先に XML エディタでエラーを直してください'));
    return false;
  }
  const replaced = await vbaInvoke('vba.replaceLine', { path: s.path, module: proc.module, line: proc.line, expected: proc.declaration, replacement: renameDeclaration(proc.declaration, proc.name, newBare) });
  if (!replaced) {
    // 読み込んだあとに VBA が変わっていて、宣言行が見つからなかった。XML も変えずに、読み直してもらう
    reportRefusal(t('VBA の {module} が読み込んだときから変わっているため、Sub 名を変えられませんでした。VBA を再読み込みしてからやり直してください', { module: proc.module }));
    await vba.refresh();
    return false;
  }
  const ok = apply(true);
  await vba.refresh();
  return ok;
}

export interface VbaRenameResult {
  /** VBA の宣言行を書き換えたもの（古い名前、bare）。 */
  renamed: string[];
  /** VBA に Sub がなかったもの（XML だけ変えればよい）。 */
  notFound: string[];
  /** 書き換えられなかったもの。 */
  failed: { name: string; reason: string }[];
}

/**
 * VBA の Sub 名をまとめて変える（ID の一括置換から使う）。renameCallback と同じく宣言行だけを書き換える。
 * 1件ずつ順に書き換え、失敗しても残りは続ける（どれが失敗したかを呼び出し側が利用者に示し、XML の側もそれに合わせるため）。
 * XML は書き換えない。終わったら VBA を読み直す。
 */
export async function renameVbaSubs(renames: readonly { oldName: string; newName: string }[]): Promise<VbaRenameResult> {
  const result: VbaRenameResult = { renamed: [], notFound: [], failed: [] };
  const s = app.session;
  if (!s || !vba.canWrite || renames.length === 0) {
    result.notFound = renames.map((r) => bareCallbackName(r.oldName));
    return result;
  }
  const procs = vba.modules!.flatMap(parseProcedures);
  for (const r of renames) {
    const oldBare = bareCallbackName(r.oldName);
    const newBare = bareCallbackName(r.newName);
    const proc = procs.find((p) => p.name.toLowerCase() === oldBare.toLowerCase());
    if (!proc) {
      result.notFound.push(oldBare);
      continue;
    }
    if (!isVbaIdentifier(newBare)) {
      result.failed.push({ name: oldBare, reason: t('「{name}」は VBA の Sub 名として使えません', { name: newBare }) });
      continue;
    }
    if (procs.some((p) => p !== proc && p.name.toLowerCase() === newBare.toLowerCase())) {
      result.failed.push({ name: oldBare, reason: t('VBA に同じ名前の {name} がすでにあります', { name: newBare }) });
      continue;
    }
    try {
      const ok = await vbaInvoke('vba.replaceLine', { path: s.path, module: proc.module, line: proc.line, expected: proc.declaration, replacement: renameDeclaration(proc.declaration, proc.name, newBare) });
      if (ok) result.renamed.push(oldBare);
      else result.failed.push({ name: oldBare, reason: t('読み込んだときから {module} が変わっています', { module: proc.module }) });
    } catch (e) {
      result.failed.push({ name: oldBare, reason: (e as Error).message });
    }
  }
  await vba.refresh();
  return result;
}

/** §8.3：onLoad で IRibbonUI を保持し、Invalidate できるようにする雛形を入れる。 */
export async function setupRibbonHolder(): Promise<string> {
  const store = app.store;
  if (!store) return '';
  // VBA への挿入が断られるのに、XML に onLoad だけが残らないようにする
  if (vba.canWrite && [...(app.session?.parts.values() ?? [])].some((p) => p.syncError)) throw new Error(t('XML に構文エラーがあるため、この操作はできません。先に XML エディタでエラーを直してください'));
  if (!store.doc.documentElement.getAttribute('onLoad')) {
    const ok = store.edit('inspector', (doc) => {
      doc.documentElement.setAttribute('onLoad', defaultCallbackName(doc.documentElement, 'onLoad'));
      return [];
    }, t('onLoad の設定'));
    // XML の構文エラーなどで onLoad を設定できなければ、VBA にも何も入れない（理由は edit が知らせている）
    if (!ok) return '';
  }
  const onLoad = store.doc.documentElement.getAttribute('onLoad');
  if (!vba.canWrite) {
    // Excel で開いていないときは、共通コードと onLoad の雛形の両方をコピーする（片方だけだと onLoad が動かない）
    const stub = onLoad
      ? generateStub({ name: bareCallbackName(onLoad), expected: '', uses: [{ attr: 'onLoad', tag: 'customUI', id: 'customUI', path: [] }] })
      : '';
    const text = [`' ===== ${RIBBON_HOLDER_MODULE_NAME} =====`, RIBBON_HOLDER_MODULE, stub ? `' ===== ${app.settings.callbackModule} =====\r\n${stub}` : ''].filter(Boolean).join('\r\n');
    await navigator.clipboard.writeText(text);
    return t('customUI に onLoad を設定し、共通コードと onLoad の雛形をクリップボードにコピーしました（Excel で開いていればモジュールに直接挿入できます）');
  }
  // onLoad の Sub がすでにあっても、共通コードがなければ入れる
  return insertStubs(vba.statuses(), { core: true });
}

// VBA に存在しないコールバックを Lint の警告として出す（仕様書 §5.6、Excel 連携時のみ）
app.problemProviders.push(() => {
  if (vba.status !== 'ok') return [];
  return vba.statuses().flatMap((st) =>
    st.state === 'missing' || st.state === 'mismatch'
      ? st.uses.map((u) => ({
          severity: 'warning' as const,
          message: st.state === 'missing' ? t('コールバック {name} が VBA にありません', { name: st.name }) : t('コールバック {name} の引数が合いません：{reason}', { name: st.name, reason: st.reason ?? '' }),
          path: u.path,
          attr: u.attr,
        }))
      : [],
  );
});
app.on('vba', () => app.scheduleLint());


// ---- 既存のマクロを割り当てる（仕様書 §23.1） ----

/** 割り当てられる属性（呼び出し用の Sub を作れるコールバック）を、要素から探す。onAction がなければ onChange。なければ null。 */
export function assignableAttr(el: Element | null): string | null {
  if (!el) return null;
  for (const attr of ['onAction', 'onChange']) {
    if (canWrapAttr(attr, el.localName) && attributes.get(attr) && elementAcceptsAttr(el, attr)) return attr;
  }
  return null;
}

function elementAcceptsAttr(el: Element, attr: string): boolean {
  return attrsOfEl(el).some((d) => d.name === attr);
}

/** 呼び出し用の Sub の名前に使えない（すでにある）名前。VBA のすべての Sub・Function と、XML のほかの場所が使っているコールバック名。 */
function takenNames(replacing: ReadonlySet<string>): Set<string> {
  const taken = new Set<string>();
  for (const p of (vba.modules ?? []).flatMap(parseProcedures)) taken.add(p.name.toLowerCase());
  const doc = app.store?.doc;
  if (doc) {
    for (const el of allElements(doc)) {
      for (const a of Array.from(el.attributes)) {
        if (attributes.get(a.name)?.kind === 'callback' && a.value && !replacing.has(a.value)) taken.add(bareCallbackName(a.value).toLowerCase());
      }
    }
  }
  return taken;
}

/**
 * macro を呼ぶだけの Sub を作って、targets の属性に割り当てる。
 * VBA に書き込めるとき（Excel で開いている）は設定のモジュールへ挿入し、書き込めないときは Sub をクリップボードへコピーする。
 * VBA への挿入を先に行う（失敗したら XML には触らない）。戻り値は利用者に見せる結果の文言。
 */
export async function assignMacro(targets: readonly { path: Path; attr: string }[], macro: MacroEntry): Promise<string> {
  const store = app.store;
  const s = app.session;
  if (!store || !s) throw new Error(t('ファイルが開かれていません'));
  if (store.syncError) throw new Error(t('XML に構文エラーがあるため、この操作はできません。先に XML エディタでエラーを直してください'));
  const elements = targets.map((x) => ({ ...x, el: elementAt(store.doc, x.path) }));
  if (elements.some((x) => !x.el)) throw new Error(t('割り当てる先の要素が見つかりません。選び直してください'));
  const viaVba = vba.canWrite;
  // 選んだ要素の目印（種類・id・いまの属性の値）。順番や VBA への挿入を待つ間に、文書が書き換わる・並べ替わると、同じパスが別の要素を指す
  const signature = (el: Element | null | undefined, attr: string) => (el ? `${el.localName}|${el.getAttribute('id') ?? ''}|${el.getAttribute('idMso') ?? ''}|${el.getAttribute(attr) ?? ''}` : null);
  const before = elements.map((x) => signature(x.el, x.attr));
  const sameElements = () => app.store === store && elements.every((x, i) => signature(elementAt(store.doc, x.path), x.attr) === before[i]);
  const changed = () => new Error(t('その間に文書が変わったため、属性は付けませんでした。もう一度選び直してください'));

  const write = async () => {
    if (viaVba) {
      // 先の挿入で入った名前を避けるため、書く直前に読み直す
      await vba.refresh();
      if (app.session !== s) throw new Error(t('その間にファイルが切り替わったため、VBA には書き込みませんでした'));
      if (!vba.canWrite) throw new Error(vba.statusMessage() || t('VBA に書き込めません'));
      if (store.syncError) throw new Error(t('XML に構文エラーがあるため、この操作はできません。先に XML エディタでエラーを直してください'));
      if (!sameElements()) throw changed();
    }
    const replacing = new Set(elements.map((x) => x.el!.getAttribute(x.attr) ?? '').filter(Boolean));
    const plan = planWrappers(
      elements.map((x): AssignTarget => ({ path: x.path, attr: x.attr, tag: x.el!.localName, baseName: defaultCallbackName(x.el!, x.attr) })),
      macro,
      takenNames(replacing),
    );
    const code = plan.wrappers.map((w) => w.code).join('\r\n');
    if (viaVba) await vbaInvoke('vba.insert', { path: s.path, module: app.settings.callbackModule, code, documentModule: false });
    if (!sameElements()) {
      if (!viaVba) throw changed();
      await vba.refresh();
      throw new Error(t('呼び出し用の Sub は {module} に追加しましたが、その間に文書が変わったため、属性は付けませんでした。もう一度選び直してください', { module: app.settings.callbackModule }));
    }
    return finish(plan, code);
  };

  // 属性の書き換えまでを順番待ちの中で行う（次の割り当てが、書き換え前の文書を見ないように）
  const finish = async (plan: ReturnType<typeof planWrappers>, code: string): Promise<string> => {
    const names = plan.wrappers.map((w) => w.name).join(t('、'));
    const ok = store.edit('inspector', (doc) => {
      for (const a of plan.assignments) elementAt(doc, a.path)?.setAttribute(a.attr, a.name);
      return undefined;
    }, t('マクロ「{macro}」を割り当て', { macro: macro.name }));
    if (viaVba) await vba.refresh();
    // 属性がすでに同じ名前だった（追加で名前だけ入れてあった）ときは、XML は変わらなくてよい
    const unchanged = plan.assignments.every((a) => elementAt(store.doc, a.path)?.getAttribute(a.attr) === a.name);
    if (!ok && !unchanged) throw new Error(viaVba ? t('呼び出し用の Sub は {module} に追加しましたが、XML を書き換えられませんでした', { module: app.settings.callbackModule }) : t('XML を書き換えられませんでした'));
    const renamed = plan.renamed.length ? t('（名前が重なったため {list} にしました）', { list: plan.renamed.map(([a, b]) => `${a} → ${b}`).join(t('、')) }) : '';
    if (viaVba) return t('「{macro}」を呼ぶ Sub（{names}）を {module} に追加して割り当てました{renamed}。Excel でブックを保存してください', { macro: macro.name, names, module: app.settings.callbackModule, renamed });
    await navigator.clipboard.writeText(code).catch(() => undefined);
    return t('呼び出し用の Sub（{names}）を割り当て、コードをクリップボードにコピーしました{renamed}。VBA の標準モジュールに貼り付けてください（{macro} が見つかる名前のとき）', { macro: macro.name, names, renamed });
  };
  return viaVba ? queueVbaWrite(write) : write();
}

/** コールバックの状態から、呼び出し用の Sub を作って直せる候補を返す（直せなければ null）。 */
export function fixableMacroOf(status: CallbackStatus): MacroEntry | null {
  const procs = (vba.modules ?? []).flatMap(parseProcedures);
  const dup = status.procedure ? procs.filter((p) => p.name.toLowerCase() === status.procedure!.name.toLowerCase()).length > 1 : false;
  return fixableMacro(status, (name) => vba.modules?.find((m) => m.name === name)?.type ?? 1, dup);
}

/** 「引数の不一致」を、直接書かれたマクロ名を呼ぶ Sub を作って付け替えることで直す。 */
export async function fixWithWrapper(status: CallbackStatus): Promise<string> {
  const macro = fixableMacroOf(status);
  if (!macro) throw new Error(t('このコールバックは、呼び出し用の Sub を作って直せる形ではありません'));
  return assignMacro(status.uses.map((u) => ({ path: u.path, attr: u.attr })), macro);
}
