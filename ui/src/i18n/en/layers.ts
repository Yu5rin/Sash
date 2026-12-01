// 英語の辞書（0.6.0：レイヤーの保存形式の知らせ。SPEC §31）。元画像を読み書きする塊（paintSource.ts）を読み込むときに足す（起動時の辞書を増やさないため）。

export const en: Readonly<Record<string, string>> = {
  'レイヤーの情報が絵と合わないため、1 枚の絵として開きます': 'The layer information does not match the picture, so it is opened as a single picture.',
  'このレイヤー情報は新しい版の Sash で作られたため、この版では使えません。1 枚の絵として開きます（元の情報は残します）': 'This layer information was made by a newer version of Sash and cannot be used in this version. It is opened as a single picture (the original information is kept).',
  'この絵のレイヤー情報は新しい版の Sash で作られたため、この版では扱えません。1 枚の絵として開き、［完了］で絵が変わると、レイヤー情報は残りません（変えなければ残ります）': 'The layer information of this picture was made by a newer version of Sash and cannot be used in this version. It is opened as a single picture; if the picture changes when you click Done, the layer information is not kept (if it does not change, it is kept).',
  'レイヤーの情報を書き込めなかったため、1 枚の絵として保存しました（見た目は同じです）': 'The layer information could not be written, so the picture was saved as a single picture (it looks the same).',
  '絵を変えたため、レイヤーの情報は残りませんでした（1 枚の絵になりました）': 'The picture was changed, so the layer information was not kept (it is now a single picture).',
  '新しい版の Sash で作られたレイヤー情報は、この版で作ったレイヤーに置き換わりました（元の情報は残りません）': 'The layer information made by a newer version of Sash was replaced by layers made in this version (the original information is not kept).',
};
