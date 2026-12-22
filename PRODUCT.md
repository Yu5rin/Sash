# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Excel のマクロブック・アドインにカスタムリボンを作る VBA 利用者。作者と社内の利用者に加え、GitHub からダウンロードする一般の利用者も同じ重みで扱う（社内の事情や前提知識を当てにしない）。

利用者は、リボンの XML を手で書かずにボタンを並べ、アイコンを用意し、VBA のコールバックと食い違いなく Excel に反映したい。

## Product Purpose

Sash は、xlsm / xlam（ほかに xltm / xlsb）のカスタムリボン（customUI）を、見たまま組み立てて直せる Windows のデスクトップツール。解決する手間は3つ。XML を手で書くしかなく構造が見えないこと、反映のたびに Excel を閉じて開き直すこと、XML と VBA の不整合やアイコンの用意に気づきにくいこと。

## Positioning

VBA 向けのリボンを、ビジュアル編集・Excel へのワンクリック反映・アイコン作成まで1つでできる単一の exe。既存のツールは XML のテキスト編集か、VSTO 専用。

## Operating Context

- Excel で開発中のブックを対象に、キャンバス・ツリー・XML エディタを行き来して編集し、F5 で反映する。
- 社内のネットワーク（プロキシ、インターネットに出られない PC）や、共有フォルダでのアイコンの共有がある。
- 配布は self-contained の単一 exe（インストーラーなし）。画面は WinForms の中の WebView2。

## Capabilities and Constraints

- 機能の一覧と仕様は `README.md` と `docs/SPEC.md`。
- 対象は Windows 10 / 11（64bit）。Excel 連携には Excel 2016 以降か Microsoft 365 が必要。
- UI は日本語と英語を切り替えられる。
- WebView2 の下限は Chromium 109（仕様書 §3）。`color-mix()` など下げられない CSS は使わない。
- AI 連携は対象外。
- Windows 実機での動作確認には、まだ行っていないものがある。

## Brand Commitments

- 名前は Sash。
- リボンのプレビューは、本物の Excel に近い見え方を保つ。

## Evidence on Hand

- 同梱のアイコン集（Fluent UI System Icons・Tabler Icons・Lucide と Sash のオリジナル、約 8,300 種）。
- 利用者の声・利用数・事例は手元にない。作らないこと。

## Product Principles

- XML を知らなくても使える。知っている人は直接直せる。
- 利用者の編集とファイルを失わせない（退避・上書きの防止・元に戻す）。
- できなかったことを、できたと言わない。
- プレビューは、Excel で実際に見えるものに寄せる。

## Accessibility & Inclusion

- 必須：文字と背景のコントラストは WCAG AA 相当。ライトとダークの両方で満たす。
- 必須：Windows のハイコントラスト表示に対応する（WebView2 での見え方は実機で未確認。仕様書の確認項目）。
- 既存の水準として、キーボードでの操作がある（仕様書のペイント・レイヤーなどの記述）。
