// ライブラリの色の一括変更で、一度に変えられる件数の上限（SPEC §29）。選ぶモード（軽い塊）と、焼き直し（recolor.ts）の両方が使うので、
// ここに分けた（選ぶモードのために、焼き直しの部品を読み込まないため）。

/** 一度に変えられる件数の上限（共有フォルダへの書き込みと、画面の重さのため）。 */
export const RECOLOR_LIMIT = 200;

/** 選んだ件数が上限を超えているか（超えたら、黙って切り捨てず、「200 件までにしてください」と出して進ませない）。 */
export function overLimit(count: number): boolean {
  return count > RECOLOR_LIMIT;
}
