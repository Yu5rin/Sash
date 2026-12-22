// アイコンライブラリ（仕様書 §6.4、第3弾）。加工済みのアイコンを検索して、別のブックでも使い回す。

import { adjustLibraryCount } from '../libraryCount';
import type { ToastKind } from '../shell/toast';
import { invoke, type LibraryIconDetail, type LibraryIconDto } from '../bridge';
import { app } from '../app';
import type { Path } from '../model';
import { iconTargetPath } from '../iconTarget';
import { debounce, h, svg } from '../dom';
import { uiIcons } from '../icons';
import { fuzzyScore } from '../catalog/catalog';
import { ask, openModal } from './modal';
import { t as tr } from '../i18n';
import { chooseLibraryFolder } from '../libraryCount';

export type LibraryPick = (icon: LibraryIconDetail) => void;

export interface LibraryOptions {
  /** 閉じたときに呼ぶ。picked はアイコンを選んだか（取り消したときに呼び出し元の表示を戻すため）。 */
  onClose?: (picked: boolean) => void;
  /**
   * 空のライブラリの［アイコンを作る…］が押されたときに、選んでいる要素を渡してアイコンエディタを開く関数。
   * アイコンエディタ（iconDialog.ts）もライブラリを開くので、ここから直接 import すると循環する。
   * 動的 import で逃げると、同じモジュールが静的にも読まれていて分割の効果がなく、ビルドが警告するため、呼び出し側から渡してもらう。
   */
  onCreateIcon?: (target: Path) => void;
}

/**
 * 選ぶモード（色の一括変更。SPEC §29）が、一覧の画面とやりとりする窓口。選ぶモードの本体（libraryRecolor.ts）は動的 import の塊で、
 * ここ（起動時に読む側）には型と、最小の受け口だけを置く。
 */
export interface LibrarySelectHost {
  /** 一覧の格子。 */
  grid: HTMLElement;
  /** ダイアログの中身（帯は status の前に入れる）。 */
  root: HTMLElement;
  status: HTMLElement;
  /** ［選んでまとめて変える］のボタン（選ぶモードの間は隠れる。終えたら、ここへフォーカスを戻す）。 */
  trigger: HTMLButtonElement;
  toast?: (m: string, k?: ToastKind) => void;
  /** いまの一覧（描いたものではなく、持っているデータ）。 */
  icons(): readonly LibraryIconDto[];
  /** 一覧を描き直す。 */
  render(): void;
  /** ホストから一覧を読み直して描く（書き込んだあと）。 */
  reload(): Promise<void>;
  /** 選ぶモードを終えた（受け口を外して、描き直す）。 */
  exited(): void;
}

export interface LibrarySelect {
  has(id: string): boolean;
  /** クリック・Enter で、そのアイコンを選ぶ／外す（Shift で範囲）。 */
  activate(icon: LibraryIconDto, e: { shiftKey: boolean }): void;
  /** 一覧を描いたあと（見えているものを、並びの順に渡す）。選びを、見えているものだけに絞る。 */
  rendered(visible: readonly LibraryIconDto[]): void;
  /** 終える（選びを捨てる）。 */
  exit(): void;
}

let opening = false;

/** 開く。onPick を渡すと、クリックでそのアイコンを選んで閉じる（渡さなければ管理だけ）。 */
export async function openLibrary(onPick?: LibraryPick, toast?: (m: string, k?: ToastKind) => void, opts: LibraryOptions = {}): Promise<void> {
  // 読み込み中にもう一度押されても、2つ開かないようにする
  if (opening || document.querySelector('.modal .library-grid')) return;
  opening = true;
  let data: { root: string; icons: LibraryIconDto[] };
  try {
    for (;;) {
      try {
        data = await invoke('library.list');
        break;
      } catch (e) {
        // 共有フォルダにつながらないときは、その場でやり直すか、保存先を選び直せるようにする
        const answer = await ask<'retry' | 'folder' | 'close'>(tr('アイコンライブラリを開けません'), (e as Error).message, [
          { value: 'retry', label: tr('再試行'), primary: true },
          { value: 'folder', label: tr('保存先を変更') },
          { value: 'close', label: tr('閉じる') },
        ]);
        if (answer === 'folder') {
          await chooseLibraryFolder().catch((err: Error) => toast?.(err.message, 'error'));
        } else if (answer !== 'retry') {
          opts.onClose?.(false);
          return;
        }
      }
    }
  } finally {
    opening = false;
  }
  let picked = false;
  /** 失敗したら知らせる（ホストの呼び出しは共有フォルダの権限などで失敗しうる）。 */
  const guard = async (p: () => Promise<void>) => {
    try {
      await p();
    } catch (e) {
      toast?.((e as Error).message, 'error');
    }
  };
  let tag = '';
  let favOnly = false;
  const search = h('input', { type: 'search', placeholder: tr('名前やタグで検索'), spellcheck: false });
  // 管理のために開いたときだけ：選んでまとめて変える（SPEC §29）。選ぶために開いたとき（onPick あり）は出さない
  let selecting: LibrarySelect | null = null;
  let selectLoading = false;
  let dialogClosed = false;
  const selectBtn = onPick ? null : h('button', { type: 'button', class: 'library-select-start', title: tr('アイコンを選んで、色をまとめてそろえます'), onclick: () => void startSelect() }, tr('選んでまとめて変える'));
  const tags = h('div', { class: 'segmented wrap library-filter' });
  const grid = h('div', { class: 'library-grid' });
  const status = h('div', { class: 'catalog-status' });
  // 空のときに検索欄・切り替え・空の格子を並べても意味がないので、代わりに次の一手を示す
  const emptyState = buildEmptyState(() => modal.close(), !!onPick, opts.onCreateIcon);
  const catalog = h('div', { class: 'catalog' }, h('div', { class: 'library-top' }, search, selectBtn), tags, grid, emptyState, status);

  const startSelect = async () => {
    if (selecting || selectLoading || !selectBtn) return;
    selectLoading = true;
    try {
      const m = await import('./libraryRecolor');
      if (dialogClosed) return;
      selecting = m.enterSelectMode({
        grid, root: catalog, status, trigger: selectBtn, toast,
        icons: () => data.icons,
        render: () => render(),
        reload: async () => {
          data = await invoke('library.list');
          render();
        },
        exited: () => {
          selecting = null;
          render();
          selectBtn.focus();
        },
      });
      render();
      grid.querySelector<HTMLElement>('.library-item')?.focus();
    } catch (e) {
      toast?.(tr('色の一括変更を読み込めませんでした：{message}', { message: (e as Error).message }), 'error');
    } finally {
      selectLoading = false;
    }
  };

  const allTags = () => [...new Set(data.icons.flatMap((i) => i.tags))].sort((a, b) => a.localeCompare(b));
  const renderTags = () =>
    tags.replaceChildren(
      h('button', { type: 'button', class: !tag && !favOnly ? 'active' : '', onclick: () => { tag = ''; favOnly = false; render(); } }, tr('すべて')),
      h('button', { type: 'button', class: favOnly ? 'active' : '', onclick: () => { favOnly = !favOnly; render(); } }, tr('お気に入り')),
      ...allTags().map((t) => h('button', { type: 'button', class: t === tag ? 'active' : '', onclick: () => { tag = tag === t ? '' : t; render(); } }, t)),
    );

  /**
   * 前回の保存が途中で止まったままのアイコンの、回復の方法を選ばせる（一覧を開いたときに自動で回復できなかったもの）。
   * 選んだあとの結果（何が残り、何が失われるか）を、選択肢の説明に書く。回復できたら true。
   */
  const recover = async (icon: LibraryIconDto): Promise<boolean> => {
    const state = await invoke('library.get', { id: icon.id });
    const sync = (now: NonNullable<typeof state>) => {
      icon.previousPreparing = false;
      icon.hasPrevious = now.hasPrevious;
      icon.png = now.png;
      icon.name = now.name;
      icon.tags = now.tags;
      icon.hasSource = now.source !== null;
      render();
    };
    // 開く前に状態が変わっていることがある。先に分けて知らせる（回復の選択肢は、回復待ちのままのときだけ）
    if (!state) {
      toast?.(tr('アイコン「{name}」が見つかりません', { name: icon.name }), 'error');
      // 一覧に出ていたアイコンはもう無い：一覧から外して描き直す
      const at = data.icons.findIndex((x) => x.id === icon.id);
      if (at >= 0) data.icons.splice(at, 1);
      render();
      return false;
    }
    if (state.busy) {
      toast?.(tr('「{name}」は、ほかで保存中です。少し待ってから、もう一度試してください。', { name: icon.name }), 'info');
      return false;
    }
    if (!state.pending) {
      toast?.(tr('「{name}」は回復されました。', { name: icon.name }), 'info');
      sync(state);
      return true;
    }
    const canRestore = state.canRestoreSaved === true;
    const how = canRestore
      ? await ask<'retry' | 'restoreSaved' | 'cancel'>(tr('前回の保存が途中で止まっています'),
        tr('「{name}」の前回の保存が途中で止まったままで、自動では回復できません。どれを選んでも、保存前の版は消えません。\n\n・回復を試みる：何も変えず、もう一度試します（ほかで保存中のときなど）。回復できないままのことがあります。\n・保存前の版に戻す：保存前の版を本体に戻します。今の中身は、前の版にはならず、別の場所に残ります（アイコンのフォルダの .previous\\.quarantine）。前の版は変わりません。\n\nどれでも抜けられないときの最後の手段は、アイコンの削除です（削除すると、本体・前の版・止まった保存の控えは消えますが、保存前の版と今の中身は、消す前に .previous\\.quarantine へ残ります）。', { name: icon.name }), [
          { value: 'retry', label: tr('回復を試みる'), primary: true },
          { value: 'restoreSaved', label: tr('保存前の版に戻す') },
          { value: 'cancel', label: tr('キャンセル') },
        ])
      : await ask<'retry' | 'cancel'>(tr('前回の保存が途中で止まっています'),
        tr('「{name}」の前回の保存が途中で止まっていて、自動では回復できません。次のフォルダを手で確認してください。\n\n{folder}\n\n・{id}.json・{id}.png・{id}.source：今のアイコン（本体）。\n・.previous\\{id}.*：前の版。\n・.previous\\.next\\：止まった保存の控え（退避と記録）。壊れていることがあります。\n・.previous\\.quarantine\\：残した版の控え。消さずに残してください。\n\n分からないときは、これらを別の場所へ写してから、アイコンを削除してください。削除は、本体・前の版・止まった保存の控えを消します（.quarantine は消えません）。', { name: icon.name, folder: state.folder ?? data.root, id: icon.id }), [
          { value: 'retry', label: tr('回復を試みる'), primary: true },
          { value: 'cancel', label: tr('閉じる') },
        ]);
    if (how !== 'retry' && how !== 'restoreSaved') return false;
    const res = await invoke('library.resolve', { id: icon.id, choice: how });
    if (res.reason === 'busy') {
      toast?.(tr('「{name}」は、ほかで保存中です。少し待ってから、もう一度試してください。', { name: icon.name }), 'info');
      return false;
    }
    if (!res.ok) {
      if (res.reason === 'quarantineFailed') {
        toast?.(tr('外す版を .previous\\.quarantine に残せませんでした。何も書き換えていません。次のフォルダの空きと権限を確かめてください：{folder}', { folder: state.folder ?? data.root }), 'error');
      } else if (res.reason === 'noExit') {
        // 出口が使えない状態に変わっていた：「別の方法」は無いので、手で確かめる案内にする
        toast?.(tr('自動では回復できません。フォルダを手で確認してください：{folder}', { folder: state.folder ?? data.root }), 'error');
      } else {
        toast?.(tr('まだ回復できませんでした。別の方法を選ぶか、アイコンを削除してください。'), 'error');
      }
      return false;
    }
    if (res.reason === 'alreadyResolved') toast?.(how === 'retry' ? tr('「{name}」は回復されました。', { name: icon.name }) : tr('「{name}」は、先に自動で回復されていました。選んだ操作は行っていません。', { name: icon.name }), 'info');
    const now = await invoke('library.get', { id: icon.id });
    if (now) sync(now);
    else render();
    return true;
  };

  const pick = (icon: LibraryIconDto) =>
    guard(async () => {
      if (!onPick) return;
      let detail = await invoke('library.get', { id: icon.id });
      if (!detail) return;
      if (detail.busy) {
        // ほかの人（または別の窓）が保存している最中。回復できないのではないので、少し待ってもらう
        toast?.(tr('「{name}」は、ほかで保存中です。少し待ってから、もう一度開いてください。', { name: detail.name }), 'info');
        return;
      }
      if (detail.pending) {
        if (!(await recover(icon))) return;
        detail = await invoke('library.get', { id: icon.id });
        if (!detail || detail.pending) return;
      }
      picked = true;
      modal.close();
      onPick(detail);
    });

  const edit = async (icon: LibraryIconDto) => {
    const name = h('input', { type: 'text', value: icon.name });
    const tagInput = h('input', { type: 'text', value: icon.tags.join(', '), placeholder: tr('カンマ区切り') });
    const m = openModal(tr('アイコンの情報'), h('div', { class: 'settings' }, h('label', null, tr('名前'), name), h('label', null, tr('タグ'), tagInput)), {
      footer: [
        h('button', { type: 'button', onclick: () => m.close() }, tr('キャンセル')),
        h('button', {
          type: 'button',
          class: 'primary',
          onclick: () =>
            void guard(async () => {
              await invoke('library.update', { id: icon.id, name: name.value, tags: tagInput.value.split(/[,、]/) });
              icon.name = name.value.trim() || icon.name;
              icon.tags = tagInput.value.split(/[,、]/).map((t) => t.trim()).filter(Boolean);
              m.close();
              render();
            }),
        }, tr('保存')),
      ],
    });
  };

  /** 上書きする前の版に戻す（今の版と入れ替わるので、もう一度押すと戻す前に戻る）。 */
  const restore = async (icon: LibraryIconDto) => {
    const r = await ask(tr('前の版に戻す'), tr('「{name}」を、上書きする前の版に戻します。今の版は「前の版」として残るので、もう一度押すと元に戻せます。共有フォルダの場合は、ほかの人のライブラリでも変わります。', { name: icon.name }), [
      { value: 'ok', label: tr('前の版に戻す'), primary: true },
      { value: 'cancel', label: tr('キャンセル') },
    ]);
    if (r !== 'ok') return;
    await guard(async () => {
      const now = await invoke('library.get', { id: icon.id });
      if (!now) {
        toast?.(tr('アイコン「{name}」が見つかりません', { name: icon.name }), 'error');
        return;
      }
      // 一覧を開いたあとに、ほかの人が変えていたら、知らせて確かめる（一覧の画像・名前・タグと、今のものを比べる。revision は、今のものを使う）
      if (now.png !== icon.png || now.name !== icon.name || now.tags.join('\n') !== icon.tags.join('\n')) {
        const again = await ask(tr('一覧を開いたあとに変更されています'), tr('「{name}」は、この一覧を開いたあとに、ほかで変更されました。それでも前の版に戻すと、今の版が前の版になります。', { name: icon.name }), [
          { value: 'ok', label: tr('前の版に戻す'), primary: true },
          { value: 'cancel', label: tr('キャンセル') },
        ]);
        if (again !== 'ok') return;
      }
      const res = await invoke('library.restorePrevious', { id: icon.id, revision: now.revision });
      if (!res.ok) {
        toast?.(res.reason === 'conflict' ? tr('ほかで先に変更されたため、戻せませんでした。一覧を開き直してください') : res.reason === 'notFound' ? tr('前の版は使えません（壊れている、または別のアイコンのものです）') : tr('前の版に戻せませんでした（書き込めない、または前の版がありません）'), 'error');
        if (res.reason === 'notFound') {
          // 一覧に出ていた［前の版に戻す］は、使えない前の版だった：取り直して、出さないようにする
          const fresh = await invoke('library.get', { id: icon.id });
          if (fresh) icon.hasPrevious = fresh.hasPrevious;
          render();
        }
        return;
      }
      // 戻した版の見た目・名前・タグを、一覧に反映する
      const back = await invoke('library.get', { id: icon.id });
      if (back) {
        icon.png = back.png;
        icon.name = back.name;
        icon.tags = back.tags;
        icon.hasSource = back.source !== null;
        icon.hasPrevious = back.hasPrevious;
      }
      render();
      toast?.(tr('「{name}」を前の版に戻しました', { name: icon.name }), 'success');
    });
  };

  const remove = async (icon: LibraryIconDto) => {
    const r = await ask(tr('アイコンを削除'), tr('ライブラリから「{name}」を削除します。共有フォルダの場合は、ほかの人のライブラリからも消えます。', { name: icon.name }) + (icon.previousPreparing ? '\n\n' + tr('このアイコンは、前回の保存が途中で止まっています。削除すると、本体・前の版・止まった保存の控え（退避）は消えます。保存前の版が確かめられるときは、消す前に .previous\\.quarantine へ残します（.quarantine にある控えは消えません）。\n退避先に残せないときは、削除は失敗します（何も消えません）。.previous\\.quarantine のあるフォルダの空きと権限を確かめてください。') : ''), [
      { value: 'ok', label: tr('削除する'), primary: true },
      { value: 'cancel', label: tr('キャンセル') },
    ]);
    if (r !== 'ok') return;
    await guard(async () => {
      await invoke('library.delete', { id: icon.id });
      adjustLibraryCount(-1);
      data.icons = data.icons.filter((i) => i !== icon);
      render();
    });
  };

  const render = () => {
    const empty = data.icons.length === 0;
    search.hidden = empty;
    if (selectBtn) selectBtn.hidden = empty || selecting !== null;
    tags.hidden = empty;
    grid.hidden = empty;
    emptyState.hidden = !empty;
    // 空のときは、高さを中身に合わせる
    catalog.closest('.modal')?.classList.toggle('fit', empty);
    renderTags();
    const q = search.value.trim();
    const list = data.icons
      .filter((i) => (!tag || i.tags.includes(tag)) && (!favOnly || i.favorite))
      .map((i) => ({ i, s: q ? Math.max(fuzzyScore(q, i.name), ...i.tags.map((t) => fuzzyScore(q, t)), fuzzyScore(q, i.id)) : 1 }))
      .filter((x) => x.s > 0)
      .sort((a, b) => Number(b.i.favorite) - Number(a.i.favorite) || b.s - a.s)
      .map((x) => x.i);
    grid.replaceChildren(
      ...list.map((icon) =>
        h(
          'div',
          {
            class: `library-item${onPick ? ' pickable' : ''}${selecting?.has(icon.id) ? ' library-picked' : ''}`,
            tabIndex: 0,
            title: [icon.name, icon.tags.join(', ')].filter(Boolean).join('\n'),
            dataset: { id: icon.id },
            // 選ぶモードでは、押しても開かず、選ぶ／外す
            ...(selecting ? { role: 'option', 'aria-selected': String(selecting.has(icon.id)) } : {}),
            onclick: (e: MouseEvent) => (selecting ? selecting.activate(icon, e) : void pick(icon)),
            onkeydown: (e: KeyboardEvent) => !e.isComposing && e.key === 'Enter' && e.target === e.currentTarget && (selecting ? selecting.activate(icon, e) : void pick(icon)),
          },
          selecting ? h('span', { class: 'library-check', 'aria-hidden': 'true' }) : null,
          h('img', { src: `data:image/png;base64,${icon.png}`, width: 32, height: 32, alt: '' }),
          h('span', { class: 'library-name' }, icon.name),
          icon.tags.length ? h('span', { class: 'library-tags' }, icon.tags.join(' ・ ')) : null,
          h(
            'span',
            { class: 'library-actions' },
            h('button', { type: 'button', class: `icon-button fav${icon.favorite ? ' on' : ''}`, title: tr('お気に入り'), onclick: (e: MouseEvent) => { e.stopPropagation(); void guard(async () => { icon.favorite = await invoke('library.toggleFavorite', { id: icon.id }); render(); }); } }, svg(uiIcons.star)),
            h('button', { type: 'button', class: 'icon-button', title: tr('名前とタグ'), onclick: (e: MouseEvent) => { e.stopPropagation(); void edit(icon); } }, svg(uiIcons.format)),
            icon.previousPreparing ? h('button', { type: 'button', class: 'icon-button recover', title: tr('前回の保存が途中で止まっています。前の版は準備中です。回復の方法を選びます'), 'aria-label': tr('前回の保存が途中で止まっています。前の版は準備中です。回復の方法を選びます'), onclick: (e: MouseEvent) => { e.stopPropagation(); void guard(async () => { await recover(icon); }); } }, svg(uiIcons.undo)) : icon.hasPrevious ? h('button', { type: 'button', class: 'icon-button restore', title: tr('前の版に戻す'), 'aria-label': tr('前の版に戻す'), onclick: (e: MouseEvent) => { e.stopPropagation(); void restore(icon); } }, svg(uiIcons.undo)) : null,
            h('button', { type: 'button', class: 'icon-button', title: tr('削除'), onclick: (e: MouseEvent) => { e.stopPropagation(); void remove(icon); } }, svg(uiIcons.trash)),
          ),
        ),
      ),
    );
    // 選ぶモード：見えていないものの選びは捨てる（件数と、変える対象を、見えているものと一致させる）
    selecting?.rendered(list);
    status.textContent = empty ? tr('場所：{root}', { root: data.root }) : tr('{shown} / {total} 件 ・ 場所：{root}', { shown: list.length, total: data.icons.length, root: data.root });
  };

  search.addEventListener('input', debounce(render, 120));
  search.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      grid.querySelector<HTMLElement>('.library-item')?.focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // 選ぶモードでは、Enter で先頭のものを選んでしまわない
      if (!selecting) grid.querySelector<HTMLElement>('.library-item')?.click();
    }
  });
  // 格子の中は矢印キーで移る（1行の個数は、上端の位置が同じものを数える）
  grid.addEventListener('keydown', (e) => {
    const items = Array.from(grid.querySelectorAll<HTMLElement>('.library-item'));
    const idx = items.indexOf(e.target as HTMLElement);
    if (idx < 0) return;
    const top = items[0]!.offsetTop;
    const cols = Math.max(1, items.findIndex((x) => x.offsetTop !== top) < 0 ? items.length : items.findIndex((x) => x.offsetTop !== top));
    const delta = ({ ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols } as Record<string, number>)[e.key];
    if (delta === undefined) return;
    e.preventDefault();
    const next = idx + delta;
    if (next < 0) search.focus();
    else items[Math.min(next, items.length - 1)]?.focus();
  });
  // 空かどうかで検索欄を隠すので、先に描いてから開く（開いた時点のフォーカス先を正しく決めるため）
  render();
  const modal = openModal(onPick ? tr('ライブラリからアイコンを選ぶ') : tr('アイコンライブラリ'), catalog, {
    wide: true,
    fitContent: data.icons.length === 0,
    // 選ぶモードの間の Esc は、選ぶモードを終えるだけ（ライブラリは閉じない）
    onEscape: () => {
      if (!selecting) return false;
      selecting.exit();
      return true;
    },
    onClose: () => {
      dialogClosed = true;
      opts.onClose?.(picked);
    },
  });
  if (!search.hidden) search.focus();
}

/**
 * ライブラリが空のときの案内。アイコンを作る入口をここに置く（作ったあと「ライブラリにも保存」で入る）。
 * 要素を選んでいないとアイコンエディタの対象がないので、無効にして理由を添える。
 * 選ぶ目的で開いた場合（onPick あり）は、作る入口を出さず説明だけにする。
 */
export function buildEmptyState(closeLibrary: () => void, picking: boolean, onCreateIcon?: (target: Path) => void): HTMLElement {
  // タブ・グループなど、アイコンを持てない要素を選んでいるときも、押して断られるのではなく、先に押せない理由を見せる（総点検 C-7）
  const store = app.store;
  const sel = store?.selection && iconTargetPath(store.doc, store.selection) ? store.selection : null;
  const reason = tr('先にキャンバスかツリーで、アイコンを付けるボタンなどを選んでください');
  const box = h('div', { class: 'library-empty' },
    h('p', { class: 'library-empty-title' }, tr('ライブラリは空です')),
    h('p', { class: 'muted' }, tr('アイコンエディタで作ったアイコンを「ライブラリにも保存」すると、ここに並び、ほかのブックでも使えます。')));
  if (!picking) {
    box.append(h('button', {
      type: 'button',
      class: 'primary',
      disabled: !sel,
      title: sel ? null : reason,
      onclick: () => {
        closeLibrary();
        if (sel) onCreateIcon?.(sel);
      },
    }, tr('アイコンを作る…')));
    if (!sel) box.append(h('p', { class: 'muted library-empty-reason' }, reason));
  }
  return box;
}

/** ライブラリのアイコンを、画像として使える形にする。 */
export function detailToBlobs(d: LibraryIconDetail): { png: string; source: Blob | null } {
  const toBlob = (b64: string, type: string) => new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type });
  return {
    png: `data:image/png;base64,${d.png}`,
    source: d.source ? toBlob(d.source, d.sourceContentType ?? 'application/octet-stream') : null,
  };
}
