// ペイント画面のスタンプに使う絵を、アイコン集かライブラリから選ぶ（動的 import の塊。SPEC §28.2）。
// アイコンエディタ・ブックの埋め込み画像の編集のどちらから開いたペイント画面でも使えるよう、ペイント画面の側が動的 import する
// （起動時に読む塊に、スタンプの選び方を増やさないため。libraryDialog は起動時の塊にあるので、ここは静的に import してよい）。

import { notify } from '../clipboard';
import { openLibrary } from '../dialogs/libraryDialog';
import { t } from '../i18n';
import type { StampPick } from './paint/stampSource';

function dataUrlToBlob(url: string): Blob {
  const [head, body = ''] = url.split(',');
  const bin = atob(body);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: /^data:([^;,]+)/.exec(head ?? '')?.[1] ?? 'image/png' });
}

/**
 * アイコン集（色・線／塗りは選ぶ画面のもの）かライブラリのアイコンを選ぶ。選んだら絵の元を返し、取り消したら null。
 * 開けなかったとき（読み込みの失敗）は、知らせて null。
 */
export function pickStamp(source: 'icons' | 'library'): Promise<StampPick | null> {
  return new Promise((resolve) => {
    // 同じ選ぶ画面がすでに開いている（下に残っている）と、開く関数は何もせず、結果も返さない（選ぶ待ちが終わらなくなる）。先に断る
    if (document.querySelector(source === 'icons' ? '.fluent-picker' : '.library-grid')) {
      notify({ kind: 'warning', message: source === 'icons' ? t('アイコン集はすでに開いています。先にそちらを閉じてください') : t('ライブラリはすでに開いています。先にそちらを閉じてください') });
      resolve(null);
      return;
    }
    let done = false;
    const finish = (v: StampPick | null) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    if (source === 'icons') {
      import('../fluent/fluentDialog')
        .then((m) => m.openFluentPicker((p) => finish({ blob: p.blob, name: p.name, source: 'icons' }), { onClose: (picked) => { if (!picked) finish(null); }, note: t('「置く」を押すと、ペイント画面にスタンプとして置きます。色と、線／塗りは、ここで決めたものになります。'), useLabel: t('置く') }))
        .catch((e: unknown) => {
          notify({ kind: 'error', message: t('アイコン集を読み込めませんでした：{message}', { message: e instanceof Error ? e.message : String(e) }) });
          finish(null);
        });
      return;
    }
    void openLibrary(
      // ライブラリの png は、base64 の文字列（data URL ではない）
      (d) => finish({ blob: dataUrlToBlob(`data:image/png;base64,${d.png}`), name: d.name, source: 'library' }),
      (m, k) => notify({ kind: k ?? 'info', message: m }),
      { onClose: (picked) => { if (!picked) finish(null); } },
    ).catch(() => finish(null));
  });
}
