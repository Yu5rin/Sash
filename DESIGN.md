---
name: Sash
description: Excel の隣で使う、リボンづくりの工房。
colors:
  bg: "#f5f5f5"
  surface: "#ffffff"
  surface-2: "#fafafa"
  surface-3: "#ebebeb"
  border: "#e0e0e0"
  stroke-control: "#d1d1d1"
  stroke-input-bottom: "#616161"
  border-strong: "#8a8a8a"
  text: "#1f1f1f"
  text-subtle: "#5c5c5c"
  text-disabled: "#a0a0a0"
  excel-green: "#185c37"
  accent-hover: "#0f4a2b"
  accent-soft: "#e6f2eb"
  on-accent: "#ffffff"
  select: "#0f6cbd"
  sel-bg: "#ebf3fc"
  hover-bg: "#f0f0f0"
  pressed-bg: "#e0e0e0"
  error: "#c42b1c"
  warning: "#9d5d00"
  info: "#0f6cbd"
  success: "#107c10"
typography:
  title:
    fontFamily: "Segoe UI Variable Text, Segoe UI, Yu Gothic UI, Meiryo UI, system-ui, sans-serif"
    fontSize: "24px"
    fontWeight: 600
    lineHeight: 1.4
  body:
    fontFamily: "Segoe UI Variable Text, Segoe UI, Yu Gothic UI, Meiryo UI, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.4
  label:
    fontFamily: "Segoe UI Variable Text, Segoe UI, Yu Gothic UI, Meiryo UI, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 600
    lineHeight: 1.4
  mono:
    fontFamily: "Cascadia Mono, Consolas, BIZ UDGothic, monospace"
    fontSize: "11px"
    fontWeight: 400
    lineHeight: 1.4
rounded:
  xs: "2px"
  sm: "4px"
  md: "6px"
  lg: "8px"
  pill: "999px"
spacing:
  sp-1: "4px"
  sp-2: "8px"
  sp-3: "12px"
  sp-4: "16px"
  sp-5: "24px"
  sp-6: "32px"
components:
  button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "28px"
  button-hover:
    backgroundColor: "{colors.hover-bg}"
  button-primary:
    backgroundColor: "{colors.excel-green}"
    textColor: "{colors.on-accent}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "28px"
  button-primary-hover:
    backgroundColor: "{colors.accent-hover}"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    padding: "2px 8px"
    height: "28px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
  tag:
    backgroundColor: "{colors.accent-soft}"
    textColor: "{colors.text}"
    rounded: "{rounded.pill}"
    padding: "0 6px"
---

# Design System: Sash

## Overview

**Creative North Star: "Excel の隣の工房"**

Sash は Excel と並べて使う作業台です。画面は Microsoft 365 と地続きの落ち着いた姿にし、利用者が道具を覚え直さなくて済むようにします。主役はキャンバスのリボンのプレビューで、周りの枠（ツリー、インスペクタ、XML）は静かに支えます。緑は Excel を再現するところと、反映・保存・挿入の主ボタンにだけ使います。

**Key Characteristics:**
- 情報量は多いが、行と見出しの高さがそろっている（行 24px、操作部品 28px）。
- ライトとダークを同じ役割のトークンで描く。
- 状態は色だけに頼らず、枠・太さ・線でも示す。

## Colors

無彩色の面と線の上に、Excel の緑と選択の青を役割で分けて置きます。値の正本は `ui/src/styles.css` の `:root` です。上の値はライトのもので、ダークは同じ名前の別の値です。

### Primary
- **Excel の緑** (`excel-green`、ダーク #4fb07a)：反映・保存・挿入の主ボタンと、Excel の再現の中のタブの下線。

### Secondary
- **選択の青** (`select`、ダーク #479ef5)：選択、フォーカス、切り替えの「入」、下部タブの下線、リンク。

### Neutral
- **面**：`bg`（窓の地）、`surface`（ペインとダイアログ）、`surface-2`・`surface-3`（沈んだ面と押下）。
- **線**：`border`（区切りと枠）、`stroke-control`（操作部品の周り）、`stroke-input-bottom`（入力欄の下線）、`border-strong`（3:1 が要る枠）。
- **文字**：`text`、`text-subtle`（補足）、`text-disabled`。

### Status
`error`・`warning`・`info`・`success` は、それぞれ地・枠・文字の組（`--<状態>-bg`・`-border`・`-text`）で使います。

### Named Rules
**The 緑は本物だけ Rule.** 緑は Excel の再現と主ボタンだけに使う。切り替えの「入」や装飾には使わない。
**The 役割トークン Rule.** 色は役割のトークンで指定し、部品に直接の値を書かない。`color-mix()` は使わない（Chromium 109 で無効になる）。

## Typography

本文は Segoe UI 系、日本語は Yu Gothic UI・Meiryo UI が受け持ちます。コードとタグ名は等幅です。

### Hierarchy
- **Title**（600、24px）：ホームの見出し。
- **見出し**（600、16px）：ダイアログの題。
- **Body**（400、13px、行の高さ 1.4。2 行以上の説明は 1.6）：本文。
- **Label**（600、12px）：ペインと節の見出し。
- **Mono**（11px）：タグ名。これより小さい文字は使わない。

### Named Rules
**The 二つの太さ Rule.** 太さは 400 と 600 だけ。

## Layout

画面はタイトル（36px）、ツールバー（40px）、左（248px）・中央（320px 以上）・右（300px）、下部（140px）の格子です。ペインは境目をドラッグして広げ、畳むと細い帯になります。間隔は 4・8・12・16・24・32px の段だけを使います。高さは 24（詰めた表示）・28（既定）・32（大）・40px（ホームの主ボタン）です。1366×700 で日本語と英語の両方が収まるかを確かめます。

## Elevation & Depth

**現状（実装済み）**：面の濃淡と 1px の線で分け、影は重なるもの（メニュー、通知、ダイアログ）にだけ付けます。

**これからの方針（未実装）**：もう少し立体的にします。ペインやカードにも控えめな影を付け、階層を読み取りやすくします。影を足しても 1px の線は残します。ダークでは影が見えにくく、Windows のコントラストテーマでは影が消えるためです。

### Shadow Vocabulary
- **menu** (`0 4px 8px var(--shadow-color), 0 0 2px var(--shadow-color-soft)`)：メニュー。
- **toast** (`0 8px 16px var(--shadow-color), 0 0 2px var(--shadow-color-soft)`)：通知。
- **modal** (`0 32px 64px var(--shadow-color-strong), 0 0 8px var(--shadow-color-edge)`)：ダイアログ。

### Named Rules
**The 影だけに頼らない Rule.** 重なる面と区切りには、影があっても線を付ける。

## Shapes

操作部品と行は 4px、メニュー・通知・カード・ダイアログは 8px、件数やファイル名の印は丸薬形にします。2px はキー表示、6px はリボンの再現の中だけに使います。

## Components

### Buttons
静かで小さく、押せることが分かる形です。既定は白地に 1px の枠（28px、角丸 4px）。乗せると `hover-bg`、押すと `pressed-bg`、無効は `text-disabled`。主ボタンは緑地に白の 600。危険な操作は文字と枠を error の色にします。キーボード操作のときだけ 2px の青い輪を出します。

### Inputs
下の線が濃い入力欄です。フォーカスは輪ではなく、下の線を 2px の青にします。誤りは枠を error にし、下に 12px の文で理由を書きます。

### Segmented
外枠と区切りが 3:1 以上の切り替えです。「入」は `sel-bg` に 600 の文字で示します。

### Lists / Tree
行は 24px。乗せると `hover-bg`、選択は `sel-bg` と全周 1px の青い枠（キャンバスでは 2px の枠）です。

### Cards / Containers
`surface` に 1px の線、角丸 8px。空の状態は、太字の一言と、次にできる操作を添えます。

### Toasts
左に 4px の状態色の線とアイコン。右下に出し、ダイアログを開いている間は右上に出します。

## Do's and Don'ts

### Do:
- **Do** 色・間隔・高さ・角丸は `styles.css` のトークンを使う。
- **Do** 文字と背景はライトとダークの両方で WCAG AA 相当を満たす。
- **Do** `forced-colors` では選択を `Highlight` の枠で示し、重なる面に `CanvasText` の枠を残す。
- **Do** `prefers-reduced-motion` では通知とペインの動きを止める。

### Don't:
- **Don't** 緑を装飾や「入」の状態に使う。
- **Don't** 400 と 600 以外の太さ、11px 未満の文字を使う。
- **Don't** `color-mix()` など、Chromium 109 で下げられない CSS を使う。
- **Don't** 影だけ、色だけで区切りや状態を示す。
