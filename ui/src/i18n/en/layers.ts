// 英語の辞書（0.5.4：レイヤーの保存形式の知らせ。SPEC §30）。元画像を読み書きする塊（paintSource.ts）を読み込むときに足す（起動時の辞書を増やさないため）。

export const en: Readonly<Record<string, string>> = {
  'レイヤーの情報が絵と合わないため、1 枚の絵として開きます': 'The layer information does not match the picture, so it is opened as a single picture.',
  'この絵にはレイヤーがありますが、いまのペイント画面では扱えません。［完了］すると、1 枚の絵になります': 'This picture has layers, but this paint screen cannot handle them. Clicking Done turns it into a single picture.',
};
