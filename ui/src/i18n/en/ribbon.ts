// 英語の辞書（0.5.0：リボンでの見え方。SPEC §26.4）。リボンの見え方の画面を開くときに読み込んで足す（起動時の読み込みを増やさない）。

export const en: Readonly<Record<string, string>> = {
  'リボンで確かめる：{name}': 'Check on the ribbon: {name}',
  'リボンのテーマ': 'Ribbon theme',
  '白': 'White',
  'カラフル': 'Colorful',
  '濃い灰色': 'Dark gray',
  '並べる': 'Side by side',
  'このテーマでは、背景に沈んで見えにくくなります': 'In this theme the icon blends into the background and is hard to see.',
  '背景に沈む': 'Blends in',
  '大きいボタン、{px} ピクセル（{scale}%）、{theme}のテーマ': 'Large button, {px} pixels ({scale}%), {theme} theme',
  '小さいボタン、{px} ピクセル（{scale}%）、{theme}のテーマ': 'Small button, {px} pixels ({scale}%), {theme} theme',
  '実寸：この画面の拡大率（{dpr}）のまま、画素の数を合わせて並べています。16 ピクセルは 16 画素、125% では 20 画素、150% では 24 画素です（大きいボタンは 32・40・48 画素）': 'Actual size: icons are drawn at the real number of device pixels, regardless of this screen\'s scale ({dpr}). 16 px is 16 pixels, 20 at 125%, 24 at 150% (large buttons: 32, 40, 48).',
  '色と、125%・150% での縮め方は、Excel の実物に近い見た目です。実機の Excel とは少し違うことがあるので、最後は［ファイルに書き込む］のあとの Excel で確かめてください。': 'The colors and the scaling at 125% / 150% approximate real Excel. They can differ slightly, so check the final result in Excel after writing the file.',
  'アイコンエディタの余白・角丸・バッジはかかっていません（描いた絵そのものです）': 'The padding, rounding and badge from the icon editor are not applied (this is the drawn picture itself).',
};
