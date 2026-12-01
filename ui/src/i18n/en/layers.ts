// 英語の辞書（0.5.4：レイヤーの保存形式の知らせ。SPEC §30）。元画像を読み書きする塊（paintSource.ts）を読み込むときに足す（起動時の辞書を増やさないため）。

export const en: Readonly<Record<string, string>> = {
  'レイヤーの情報が絵と合わないため、1 枚の絵として開きます': 'The layer information does not match the picture, so it is opened as a single picture.',
  'このレイヤー情報は新しい版の Sash で作られたため、この版では使えません。1 枚の絵として開きます（元の情報は残します）': 'This layer information was made by a newer version of Sash and cannot be used in this version. It is opened as a single picture (the original information is kept).',
  'この絵にはレイヤーがありますが、いまのペイント画面では扱えません。［完了］で絵が変わると、1 枚の絵になります（変えなければ、レイヤーは残ります）': 'This picture has layers, but this paint screen cannot handle them. If the picture changes when you click Done, it becomes a single picture (if it does not change, the layers are kept).',
  '絵を変えたため、レイヤーの情報は残りませんでした（1 枚の絵になりました）': 'The picture was changed, so the layer information was not kept (it is now a single picture).',
};
