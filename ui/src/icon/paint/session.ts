// ペイントの操作の状態（ツール・色・履歴・ポインタとキーの処理）。DOM に触らないので、疑似のポインタの並びで試せる。
// 座標は絵の上の整数の画素（外の点も来る）。ポインタの位置からの換算は view.ts が行う。

import { t } from '../../i18n';
import type { ColorOp, PixelOp } from './adjust';
import { TRANSPARENT, rgbaToHex, sameRgba, type Rgba } from './color';
import { createDoc, flatten, layerList, link, mapAllPixels, restoreDoc, sameSnapshot, snapshotBytes, snapshotDoc, target, type CanvasSize, type DocSnapshot, type PaintDoc } from './doc';
import { floodFillSeeds, regionMask } from './fill';
import { gradientCoverage, renderGradient, type GradientEnd, type GradientKind } from './gradient';
import { History, type HistoryEntry } from './history';
import { blankLayer, duplicateLayer, ensureLayers, freeLayerName, insertLayer, isBlank, layerCount, mergeAll, mergeDown, moveLayer, removeLayer, type LayerRefusal } from './layerOps';
import { cleanLayerName, type ChunkLayers } from './layerChunk';
import { compositeLayers, MAX_LAYERS, type Layer } from './layers';
import type { EffectLayerMaker } from './effects';
import { centerAxis, clampAxis, mirrorCoverage, mirrorPoints, nextMirrorMode, type MirrorAxis, type MirrorMode } from './mirror';
import { normStabilizer, Stabilizer, type StabilizerLevel } from './stabilizer';
import { blendOver, clonePixels, createPixels, equalPixels, getPixel, setPixel, type Pixels } from './pixels';
import { brushOffsets, type Brush } from './raster';
import {
  applyColorOp, applyEffectOp, combineMask, copySelection, deleteSelection, deselect, dropFloating, inSelection, invertSelection, liftSelection, maskEllipse, maskPolygon, maskRect,
  maskBounds, pasteAsFloating, placeMask, previewColorOp, previewEffectOp, sampleDoc, selectAll, setFloatingPos, transformContent, type SelectMode, type TransformKind,
} from './selection';
import {
  brushFootprint, constrainLine, normSmooth, type SmoothLevel, constrainSquare, ellipseCoverage, lineCoverage, newCoverage, rectCoverage, renderCoverage, strokeBrushLine, strokePencilLine, type Coverage, type ShapeFill,
} from './stroke';
import {
  applyPlaced, applyPlacedSplit, clampStampSize, clampTextPx, defaultStampParams, defaultTextPx, hasInk, hitPlaced, angleFromPointer, normAngle, placedIsEmpty, placedOutside, resizeKeepCenter,
  sizeFromPointer, TEXT_MAX_LENGTH, WHITE, type GlyphMaker, type Placed, type StampParams,
} from './placed';
import { maxSize, stepPreset, type SizeKind } from './sizes';
import { moveBox, resizeSquare, trimPlan, type ResizeMode } from './transform';

export type ToolId = 'pencil' | 'brush' | 'eraser' | 'fill' | 'gradient' | 'picker' | 'line' | 'rect' | 'ellipse' | 'select' | 'ellipseSelect' | 'lasso' | 'wand' | 'stamp' | 'text';
/** ツールの並び（描く・図形・選択の順）。 */
export const TOOL_IDS: readonly ToolId[] = ['pencil', 'brush', 'eraser', 'fill', 'gradient', 'picker', 'line', 'rect', 'ellipse', 'select', 'ellipseSelect', 'lasso', 'wand', 'stamp', 'text'];

/** 選択を作るツール（持ち上げて動かせるものと、自動選択）。 */
const MARQUEE_TOOLS: readonly ToolId[] = ['select', 'ellipseSelect', 'lasso'];
const SELECT_TOOLS: readonly ToolId[] = [...MARQUEE_TOOLS, 'wand'];
const SHAPE_TOOLS: readonly ToolId[] = ['line', 'rect', 'ellipse'];

export interface ToolSettings {
  /** 鉛筆・消しゴムの筆先の太さ（1〜8）。 */
  size: number;
  /** 鉛筆・消しゴムの筆先を丸くするか。 */
  round: boolean;
  /** 塗りつぶし・自動選択の許容差（0〜100）。 */
  tolerance: number;
  /** 塗りつぶし・自動選択を、つながった所だけにするか（false は全体）。 */
  contiguous: boolean;
  /** ブラシの太さ（1〜16）。 */
  brushSize: number;
  /** ブラシの硬さ（0〜100）。 */
  hardness: number;
  /** 不透明度（0〜100）。鉛筆・ブラシ・消しゴム・図形・塗りつぶしに効く。 */
  opacity: number;
  /** ブラシ・直線・四角形・楕円のなめらかさ（0＝なし／1＝弱／2＝中／3＝強）。既定は 0（ドット絵ではくっきりが大事なため）。 */
  smooth: SmoothLevel;
  /** 透明部分を守る（塗り絵）。鉛筆・ブラシ・直線・四角形・楕円・塗りつぶしが、アルファ 0 の画素に色をつけない。消しゴムは影響されない。 */
  lockAlpha: boolean;
  /** 鉛筆・ブラシ・消しゴムの手ぶれ補正（0＝なし／1＝弱／2＝中／3＝強）。既定は 0。なめらか（縁のぼやけ）とは別の設定（SPEC §26.3）。 */
  stabilizer: StabilizerLevel;
  /** グラデーションの種類（線形／円形）。 */
  gradientKind: GradientKind;
  /** グラデーションの終わりの色（背景色／前景色のまま透明）。背景色が既定で透明なので、既定はどちらでも「透明へ」になる。 */
  gradientEnd: GradientEnd;
  /** グラデーションをディザ（4×4 の Bayer。2 色だけ）にするか。16px などで段が目立つとき向き。 */
  gradientDither: boolean;
  /** 図形の線の太さ（1〜8）。 */
  shapeWidth: number;
  /** 図形の塗り：線だけ／塗りだけ／両方。 */
  shapeFill: ShapeFill;
}

export interface PointerInfo {
  x: number;
  y: number;
  /** 0＝左（前景色）、2＝右（背景色）。 */
  button: 0 | 2;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
  /** ペンの消しゴム側。 */
  eraser?: boolean;
  /** 切り捨てる前の小数の座標（画素の単位。手ぶれ補正に使う）。キーボードのカーソルなど、正確な点には付かない。 */
  fx?: number;
  fy?: number;
  /** つまみの当たりの半径（キャンバスの画素の単位）。画面の拡大率に合わせて画面の側が決める（置いているもののつまみを押せる大きさにするため）。 */
  hr?: number;
}

export interface KeyInfo {
  key: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  /** キーを押し続けて繰り返し届いたもの。 */
  repeat?: boolean;
}

export const DEFAULT_PRIMARY: Readonly<Rgba> = Object.freeze({ r: 0x42, g: 0x42, b: 0x42, a: 255 });

type Drag =
  | { kind: 'stroke'; tool: 'pencil' | 'brush' | 'eraser'; color: Rgba; cov: Coverage; base: Pixels; last: { x: number; y: number }; label: string; stab: Stabilizer | null }
  | { kind: 'shape'; tool: 'line' | 'rect' | 'ellipse'; button: 0 | 2; ax: number; ay: number; base: Pixels; end: { x: number; y: number }; label: string }
  | { kind: 'gradient'; button: 0 | 2; ax: number; ay: number; base: Pixels; end: { x: number; y: number }; guide: { a: { x: number; y: number }; b: { x: number; y: number } } | null }
  | { kind: 'pick'; which: 'primary' | 'secondary' }
  | { kind: 'sel'; tool: 'select' | 'ellipseSelect' | 'lasso'; ax: number; ay: number; moved: boolean; mode: SelectMode; baseMask: Uint8Array | null; points: [number, number][] }
  | { kind: 'move'; sx: number; sy: number; ox: number; oy: number; duplicate: boolean }
  | { kind: 'placed'; mode: 'move' | 'scale' | 'rotate'; sx: number; sy: number; orig: StampParams | null; ox: number; oy: number; shift: boolean };

/** 文字の入力の既定（次に置く文字に使う。置いている文字を直すと、これも変わる）。 */
export interface TextStyle {
  font: string;
  px: number;
  bold: boolean;
  outlineWidth: 0 | 1 | 2;
  outlineColor: Rgba;
  gap: 0 | 1;
}

/** 置いている文字を直す内容（渡した項目だけ変わる）。 */
export interface TextPatch {
  text?: string;
  font?: string;
  px?: number;
  bold?: boolean;
  color?: Rgba;
  outlineWidth?: 0 | 1 | 2;
  outlineColor?: Rgba;
  gap?: 0 | 1;
}

export interface SessionOptions {
  /** 時刻（矢印キーの連続した移動を 1 手にまとめる判定に使う。テストで差し替える）。 */
  now?: () => number;
  /** 開くときのレイヤー（元画像のチャンクを読んだもの。pixels は使わず、これを下から重ねた絵から始める）。 */
  layers?: ChunkLayers;
}

/** レイヤーの構造（画素・名前・表示・不透明度・レシピ。作業中の番号は含まない）が同じか。「変わったか」の判定に使う。 */
function sameStructure(a: readonly Pick<Layer, 'name' | 'visible' | 'opacity' | 'recipe' | 'pixels'>[], b: readonly Pick<Layer, 'name' | 'visible' | 'opacity' | 'recipe' | 'pixels'>[]): boolean {
  return a.length === b.length && a.every((l, i) => {
    const m = b[i]!;
    return l.name === m.name && l.visible === m.visible && l.opacity === m.opacity && JSON.stringify(l.recipe) === JSON.stringify(m.recipe) && equalPixels(l.pixels, m.pixels);
  });
}

/** 矢印キーの連続した移動を 1 手にまとめる間隔（ミリ秒）。 */
const ARROW_MERGE_MS = 500;

/** レイヤーのない 1 枚の絵を、初めてレイヤーにするときの id（`layerList` の仮の id と同じ。通し番号は 1 から）。操作を id で追うために、そろえる。 */
const IMPLICIT_LAYER_ID = 0;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export class PaintSession {
  readonly doc: PaintDoc;
  readonly history = new History<DocSnapshot>(snapshotBytes);
  tool: ToolId = 'pencil';
  primary: Rgba = { ...DEFAULT_PRIMARY };
  secondary: Rgba = { ...TRANSPARENT };
  settings: ToolSettings = {
    size: 1, round: false, tolerance: 0, contiguous: true, brushSize: 4, hardness: 100, opacity: 100, smooth: 0, lockAlpha: false, stabilizer: 0, gradientKind: 'linear', gradientEnd: 'secondary', gradientDither: false, shapeWidth: 1, shapeFill: 'outline',
  };
  /** 対称の向き（なし／左右／上下／両方）と軸の位置。設定だけで、履歴にも、キーボードのカーソルにも触らない（SPEC §26.2）。 */
  mirror: MirrorMode = 'off';
  mirrorAxis: MirrorAxis;
  /** 軸を決めたときのキャンバスの大きさ（元に戻す・やり直しで大きさが変わったことに気づくため）。 */
  private axisFor: number;
  /** アプリの中のクリップボード。 */
  clipboard: Pixels | null = null;
  /** この画面の中でコピーしたばかりか（OS のクリップボードの画像より先に使う）。 */
  clipboardFresh = false;
  /**
   * キーボードのカーソル。**キーボードのカーソルの状態は、これ 1 つだけ**：null でない＝生きている＝画面に出ている。
   * 変えるのは setCursor() だけ（直接代入しない。変わったら必ず onChange を呼んで、画面を合わせる）。
   * キーボードでツールを使う操作（Enter／Space）は、null のときは使わず、カーソルを出すだけ（見えない場所に描かない）。SPEC §25.14。
   */
  private cursorPos: { x: number; y: number } | null = null;
  /** 最後に出していたカーソルの位置（次に出すとき、ここから始める）。 */
  private lastCursor: { x: number; y: number } | null = null;
  /** kbdDown が pointerDown を呼んでいる間（そのとき、カーソルを下ろさない）。 */
  private kbdStarting = false;

  get cursor(): { x: number; y: number } | null {
    return this.cursorPos;
  }

  /** 色の変更・縁取り・影のプレビュー（適用するまで、見た目だけに出す）。 */
  preview: PixelOp | null = null;
  /** 縁取り・影を「新しいレイヤーに作る」プレビュー（preview と同時に持つ。表示は、作業中のレイヤーの下に入れた合成で見せる）。 */
  previewNew: { make: EffectLayerMaker; name: string } | null = null;
  /** preview が縁取り・影のとき true（選択の外にもはみ出して書くので、適用の仕方が違う。SPEC §27.3）。 */
  previewEffect = false;
  /** 状態が変わったとき（画面の描き直しと、ボタンの表示の更新）。 */
  onChange: () => void = () => undefined;
  /** 読み上げ・状態の行に出す短い文。 */
  onAnnounce: (message: string) => void = () => undefined;
  /** 色を使ったとき（最近使った色に覚える）。#rrggbb。 */
  onColorUsed: (hex: string) => void = () => undefined;
  /** 適用していないプレビューが、ほかの操作で捨てられたとき（パネルの値を戻す）。 */
  onPreviewDropped: () => void = () => undefined;
  /** スタンプのツールを選んだのに、置くものを選んでいないとき（画面の側が、アイコン集かライブラリを開く）。 */
  onNeedStamp: (source: 'icons' | 'library') => void = () => undefined;
  /** 文字の形をつくる関数（canvas に頼るので画面の側が渡す。渡さなければ文字は何も出ない）。 */
  glyphMaker: GlyphMaker = () => null;
  /** 直前に置いたスタンプ（スタンプのツールでキャンバスを押すと、これをそこへ置く）。 */
  lastStamp: { art: Pixels; name: string } | null = null;
  textStyle: TextStyle;
  private nextPlacedId = 1;
  /** 置いているものを直す連続した操作（文字の打ち直し・矢印での移動・数値の変更）を 1 手にまとめるための印。 */
  private placedMerge: { key: string; at: number; entry: HistoryEntry<DocSnapshot> | null } | null = null;

  private before: DocSnapshot | null = null;
  private drag: Drag | null = null;
  private lastPoint: { x: number; y: number } | null = null;
  private arrow: { at: number; key: string; entry: unknown } | null = null;
  private kbdActive = false;
  /** キーボードで描いている間に、最後に渡した Shift（離すときも同じ Shift で終えて、プレビューと確定がずれないようにする）。 */
  private kbdShift = false;
  private readonly now: () => number;
  /** 開いたときの絵（見たままの絵）。 */
  private readonly initial: Pixels;
  /** 開いたときのレイヤー（画素・名前・表示・不透明度・レシピ。1 枚の絵は、その絵 1 枚）。「変わったか」の判定に使う。 */
  private readonly initialLayers: Pick<Layer, 'id' | 'name' | 'visible' | 'opacity' | 'recipe' | 'pixels'>[];
  private nextLayerId = 1;
  /**
   * 置いているもの（スタンプ・文字）を確定するときの置き先：true なら新しいレイヤー（作業中のレイヤーの上）、false なら作業中のレイヤー。
   * セッションの既定は false（レイヤーを使わない呼び出しと、これまでの試験は、そのまま）。画面（paintDialog）が、利用者の既定（新しいレイヤー）にする。SPEC §31.14。
   */
  placeToNewLayer = false;
  /** 「非表示のレイヤーに描いている」と知らせたレイヤーの id（同じレイヤーで続けて描いても、毎回は出さない）。 */
  private invisibleNoted: number | null = null;
  /** 不透明度を動かしている間（離したら 1 手にする）の、手の名前。 */
  private opacityLabel: string | null = null;
  /** 直前に断ったレイヤーの操作（理由と、そのときの状態の印。状態が変わったら、断りの表示は消える）。 */
  private refusal: { text: string; stamp: string; kind: LayerRefusal | 'name' } | null = null;

  constructor(size: CanvasSize, pixels?: Pixels, opts: SessionOptions = {}) {
    this.doc = createDoc(size, pixels);
    if (opts.layers && opts.layers.layers.length > 0) {
      // 元画像から読んだレイヤー（検査済み）。画素は複製して持つ（読んだ値を書き換えない）
      this.doc.layers = opts.layers.layers.map((l) => ({ id: this.nextLayerId++, name: l.name, pixels: clonePixels(l.pixels), visible: l.visible, opacity: l.opacity, recipe: l.recipe ? (JSON.parse(JSON.stringify(l.recipe)) as Layer['recipe']) : null }));
      this.doc.active = Math.min(Math.max(opts.layers.active, 0), this.doc.layers.length - 1);
      link(this.doc);
    }
    this.mirrorAxis = centerAxis(size);
    this.axisFor = size;
    this.initial = flatten(this.doc);
    this.initialLayers = layerList(this.doc, this.implicitName()).map((l) => ({ id: l.id, name: l.name, visible: l.visible, opacity: l.opacity, recipe: l.recipe, pixels: clonePixels(l.pixels) }));
    this.textStyle = { font: '', px: defaultTextPx(size), bold: false, outlineWidth: 0, outlineColor: { ...WHITE }, gap: 0 };
    this.now = opts.now ?? (() => Date.now());
  }

  /** 描いた内容が開いたときと違うか（閉じる前の確認に使う。選択だけの操作は数えない）。 */
  get changed(): boolean {
    // 置いているもの（中身のあるもの）は、見た目が開いたときと同じでも、捨てると失うので「変わった」とする
    if (this.doc.placed && !placedIsEmpty(this.doc.placed)) return true;
    // 見たままの絵が同じでも、レイヤーの構成（非表示のレイヤーの中身・名前・不透明度・枚数）が違えば、変わったとする（SPEC §31.12）
    if (!sameStructure(layerList(this.doc, this.implicitName()), this.initialLayers)) return true;
    return !equalPixels(this.displayPixels(), this.initial);
  }

  get dragging(): boolean {
    return this.drag !== null;
  }

  /** 画面に出す絵（浮いた選択と、色の変更のプレビューを含む）。 */
  displayPixels(): Pixels {
    if (this.previewNew) return flatten(this.docWithEffectLayer(this.previewNew.make, this.previewNew.name));
    if (!this.preview) return this.flatWithPlaced();
    return this.previewEffect ? previewEffectOp(this.doc, this.preview) : previewColorOp(this.doc, this.preview);
  }

  /** 置いているものを、確定先（新しいレイヤーか、作業中のレイヤーか）と同じ見え方で重ねた絵。確定して見た目が変わらないようにする。 */
  private flatWithPlaced(): Pixels {
    const pl = this.doc.placed;
    if (!pl || !this.placedGoesToNewLayer(pl)) return flatten(this.doc);
    const under = layerList(this.doc, this.implicitName()).map((l) => ({ ...l }));
    const at = this.doc.active ?? 0;
    const layerPx = createPixels(this.doc.size, this.doc.size);
    const act = under[at]!;
    act.pixels = clonePixels(act.pixels);
    applyPlacedSplit(act.pixels, layerPx, pl);
    // 浮いた選択は、置くときに確定済み（placeStamp・startText が dropFloating する）。念のため作業中のレイヤーに重ねる
    if (this.doc.floating) blendOver(act.pixels, this.doc.floating.pixels, this.doc.floating.x, this.doc.floating.y);
    under.splice(at + 1, 0, { id: -1, name: '', pixels: layerPx, visible: true, opacity: 100, recipe: null });
    return compositeLayers(under, this.doc.size, this.doc.size);
  }

  /** 縁取り・影を作業中のレイヤーの下の新しいレイヤーに作ったあとの doc（プレビュー用。this.doc は変えない）。 */
  private docWithEffectLayer(make: EffectLayerMaker, name: string): PaintDoc {
    const list = layerList(this.doc, this.implicitName()).map((l) => ({ ...l }));
    const at = this.doc.active ?? 0;
    const layerPx = make(clonePixels(list[at]!.pixels), this.doc.selection);
    list.splice(at, 0, { id: -1, name, pixels: layerPx, visible: true, opacity: 100, recipe: null });
    return { ...this.doc, layers: list, active: at + 1, pixels: list[at + 1]!.pixels };
  }

  // ---- 履歴 ----

  private begin(): void {
    this.endOpacity();
    if (!this.kbdStarting) this.setCursor(null);
    this.dropPreview();
    this.before = snapshotDoc(this.doc);
  }

  private commit(label: string): void {
    const before = this.before;
    this.before = null;
    if (!before) return;
    const after = snapshotDoc(this.doc);
    if (sameSnapshot(before, after)) return;
    this.history.push({ label, before, after });
  }

  private abort(): void {
    if (this.before) restoreDoc(this.doc, this.before);
    this.before = null;
    this.drag = null;
    this.kbdActive = false;
  }

  private dropPreview(): void {
    if (!this.preview) return;
    this.preview = null;
    this.previewNew = null;
    this.previewEffect = false;
    this.onPreviewDropped();
  }

  undo(): boolean {
    if (this.drag) return false;
    this.invisibleNoted = null;
    this.endOpacity();
    this.setCursor(null);
    this.dropPreview();
    const e = this.history.undo();
    this.arrow = null;
    this.placedMerge = null;
    if (!e) {
      this.onAnnounce(t('元に戻す操作はありません'));
      return false;
    }
    restoreDoc(this.doc, e.before);
    this.syncSize();
    this.onAnnounce(t('元に戻しました：{label}', { label: e.label }));
    this.onChange();
    return true;
  }

  /**
   * 元に戻す・やり直しでキャンバスの大きさが変わったら、対称の軸（と、大きさに依存する設定）を新しい大きさに合わせる。
   * 動かしてあった軸は、大きさが変わったら中央に戻す（resizeCanvas と同じ）。大きさが同じなら、軸には触らない。
   */
  private syncSize(): void {
    if (this.axisFor === this.doc.size) return;
    this.mirrorAxis = centerAxis(this.doc.size);
    this.axisFor = this.doc.size;
    this.setSettings({});
    this.lastCursor = null;
  }

  redo(): boolean {
    if (this.drag) return false;
    this.invisibleNoted = null;
    this.endOpacity();
    this.setCursor(null);
    this.dropPreview();
    const e = this.history.redo();
    this.arrow = null;
    this.placedMerge = null;
    if (!e) {
      this.onAnnounce(t('やり直す操作はありません'));
      return false;
    }
    restoreDoc(this.doc, e.after);
    this.syncSize();
    this.onAnnounce(t('やり直しました：{label}', { label: e.label }));
    this.onChange();
    return true;
  }

  // ---- ツールと色 ----

  setTool(id: ToolId): void {
    if (this.drag) return;
    if (id === this.tool) {
      // スタンプを選んだままで、まだ何も選んでいないときの S は、選ぶ画面を開き直す
      if (id === 'stamp' && !this.doc.placed && !this.lastStamp) this.onNeedStamp('icons');
      return;
    }
    // 置いているもの（スタンプ・文字）は、ツールを替えると確定する（ほかのツールで、枠の中に重ねて描けてしまわないように）
    this.commitPlaced();
    this.setCursor(null);
    // 浮いた選択は、動かせる選択ツールの間だけ持ち続ける（ほかのツールで描くと、枠の中に重ねて描けてしまうため）
    if (!MARQUEE_TOOLS.includes(id) && this.doc.floating) this.commitFloating();
    this.tool = id;
    this.onAnnounce(t('ツール：{name}', { name: toolName(id) }));
    this.onChange();
    if (id === 'stamp' && !this.lastStamp) this.onNeedStamp('icons');
  }

  setColor(which: 'primary' | 'secondary', c: Rgba): void {
    if (which === 'primary') this.primary = { ...c };
    else this.secondary = { ...c };
    if (which === 'primary') this.followPrimary();
    this.onChange();
  }

  swapColors(): void {
    [this.primary, this.secondary] = [this.secondary, this.primary];
    this.followPrimary();
    this.onChange();
  }

  resetColors(): void {
    this.primary = { ...DEFAULT_PRIMARY };
    this.secondary = { ...TRANSPARENT };
    this.followPrimary();
    this.onChange();
  }

  setSettings(patch: Partial<ToolSettings>): void {
    const n = { ...this.settings, ...patch };
    const cv = this.doc.size;
    n.size = clamp(Math.round(n.size), 1, maxSize('pen', cv));
    n.brushSize = clamp(Math.round(n.brushSize), 1, maxSize('brush', cv));
    n.smooth = normSmooth(n.smooth);
    n.stabilizer = normStabilizer(n.stabilizer);
    if (n.gradientKind !== 'radial') n.gradientKind = 'linear';
    if (n.gradientEnd !== 'transparent') n.gradientEnd = 'secondary';
    n.hardness = clamp(Math.round(n.hardness), 0, 100);
    n.opacity = clamp(Math.round(n.opacity), 0, 100);
    n.tolerance = clamp(Math.round(n.tolerance), 0, 100);
    n.shapeWidth = clamp(Math.round(n.shapeWidth), 1, maxSize('shape', cv));
    this.settings = n;
    this.onChange();
    // 置いているもののなめらかさは、なめらかさの段階の切り替えに合わせる（同じ操作で直せるように）
    const pl = this.doc.placed;
    if (patch.smooth !== undefined && pl && pl.p.smooth !== n.smooth) this.placedStep(t('なめらかさの変更'), (doc) => { doc.placed!.p.smooth = n.smooth; }, 'smooth');
  }

  /** いまのツールの大きさ（太さ）を 1 つ変える（[ と ]）。大きさを持たないツールでは何もしない。 */
  adjustSize(delta: number): boolean {
    if (this.tool === 'pencil' || this.tool === 'eraser') this.setSettings({ size: this.settings.size + delta });
    else if (this.tool === 'brush') this.setSettings({ brushSize: this.settings.brushSize + delta });
    else if (SHAPE_TOOLS.includes(this.tool)) this.setSettings({ shapeWidth: this.settings.shapeWidth + delta });
    else return false;
    return true;
  }

  /** いまのツールの太さの組（大きさを持たないツールは null）。 */
  get sizeKind(): SizeKind | null {
    if (this.tool === 'pencil' || this.tool === 'eraser') return 'pen';
    if (this.tool === 'brush') return 'brush';
    return SHAPE_TOOLS.includes(this.tool) ? 'shape' : null;
  }

  /** Shift+[ ] ：太さを、よく使う太さ（プリセット）の前後へ動かす。 */
  stepSizePreset(dir: -1 | 1): boolean {
    const kind = this.sizeKind;
    if (!kind) return false;
    const cur = kind === 'pen' ? this.settings.size : kind === 'brush' ? this.settings.brushSize : this.settings.shapeWidth;
    const next = stepPreset(kind, this.doc.size, cur, dir);
    this.setSettings(kind === 'pen' ? { size: next } : kind === 'brush' ? { brushSize: next } : { shapeWidth: next });
    this.onAnnounce(t('太さ {n}', { n: next }));
    return true;
  }

  /** 透明部分を守る（塗り絵）を切り替える。 */
  toggleLockAlpha(): void {
    this.setSettings({ lockAlpha: !this.settings.lockAlpha });
    this.onAnnounce(this.settings.lockAlpha ? t('透明部分を守る：オン（透明な所には色がつきません）') : t('透明部分を守る：オフ'));
  }

  // ---- 対称（SPEC §26.2）。設定だけを変える：履歴を作らず（begin しない）、キーボードのカーソルにも触らない ----

  setMirror(mode: MirrorMode): void {
    if (mode === this.mirror) return;
    this.mirror = mode;
    this.onAnnounce(this.mirrorLabel());
    this.onChange();
  }

  /** Y キー：なし → 左右 → 上下 → 両方 → なし。 */
  cycleMirror(): void {
    this.setMirror(nextMirrorMode(this.mirror));
  }

  /** 軸の位置を変える（2 倍した整数。範囲に収める）。 */
  setMirrorAxis(patch: Partial<MirrorAxis>): void {
    this.mirrorAxis = clampAxis({ ...this.mirrorAxis, ...patch }, this.doc.size);
    this.onChange();
  }

  resetMirrorAxis(): void {
    this.mirrorAxis = centerAxis(this.doc.size);
    this.onChange();
  }

  mirrorLabel(): string {
    const names: Record<MirrorMode, string> = { off: t('なし'), h: t('左右'), v: t('上下'), both: t('上下左右') };
    return t('対称：{name}', { name: names[this.mirror] });
  }

  /** 描くカバレッジに、対称を掛ける（なしなら、そのまま）。 */
  private mirrored(cov: Coverage): Coverage {
    return mirrorCoverage(cov, this.doc.size, this.mirrorAxis, this.mirror);
  }

  /** 鉛筆・消しゴムの筆先。 */
  get brush(): Brush {
    return { size: this.settings.size, round: this.settings.round };
  }

  /** 画面に出す筆先の枠（中心の画素からのずれの一覧）。描かれる範囲と同じ形にする。 */
  get hoverCells(): [number, number][] | null {
    if (this.tool === 'pencil' || this.tool === 'eraser') return brushOffsets(this.brush);
    if (this.tool === 'brush') return brushFootprint({ size: this.settings.brushSize, hardness: this.settings.hardness, smooth: this.settings.smooth });
    if (this.tool === 'fill' || this.tool === 'gradient' || this.tool === 'picker' || this.tool === 'wand' || SHAPE_TOOLS.includes(this.tool)) return [[0, 0]];
    return null;
  }

  // ---- ポインタ ----

  /** 指定のポインタで実際に使うツール（Alt でスポイト、ペンの消しゴム側で消しゴム）。 */
  private effectiveTool(p: PointerInfo): ToolId {
    if (SELECT_TOOLS.includes(this.tool) || this.tool === 'picker') return this.tool;
    if (p.alt && (this.tool === 'pencil' || this.tool === 'brush' || this.tool === 'fill')) return 'picker';
    if (p.eraser && (this.tool === 'pencil' || this.tool === 'brush')) return 'eraser';
    return this.tool;
  }

  private colorFor(p: { button: 0 | 2 }): Rgba {
    return p.button === 2 ? this.secondary : this.primary;
  }

  pointerDown(p: PointerInfo): void {
    // キーボードで描いている途中にマウスが押されたら、キーボードの描画を終える（そこまでを確定する）
    if (this.kbdActive) this.releaseKeyboard();
    if (this.drag) return;
    if (!this.kbdStarting) this.setCursor(null);
    this.arrow = null;
    const tool = this.effectiveTool(p);
    // 置いているもの（スタンプ・文字）を扱うツール以外で押したら、先に確定する（念のため。ツールを替えたときに確定している）
    if (tool !== 'stamp' && tool !== 'text') this.commitPlaced();
    // 見えないレイヤーに描く知らせは、確定のあとの作業中のレイヤーで判定する（確定で見える新しいレイヤーが作業中になるなら、誤報にしない）。
    // スタンプ・文字は、置くときの読み上げに添える（別の読み上げに上書きされて、知らせが届かないため）
    if (tool !== 'picker' && tool !== 'stamp' && tool !== 'text' && !SELECT_TOOLS.includes(tool)) this.noteInvisible();
    if (tool === 'stamp' || tool === 'text') this.downPlace(p, tool);
    else if (tool === 'pencil' || tool === 'brush' || tool === 'eraser') this.downStroke(p, tool);
    else if (tool === 'fill') this.downFill(p);
    else if (tool === 'gradient') this.downGradient(p);
    else if (tool === 'picker') this.downPick(p);
    else if (tool === 'wand') this.downWand(p);
    else if (tool === 'line' || tool === 'rect' || tool === 'ellipse') this.downShape(p, tool);
    else this.downSelect(p, tool as 'select' | 'ellipseSelect' | 'lasso');
    this.onChange();
  }

  pointerMove(p: PointerInfo): void {
    const d = this.drag;
    if (!d) return;
    if (d.kind === 'stroke') {
      this.strokeTo(d, p, false);
    } else if (d.kind === 'shape') {
      d.end = { x: p.x, y: p.y };
      this.renderShape(d, p.shift);
    } else if (d.kind === 'gradient') {
      d.end = { x: p.x, y: p.y };
      this.renderGradientDrag(d, p.shift);
    } else if (d.kind === 'pick') {
      this.pick(p.x, p.y, d.which);
    } else if (d.kind === 'placed') {
      this.dragPlaced(d, p);
    } else if (d.kind === 'sel') {
      this.moveSelection(d, p);
    } else {
      const dx = p.x - d.sx;
      const dy = p.y - d.sy;
      if (!this.doc.floating) {
        if (dx === 0 && dy === 0) return;
        liftSelection(this.doc, d.duplicate);
        // liftSelection が doc を書き換えるので、型の絞り込みを通さず読み直す
        const lifted = this.doc.floating as PaintDoc['floating'];
        if (lifted) {
          d.ox = lifted.x;
          d.oy = lifted.y;
        }
      }
      setFloatingPos(this.doc, d.ox + dx, d.oy + dy);
    }
    this.onChange();
  }

  pointerUp(p: PointerInfo): void {
    const d = this.drag;
    if (!d) return;
    // 手ぶれ補正をかけたストロークは、離した位置まで必ず引いて終える（補正で遅れた分を、ここで追いつかせる）
    if (d.kind === 'stroke') this.strokeTo(d, p, true);
    // 置いているものを回すときの Shift（15° 刻み）は、動かしていた間の最後の状態で終える（離す瞬間に外れても、見ていたとおりに確定する）
    else this.pointerMove(d.kind === 'placed' ? { ...p, shift: d.shift } : p);
    this.drag = null;
    this.kbdActive = false;
    if (d.kind === 'stroke') {
      this.commit(d.label);
      this.colorUsed(d.color);
    } else if (d.kind === 'shape') {
      this.commit(d.label);
      this.colorUsed(this.colorFor(d));
    } else if (d.kind === 'gradient') {
      this.commit(t('グラデーション'));
    } else if (d.kind === 'sel') {
      // 動かさずに離した（クリックだけ）ときは、選択を外す。外した状態を 1 手として積む（足す・引くでは、何も変えない）
      if (!d.moved && d.mode === 'replace') deselect(this.doc);
      this.commit(d.moved ? (d.mode === 'add' ? t('選択に追加') : d.mode === 'subtract' ? t('選択から除外') : t('選択')) : t('選択を解除'));
    } else if (d.kind === 'move') {
      this.commit(t('選択範囲の移動'));
    } else if (d.kind === 'placed') {
      const text = this.doc.placed?.kind === 'text';
      this.commit(d.mode === 'move' ? (text ? t('文字の移動') : t('スタンプの移動')) : d.mode === 'scale' ? t('スタンプの大きさ') : t('スタンプの回転'));
    } else {
      this.before = null;
    }
    this.onChange();
  }

  /** ドラッグを取り消す（Esc・ポインタの取り消し）。 */
  cancelDrag(): boolean {
    if (!this.drag) return false;
    this.abort();
    this.onChange();
    return true;
  }

  private colorUsed(c: Rgba): void {
    const hex = rgbaToHex(c);
    if (hex && c.a === 255) this.onColorUsed(hex);
  }

  // ---- 鉛筆・ブラシ・消しゴム ----

  private addStroke(d: Extract<Drag, { kind: 'stroke' }>, x0: number, y0: number, x1: number, y1: number): void {
    const size = this.doc.size;
    if (d.tool === 'brush') strokeBrushLine(d.cov, size, x0, y0, x1, y1, { size: this.settings.brushSize, hardness: this.settings.hardness, smooth: this.settings.smooth });
    else strokePencilLine(d.cov, size, x0, y0, x1, y1, this.brush);
  }

  /**
   * ストロークを p まで進める。手ぶれ補正があれば、小数の座標を補正してから切り捨てた点まで引く（final なら、離した位置そのものまで）。
   * 補正がなければ（なし・キーボードのカーソル・Shift+クリック）、従来どおり、切り捨てた座標をそのまま使う（level 0 は fx・fy を読まない）。
   */
  private strokeTo(d: Extract<Drag, { kind: 'stroke' }>, p: PointerInfo, final: boolean): void {
    let x = p.x;
    let y = p.y;
    if (d.stab && p.fx !== undefined && p.fy !== undefined) {
      const q = final ? d.stab.end(p.fx, p.fy) : d.stab.move(p.fx, p.fy);
      // 離した位置は、補正せずに、ポインタが指していた画素にする
      x = final ? p.x : Math.floor(q.x);
      y = final ? p.y : Math.floor(q.y);
    }
    this.addStroke(d, d.last.x, d.last.y, x, y);
    d.last = { x, y };
    // Shift+クリックの直線は、ドラッグの終点から引く
    this.lastPoint = { x, y };
    this.renderStroke(d);
  }

  /** ストロークを始める前の絵に、いまのカバレッジで色を重ね直す（1 回のストロークの中で、重ね塗りで濃くならない）。対称なら、反対側にも同じ形を作る。 */
  private renderStroke(d: Extract<Drag, { kind: 'stroke' }>): void {
    target(this.doc).data.set(d.base.data);
    // 消しゴムは透明部分を守るモードの影響を受けない（消すための道具のため）
    renderCoverage(target(this.doc), this.mirrored(d.cov), d.color, this.settings.opacity, this.doc.selection, this.settings.lockAlpha && d.tool !== 'eraser');
  }

  private downStroke(p: PointerInfo, tool: 'pencil' | 'brush' | 'eraser'): void {
    this.begin();
    dropFloating(this.doc);
    const color = tool === 'eraser' ? TRANSPARENT : this.colorFor(p);
    const label = tool === 'eraser' ? t('消しゴム') : tool === 'brush' ? t('ブラシ') : t('鉛筆');
    const from = p.shift && this.lastPoint ? this.lastPoint : p;
    // 手ぶれ補正は、ポインタ（小数の座標がある）で、Shift+クリックの直線でないときだけ
    const stab = this.settings.stabilizer > 0 && p.fx !== undefined && p.fy !== undefined && !(p.shift && this.lastPoint) ? new Stabilizer(this.settings.stabilizer) : null;
    stab?.begin(p.fx!, p.fy!);
    const d: Extract<Drag, { kind: 'stroke' }> = { kind: 'stroke', tool, color, cov: newCoverage(this.doc.size), base: clonePixels(target(this.doc)), last: { x: p.x, y: p.y }, label, stab };
    this.addStroke(d, from.x, from.y, p.x, p.y);
    this.lastPoint = { x: p.x, y: p.y };
    this.renderStroke(d);
    this.drag = d;
  }

  // ---- 塗りつぶし・スポイト ----

  private downFill(p: PointerInfo): void {
    this.begin();
    dropFloating(this.doc);
    const base = this.colorFor(p);
    const color = base.a === 0 ? base : { ...base, a: Math.round((base.a * this.settings.opacity) / 100) };
    // 対称なら、元の起点と写した起点の範囲を、塗る前の絵で求めて、和を 1 回で塗る
    floodFillSeeds(target(this.doc), mirrorPoints(p.x, p.y, this.mirrorAxis, this.mirror), color, this.settings.tolerance, this.settings.contiguous, this.doc.selection, this.settings.lockAlpha);
    this.commit(t('塗りつぶし'));
    this.colorUsed(base);
  }

  private downPick(p: PointerInfo): void {
    const which = p.button === 2 ? 'secondary' : 'primary';
    this.pick(p.x, p.y, which);
    this.drag = { kind: 'pick', which };
  }

  private pick(x: number, y: number, which: 'primary' | 'secondary'): void {
    if (x < 0 || y < 0 || x >= this.doc.size || y >= this.doc.size) return;
    const c = sampleDoc(this.doc, x, y);
    const current = which === 'primary' ? this.primary : this.secondary;
    if (sameRgba(current, c)) return;
    if (which === 'primary') this.primary = c;
    else this.secondary = c;
    const hex = rgbaToHex(c);
    this.onAnnounce(hex ? t('スポイト：{color}', { color: hex }) : t('スポイト：透明'));
  }

  // ---- グラデーション（SPEC §27.2）。対称・手ぶれ補正は通らない（範囲を塗るので、折り返す形も、なぞる線もない） ----

  private downGradient(p: PointerInfo): void {
    this.begin();
    dropFloating(this.doc);
    const d: Extract<Drag, { kind: 'gradient' }> = { kind: 'gradient', button: p.button, ax: p.x, ay: p.y, base: clonePixels(target(this.doc)), end: { x: p.x, y: p.y }, guide: null };
    this.drag = d;
    this.renderGradientDrag(d, p.shift);
  }

  /** 終点（Shift で 0°・45°・90° にそろえる。直線と同じ）。始点と同じ点のときは null（何も塗らない）。 */
  private gradientEnd(d: Extract<Drag, { kind: 'gradient' }>, shift: boolean): { x: number; y: number } | null {
    let [x1, y1] = [d.end.x, d.end.y];
    if (shift) [x1, y1] = constrainLine(d.ax, d.ay, x1, y1);
    return x1 === d.ax && y1 === d.ay ? null : { x: x1, y: y1 };
  }

  /** グラデーションを、始める前の絵の上に描き直す（ドラッグの間はプレビュー、離すと確定）。右ボタンは、前景色と背景色を逆にする。 */
  private renderGradientDrag(d: Extract<Drag, { kind: 'gradient' }>, shift: boolean): void {
    target(this.doc).data.set(d.base.data);
    d.guide = null;
    const end = this.gradientEnd(d, shift);
    if (!end) return;
    d.guide = { a: { x: d.ax, y: d.ay }, b: end };
    const s = this.settings;
    const first = d.button === 2 ? this.secondary : this.primary;
    const second = d.button === 2 ? this.primary : this.secondary;
    // 「前景色 → 透明」は、始めの色のまま、アルファだけが 0 になる終わりの色
    const last = s.gradientEnd === 'transparent' ? { ...first, a: 0 } : second;
    const t = gradientCoverage(this.doc.size, d.guide.a, end, s.gradientKind, s.gradientDither);
    renderGradient(target(this.doc), t, first, last, s.opacity, this.doc.selection, s.lockAlpha);
  }

  /** ドラッグ中のグラデーションの線（画面に始点と終点のつまみを出す）。ドラッグでなければ null。 */
  get gradientGuide(): { a: { x: number; y: number }; b: { x: number; y: number } } | null {
    return this.drag?.kind === 'gradient' ? this.drag.guide : null;
  }

  // ---- 図形 ----

  private downShape(p: PointerInfo, tool: 'line' | 'rect' | 'ellipse'): void {
    this.begin();
    dropFloating(this.doc);
    const label = tool === 'line' ? t('直線') : tool === 'rect' ? t('四角形') : t('楕円');
    const d: Extract<Drag, { kind: 'shape' }> = { kind: 'shape', tool, button: p.button, ax: p.x, ay: p.y, base: clonePixels(target(this.doc)), end: { x: p.x, y: p.y }, label };
    this.drag = d;
    if (this.settings.shapeFill === 'both' && (p.button === 2 ? this.primary : this.secondary).a === 0) this.onAnnounce(t('背景色が透明なので、塗りは付きません。塗りたいときは、背景色を選んでください'));
    this.renderShape(d, p.shift);
  }

  /** 図形を、始める前の絵の上に描き直す（ドラッグの間はプレビュー、離すと確定）。Shift で 45° の直線・正方形・正円。 */
  private renderShape(d: Extract<Drag, { kind: 'shape' }>, shift: boolean): void {
    const size = this.doc.size;
    const s = this.settings;
    let [x1, y1] = [d.end.x, d.end.y];
    if (shift) [x1, y1] = d.tool === 'line' ? constrainLine(d.ax, d.ay, x1, y1) : constrainSquare(d.ax, d.ay, x1, y1);
    target(this.doc).data.set(d.base.data);
    // 左ボタンは前景色が線・背景色が塗り、右ボタンはその逆
    const lineColor = d.button === 2 ? this.secondary : this.primary;
    const fillColor = d.button === 2 ? this.primary : this.secondary;
    if (d.tool === 'line') {
      renderCoverage(target(this.doc), this.mirrored(lineCoverage(size, d.ax, d.ay, x1, y1, s.shapeWidth, s.smooth)), lineColor, s.opacity, this.doc.selection, s.lockAlpha);
      return;
    }
    const cov = d.tool === 'rect' ? rectCoverage(size, d.ax, d.ay, x1, y1, s.shapeWidth, s.smooth) : ellipseCoverage(size, d.ax, d.ay, x1, y1, s.shapeWidth, s.smooth);
    // 線と塗りで、塗りの色（背景色）が透明なら、塗らない（透明で塗ると、下の絵が消えてしまう）
    if (s.shapeFill === 'fill') renderCoverage(target(this.doc), this.mirrored(cov.fill), lineColor, s.opacity, this.doc.selection, s.lockAlpha);
    else {
      if (s.shapeFill === 'both' && fillColor.a > 0) renderCoverage(target(this.doc), this.mirrored(cov.fill), fillColor, s.opacity, this.doc.selection, s.lockAlpha);
      renderCoverage(target(this.doc), this.mirrored(cov.outline), lineColor, s.opacity, this.doc.selection, s.lockAlpha);
    }
  }

  // ---- 置いているもの：スタンプ・文字（SPEC §28）。確定するまで画素にならず、直し続けられる ----

  get placed(): Placed | null {
    return this.doc.placed;
  }

  /**
   * 置いているものを直す 1 手。変わらなければ積まない。mergeKey が同じ操作が 500ms 以内に続けば、1 手にまとめる
   * （文字の打ち直し・矢印での移動・数値の変更。矢印キーでの選択の移動と同じ考え方）。キーボードのカーソルは消す（SPEC §28.4）。
   */
  private placedStep(label: string, change: (doc: PaintDoc) => void, mergeKey: string | null = null): boolean {
    if (this.drag) return false;
    this.endOpacity();
    this.setCursor(null);
    const before = snapshotDoc(this.doc);
    change(this.doc);
    const after = snapshotDoc(this.doc);
    if (sameSnapshot(before, after)) return false;
    const m = this.placedMerge;
    const merge = mergeKey !== null && m !== null && m.key === mergeKey && this.now() - m.at < ARROW_MERGE_MS && this.history.last === m.entry && before.placed?.id === after.placed?.id;
    if (merge) this.history.amendLast(after);
    else this.history.push({ label, before, after });
    this.placedMerge = mergeKey !== null ? { key: mergeKey, at: this.now(), entry: this.history.last } : null;
    this.arrow = null;
    this.onChange();
    return true;
  }

  /** スタンプを置く（絵は元の絵〔art〕。大きさはキャンバスの 55%、既定は右下、すき間 1）。center があればそこに中心を置く。置けたら true。 */
  placeStamp(art: Pixels, name: string, center?: { x: number; y: number }): boolean {
    if (this.drag) return false;
    if (!hasInk(art)) {
      this.onAnnounce(t('この絵は空（透明）なので、スタンプにできません'));
      return false;
    }
    this.commitPlaced();
    // 新しく置くときは、プレビュー（色の変更・縁取り・影）を先に捨てる（どの編集でも捨てる決まり。確定の中で黙って捨てたり、置いたものだけ先に焼かれたりしないように）
    this.dropPreview();
    this.lastStamp = { art, name };
    const cv = this.doc.size;
    this.tool = 'stamp';
    const id = this.nextPlacedId++;
    this.placedMerge = null;
    this.placedStep(t('スタンプを置く'), (doc) => {
      // 浮いた選択は、いっしょに確定する（置くスタンプは、選択範囲の外にも置ける。選択範囲そのものは残す）
      dropFloating(doc);
      doc.placed = { id, kind: 'stamp', art, name, p: defaultStampParams(cv, this.settings.smooth, center) };
    });
    this.onAnnounce(t('スタンプ「{name}」を置きました。ドラッグで動かし、Enter で確定します', { name }) + this.invisiblePlaceNote());
    return true;
  }

  /** 文字を置く（入力欄を出す側が、続けて editText で文字を入れる）。位置はインクの囲みの左上。 */
  startText(x: number, y: number): void {
    if (this.drag) return;
    this.commitPlaced();
    this.dropPreview();
    const cv = this.doc.size;
    const st = this.textStyle;
    const id = this.nextPlacedId++;
    this.tool = 'text';
    this.placedMerge = null;
    this.placedStep(t('文字を置く'), (doc) => {
      dropFloating(doc);
      doc.placed = {
        id, kind: 'text', glyph: null,
        p: {
          x: clamp(x, 0, cv - 1), y: clamp(y, 0, cv - 1), text: '', font: st.font, px: clampTextPx(st.px, cv), bold: st.bold,
          color: { ...(this.primary.a === 0 ? DEFAULT_PRIMARY : this.primary) }, outline: { width: st.outlineWidth, color: { ...st.outlineColor } }, smooth: this.settings.smooth, gap: st.gap,
        },
      };
    });
    this.onAnnounce(t('文字を入力してください。Enter で確定します') + this.invisiblePlaceNote());
  }

  /** 置いている文字を直す（文字・フォント・大きさ・太字・色・縁取り・すき間）。置いていないときは、次に置く文字の既定だけが変わる。 */
  editText(patch: TextPatch): void {
    const st = this.textStyle;
    if (patch.font !== undefined) st.font = patch.font;
    if (patch.px !== undefined) st.px = clampTextPx(patch.px, this.doc.size);
    if (patch.bold !== undefined) st.bold = patch.bold;
    if (patch.outlineWidth !== undefined) st.outlineWidth = patch.outlineWidth;
    if (patch.outlineColor !== undefined) st.outlineColor = { ...patch.outlineColor };
    if (patch.gap !== undefined) st.gap = patch.gap;
    const pl = this.doc.placed;
    if (!pl || pl.kind !== 'text') {
      this.onChange();
      return;
    }
    const cv = this.doc.size;
    this.placedStep(t('文字の変更'), (doc) => {
      const q = doc.placed as Extract<Placed, { kind: 'text' }>;
      const old = { text: q.p.text, font: q.p.font, px: q.p.px, bold: q.p.bold };
      if (patch.text !== undefined) q.p.text = Array.from(patch.text).slice(0, TEXT_MAX_LENGTH).join('');
      if (patch.font !== undefined) q.p.font = patch.font;
      if (patch.px !== undefined) q.p.px = clampTextPx(patch.px, cv);
      if (patch.bold !== undefined) q.p.bold = patch.bold;
      if (patch.color !== undefined) q.p.color = { ...patch.color };
      if (patch.outlineWidth !== undefined) q.p.outline.width = patch.outlineWidth;
      if (patch.outlineColor !== undefined) q.p.outline.color = { ...patch.outlineColor };
      if (patch.gap !== undefined) q.p.gap = patch.gap;
      // 文字の形は、形に関わる項目が変わったときだけ作り直す（色などを変えても、形は同じものを使い続ける）
      if (q.p.text !== old.text || q.p.font !== old.font || q.p.px !== old.px || q.p.bold !== old.bold) {
        q.glyph = q.p.text.trim() === '' ? null : this.glyphMaker({ text: q.p.text, font: q.p.font, px: q.p.px, bold: q.p.bold });
      }
    }, `text:${Object.keys(patch).sort().join(',')}`);
  }

  /** スタンプを直す（置いているのがスタンプのときだけ）。 */
  private editStamp(label: string, key: string, fn: (p: StampParams) => void): boolean {
    const pl = this.doc.placed;
    if (!pl || pl.kind !== 'stamp') return false;
    return this.placedStep(label, (doc) => fn((doc.placed as Extract<Placed, { kind: 'stamp' }>).p), key);
  }

  setStampSize(size: number): void {
    this.editStamp(t('スタンプの大きさ'), 'size', (p) => Object.assign(p, resizeKeepCenter(p, size, this.doc.size)));
  }

  setStampAngle(angle: number): void {
    this.editStamp(t('スタンプの回転'), 'angle', (p) => {
      p.angle = normAngle(angle);
    });
  }

  /** 単色に塗る色（null は元の色のまま）。 */
  setStampTint(tint: Rgba | null): void {
    this.editStamp(t('スタンプの色'), 'tint', (p) => {
      p.tint = tint ? { ...tint } : null;
    });
  }

  alignStamp(where: 'center' | 'bottomRight'): void {
    const cv = this.doc.size;
    this.editStamp(t('スタンプの位置'), 'align', (p) => {
      if (where === 'center') {
        p.x = Math.round(cv / 2 - p.size / 2);
        p.y = Math.round(cv / 2 - p.size / 2);
      } else {
        p.x = cv - p.size;
        p.y = cv - p.size;
      }
    });
  }

  /** すき間（置いているものの形を 1 画素広げて、下の絵を透明にする）。スタンプにも文字にも効く。置いていないときは、文字の既定だけが変わる。 */
  setPlacedGap(gap: 0 | 1): void {
    this.textStyle.gap = this.doc.placed?.kind === 'text' || !this.doc.placed ? gap : this.textStyle.gap;
    if (!this.doc.placed) {
      this.onChange();
      return;
    }
    this.placedStep(t('すき間の変更'), (doc) => {
      doc.placed!.p.gap = gap;
    }, 'gap');
  }

  /** 矢印キーで、置いているものを動かす（Shift は呼び出し側が 4 にする）。 */
  nudgePlaced(dx: number, dy: number): boolean {
    const pl = this.doc.placed;
    if (!pl) return false;
    const cv = this.doc.size;
    this.placedStep(pl.kind === 'stamp' ? t('スタンプの移動') : t('文字の移動'), (doc) => {
      doc.placed!.p.x = clamp(doc.placed!.p.x + dx, -cv, cv * 2);
      doc.placed!.p.y = clamp(doc.placed!.p.y + dy, -cv, cv * 2);
    }, 'move');
    // 動かせなかったとき（端）も、押したキーは処理した扱い（カーソルが出てしまわないように）
    this.setCursor(null);
    return true;
  }

  /** [ ] ：スタンプは大きさ、文字は文字の大きさ（px）を変える。 */
  private stepPlacedSize(dir: -1 | 1, step: number): boolean {
    const pl = this.doc.placed;
    if (!pl) return false;
    if (pl.kind === 'stamp') this.setStampSize(pl.p.size + dir * step);
    else this.editText({ px: pl.p.px + dir * step });
    return true;
  }

  /** , . ：スタンプを 15°（Shift で 1°）回す。 */
  private stepStampAngle(dir: -1 | 1, step: number): boolean {
    const pl = this.doc.placed;
    if (!pl || pl.kind !== 'stamp') return false;
    this.setStampAngle(pl.p.angle + dir * step);
    return true;
  }

  /** 置いているものを捨てる（Delete）。1 手なので、元に戻せる。 */
  discardPlaced(): boolean {
    const pl = this.doc.placed;
    if (!pl || this.drag) return false;
    this.placedStep(pl.kind === 'stamp' ? t('スタンプを捨てる') : t('文字を捨てる'), (doc) => {
      doc.placed = null;
    });
    this.onAnnounce(pl.kind === 'stamp' ? t('スタンプを捨てました') : t('文字を捨てました'));
    return true;
  }

  /**
   * 置いているものを確定する（画素として絵に焼き込む）。置き始めてからの手（置く・動かす・大きさ・回転・色・文字の打ち直し）は、
   * 確定の 1 手にまとめる：確定のあとの元に戻すは 1 回で、置く前の絵に戻る（SPEC §28.1）。何も付かないとき（空の文字・絵の外）は、
   * 手を残さず、その旨を知らせる（「確定しました」とは言わない）。確定したら true（置いているものがなければ false）。
   */
  commitPlaced(): boolean {
    const pl = this.doc.placed;
    if (!pl || this.drag) return false;
    this.endOpacity();
    this.setCursor(null);
    this.dropPreview();
    const id = pl.id;
    const start = this.history.findFirst((e) => e.after.placed?.id === id && e.before.placed?.id !== id);
    // 置く前の状態（始めの手が上限で捨てられていたら、いまの状態。確定のあとの元に戻すで、置いている状態に戻る）
    const before = start ? start.before : snapshotDoc(this.doc);
    const outside = placedOutside(pl, this.doc.size);
    const empty = placedIsEmpty(pl);
    const maxed = this.placedGoesToNewLayerIgnoringMax(pl) && layerCount(this.doc) >= MAX_LAYERS;
    let newName: string | null = null;
    if (this.placedGoesToNewLayer(pl)) {
      // 新しいレイヤー（作業中のレイヤーの上）に確定する。すき間は、下になる作業中のレイヤーに効かせる
      const layers = ensureLayers(this.doc, IMPLICIT_LAYER_ID, this.implicitName());
      newName = this.uniqueName(layers, pl.kind === 'stamp' ? t('スタンプ') : t('文字'));
      const layer = blankLayer(this.nextLayerId++, newName, this.doc.size);
      applyPlacedSplit(target(this.doc), layer.pixels, pl);
      insertLayer(this.doc, (this.doc.active ?? 0) + 1, layer, true);
    } else applyPlaced(target(this.doc), pl);
    this.doc.placed = null;
    const after = snapshotDoc(this.doc);
    const entry = sameSnapshot(before, after) ? null : { label: pl.kind === 'stamp' ? t('スタンプの確定') : t('文字の確定'), before, after };
    if (!(start && this.history.replaceFrom(start, entry)) && entry) this.history.push(entry);
    this.arrow = null;
    this.placedMerge = null;
    if (empty) this.onAnnounce(t('文字が入っていないので、何も付けませんでした'));
    else if (outside === 'all') this.onAnnounce(pl.kind === 'stamp' ? t('スタンプが絵の外にあるので、何も付きませんでした') : t('文字が絵の外にあるので、何も付きませんでした'));
    else if (maxed) this.onAnnounce(t('レイヤーが 8 枚あるので、作業中のレイヤーに確定しました'));
    else if (newName !== null) this.onAnnounce(pl.kind === 'stamp' ? t('スタンプを確定しました（新しいレイヤー「{name}」）', { name: newName }) : t('文字を確定しました（新しいレイヤー「{name}」）', { name: newName }));
    else this.onAnnounce(pl.kind === 'stamp' ? t('スタンプを確定しました') : t('文字を確定しました'));
    this.onChange();
    return true;
  }

  /** この置いているものは、確定すると新しいレイヤーになるか（設定がオンで、何かが付き、8 枚に達していないとき）。 */
  private placedGoesToNewLayer(pl: Placed): boolean {
    return this.placedGoesToNewLayerIgnoringMax(pl) && layerCount(this.doc) < MAX_LAYERS;
  }

  private placedGoesToNewLayerIgnoringMax(pl: Placed): boolean {
    return this.placeToNewLayer && !placedIsEmpty(pl) && placedOutside(pl, this.doc.size) !== 'all';
  }

  /** 置いているものについての、レイヤーの注意（8 枚に達していて、新しいレイヤーにできないとき）。そのときの状態から決める。 */
  get placedLayerNote(): string | null {
    const pl = this.doc.placed;
    if (!pl || placedIsEmpty(pl)) return null;
    const maxed = this.placedGoesToNewLayerIgnoringMax(pl) && layerCount(this.doc) >= MAX_LAYERS;
    const intoActive = maxed || !this.placeToNewLayer;
    if (intoActive && this.activeInvisible) return maxed ? t('レイヤーが 8 枚あるので、作業中のレイヤーに確定します。そのレイヤーは非表示（か不透明度 0）なので、確定しても見えません') : t('作業中のレイヤーは非表示（か不透明度 0）なので、確定しても見えません');
    return maxed ? t('レイヤーが 8 枚あるので、作業中のレイヤーに確定します') : null;
  }

  /** 置いているものについての注意（そのときの状態から決める。なければ null）。 */
  get placedNote(): string | null {
    const pl = this.doc.placed;
    if (!pl || placedIsEmpty(pl)) return null;
    const out = placedOutside(pl, this.doc.size);
    if (out === 'all') return t('絵の外にあります。確定しても何も付きません');
    if (out === 'partial') return t('はみ出した部分は、確定すると切れます');
    return null;
  }

  /** 前景色が変わったら、置いている文字（と、単色に塗っているスタンプ）の色も変える。前景色が透明のときは変えない（見えなくなるため）。 */
  private followPrimary(): void {
    const pl = this.doc.placed;
    if (!pl || this.primary.a === 0) return;
    if (pl.kind === 'text' && !sameRgba(pl.p.color, this.primary)) this.editText({ color: this.primary });
    else if (pl.kind === 'stamp' && pl.p.tint && !sameRgba(pl.p.tint, this.primary)) this.setStampTint(this.primary);
  }

  /** ツールの押下（スタンプ・文字）：置いているものの上ならつまみ・移動、外なら確定、何もなければ置く。 */
  private downPlace(p: PointerInfo, tool: 'stamp' | 'text'): void {
    this.placedMerge = null;
    const fx = p.fx ?? p.x + 0.5;
    const fy = p.fy ?? p.y + 0.5;
    const pl = this.doc.placed;
    if (pl) {
      const hit = hitPlaced(pl, fx, fy, p.hr ?? 1.5);
      if (hit) {
        this.begin();
        this.drag = { kind: 'placed', mode: hit === 'rotate' ? 'rotate' : hit === 'scale' ? 'scale' : 'move', sx: p.x, sy: p.y, orig: pl.kind === 'stamp' ? { ...pl.p, tint: pl.p.tint ? { ...pl.p.tint } : null } : null, ox: pl.p.x, oy: pl.p.y, shift: p.shift };
        return;
      }
      // 外を押したら確定する。スタンプは、確定だけ（続けて置かない。もう一度押すと、同じものを置く）。文字は、確定してそこから新しい文字を始める
      this.commitPlaced();
      if (tool === 'stamp') return;
    }
    if (tool === 'stamp') {
      if (this.lastStamp) this.placeStamp(this.lastStamp.art, this.lastStamp.name, { x: p.x + 0.5, y: p.y + 0.5 });
      else this.onNeedStamp('icons');
    } else this.startText(p.x, p.y);
  }

  /** 置いているもののドラッグ（動かす・隅で大きさ・つまみで回転）。始めの値から求め直すので、動かしながら誤差がたまらない。 */
  private dragPlaced(d: Extract<Drag, { kind: 'placed' }>, p: PointerInfo): void {
    const pl = this.doc.placed;
    if (!pl) return;
    d.shift = p.shift;
    const cv = this.doc.size;
    const fx = p.fx ?? p.x + 0.5;
    const fy = p.fy ?? p.y + 0.5;
    if (d.mode === 'move') {
      pl.p.x = clamp(d.ox + (p.x - d.sx), -cv, cv * 2);
      pl.p.y = clamp(d.oy + (p.y - d.sy), -cv, cv * 2);
    } else if (pl.kind === 'stamp' && d.orig) {
      if (d.mode === 'scale') {
        const r = resizeKeepCenter(d.orig, clampStampSize(sizeFromPointer(d.orig, fx, fy), cv), cv);
        pl.p.x = r.x;
        pl.p.y = r.y;
        pl.p.size = r.size;
      } else pl.p.angle = angleFromPointer(d.orig, fx, fy, p.shift);
    }
  }

  // ---- 選択 ----

  private modeOf(p: PointerInfo): SelectMode {
    return p.shift ? 'add' : p.alt ? 'subtract' : 'replace';
  }

  private downWand(p: PointerInfo): void {
    this.begin();
    dropFloating(this.doc);
    const region = regionMask(target(this.doc), p.x, p.y, this.settings.tolerance, this.settings.contiguous, null);
    this.doc.selection = combineMask(this.doc.selection, region, this.modeOf(p), this.doc.size);
    this.commit(t('自動選択'));
  }

  private downSelect(p: PointerInfo, tool: 'select' | 'ellipseSelect' | 'lasso'): void {
    this.begin();
    const mode = this.modeOf(p);
    if (mode === 'replace' && this.doc.selection && inSelection(this.doc, p.x, p.y)) {
      const f = this.doc.floating;
      // Ctrl を押しながらなら、複製（元の場所を残す）
      this.drag = { kind: 'move', sx: p.x, sy: p.y, ox: f?.x ?? 0, oy: f?.y ?? 0, duplicate: p.ctrl };
      return;
    }
    dropFloating(this.doc);
    const size = this.doc.size;
    const x = clamp(p.x, 0, size - 1);
    const y = clamp(p.y, 0, size - 1);
    this.drag = { kind: 'sel', tool, ax: x, ay: y, moved: false, mode, baseMask: this.doc.selection ? new Uint8Array(this.doc.selection) : null, points: [[x, y]] };
  }

  private moveSelection(d: Extract<Drag, { kind: 'sel' }>, p: PointerInfo): void {
    const size = this.doc.size;
    const x = clamp(p.x, 0, size - 1);
    const y = clamp(p.y, 0, size - 1);
    if (d.tool === 'lasso') {
      const last = d.points.at(-1)!;
      if (last[0] !== x || last[1] !== y) {
        d.points.push([x, y]);
        d.moved = true;
      }
    } else if (x !== d.ax || y !== d.ay) d.moved = true;
    if (!d.moved) return;
    const shape = d.tool === 'select' ? maskRect(size, d.ax, d.ay, x, y) : d.tool === 'ellipseSelect' ? maskEllipse(size, d.ax, d.ay, x, y) : maskPolygon(size, d.points);
    this.doc.selection = combineMask(d.baseMask, shape, d.mode, size);
  }

  // ---- 選択・クリップボード・画像の操作 ----

  /** 浮いた選択を確定する（1 手）。 */
  commitFloating(): boolean {
    if (!this.doc.floating) return false;
    this.begin();
    dropFloating(this.doc);
    this.commit(t('選択範囲の確定'));
    this.onChange();
    return true;
  }

  private step(label: string, change: () => boolean | void): boolean {
    if (this.drag) return false;
    // 絵を書き換える操作は、置いているもの（スタンプ・文字）を先に確定してから行う
    this.commitPlaced();
    this.arrow = null;
    this.begin();
    const r = change();
    this.commit(label);
    this.onChange();
    return r !== false;
  }

  selectAllPixels(): void {
    this.step(t('すべて選択'), () => {
      dropFloating(this.doc);
      selectAll(this.doc);
    });
  }

  clearSelection(): void {
    if (!this.doc.selection) return;
    this.step(t('選択を解除'), () => {
      dropFloating(this.doc);
      deselect(this.doc);
    });
  }

  /** 選択範囲を反転する（選択がなければ何もしない）。 */
  invertSelectionMask(): void {
    if (!this.doc.selection) return;
    this.step(t('選択範囲の反転'), () => invertSelection(this.doc));
  }

  deleteSelected(): void {
    if (!this.doc.selection) return;
    this.step(t('削除'), () => {
      deleteSelection(this.doc);
    });
  }

  /** 選択範囲（なければ絵の全体）を反転・回転する。 */
  transform(kind: TransformKind): void {
    const labels: Record<TransformKind, string> = { flipH: t('左右反転'), flipV: t('上下反転'), rotateCw: t('右へ 90° 回転'), rotateCcw: t('左へ 90° 回転') };
    this.step(labels[kind], () => transformContent(this.doc, kind));
    const f = this.doc.floating;
    if (f && (kind === 'rotateCw' || kind === 'rotateCcw') && (f.x < 0 || f.y < 0 || f.x + f.pixels.width > this.doc.size || f.y + f.pixels.height > this.doc.size)) this.onAnnounce(t('回した選択が絵からはみ出しています。はみ出した部分は、確定すると消えます'));
  }

  /** 選択範囲（なければ全体）に、色の変更を適用する。 */
  applyColor(label: string, op: ColorOp): void {
    this.step(label, () => {
      applyColorOp(this.doc, op);
    });
  }

  /** 浮いた選択があり、その形が全部キャンバスの外にあるか（確定すると選択が消え、縁取り・影の対象が全体になってしまう）。 */
  get floatingOutside(): boolean {
    const f = this.doc.floating;
    if (!f) return false;
    return maskBounds(placeMask(f.mask, f.pixels.width, f.pixels.height, f.x, f.y, this.doc.size), this.doc.size) === null;
  }

  /** 選択範囲（なければ全体）に、縁取り・影を適用する（1 手）。断ったとき（浮いた選択が全部絵の外）は false。選択の外にもはみ出して書く。浮いた選択は先に確定する（SPEC §27.3）。 */
  applyEffect(label: string, op: PixelOp): boolean {
    if (this.floatingOutside) {
      this.onAnnounce(t('動かした選択が絵の外に出ているので、縁取り・影は付けられません'));
      return false;
    }
    this.step(label, () => {
      applyEffectOp(this.doc, op);
    });
    return true;
  }

  /**
   * 縁取り・影を、作業中のレイヤーの**下の新しいレイヤー**に作る（1 手。SPEC §31.15）。レイヤーの名前は name（重なれば番号を付ける）。レシピは持たない。
   * 断ったとき（浮いた選択が全部絵の外・8 枚ある・付ける中身がない）は false（理由は、見える形でも知らせる）。選択があれば、その範囲の中身から作る。
   */
  applyEffectToNewLayer(label: string, make: EffectLayerMaker, name: string): boolean {
    if (this.floatingOutside) {
      this.onAnnounce(t('動かした選択が絵の外に出ているので、縁取り・影は付けられません'));
      return false;
    }
    return this.layerStep(label, () => {
      if (layerCount(this.doc) >= MAX_LAYERS) return 'max';
      const px = make(clonePixels(target(this.doc)), this.doc.selection);
      if (isBlank(px)) return 'empty';
      const layers = ensureLayers(this.doc, IMPLICIT_LAYER_ID, this.implicitName());
      const layer: Layer = { id: this.nextLayerId++, name: this.uniqueName(layers, name), pixels: px, visible: true, opacity: 100, recipe: null };
      // 作業中のレイヤーの下（作業中のレイヤーはそのまま）
      return insertLayer(this.doc, this.doc.active ?? 0, layer, false);
    }, { done: () => t('レイヤー「{name}」を作りました', { name }) });
  }

  /** プレビュー中の色の変更・縁取り・影を、そのまま適用する（［完了］のときに使う）。プレビューがなければ何もしない。 */
  commitPreview(label: string): void {
    const op = this.preview;
    if (!op) return;
    const toNew = this.previewNew;
    if (toNew) this.applyEffectToNewLayer(label, toNew.make, toNew.name);
    else if (this.previewEffect) this.applyEffect(label, op);
    else this.applyColor(label, op);
  }

  /** 色の変更のプレビューを出す（null で消す）。適用はしない。 */
  setPreview(op: ColorOp | null): void {
    // 先に確定する（確定が begin() を通ってプレビューを捨てるので、プレビューを置く前に行う）
    if (op) this.commitPlaced();
    this.preview = op;
    this.previewNew = null;
    this.previewEffect = false;
    this.onChange();
  }

  /**
   * 縁取り・影のプレビューを出す（null で消す）。適用はしない。
   * 浮いた選択があるときは、持ち上げた囲みで切れないよう、先に確定する（1 手。プレビューより前に行う：確定がプレビューを捨てるため）。
   * 縁取り・影は選択の外にもはみ出すので、確定した位置の選択範囲を「元にする中身」として使う。
   */
  setEffectPreview(op: PixelOp | null, newLayer: { make: EffectLayerMaker; name: string } | null = null): void {
    if (op) this.commitPlaced();
    // 新しいレイヤーに作るのに、8 枚ある：プレビューは出さず、理由を見える形で知らせる
    if (op && newLayer && layerCount(this.doc) >= MAX_LAYERS) {
      this.preview = null;
      this.previewNew = null;
      this.previewEffect = false;
      this.refuse(this.refusalText('max', ''), 'max');
      this.onChange();
      return;
    }
    if (op && this.doc.floating && !this.drag) {
      // 浮いたものが全部キャンバスの外へ出ていると、確定のあとに選択が消えて、全体が対象になってしまう。確定する前に判定して、確定せずに知らせる
      if (this.floatingOutside) {
        this.preview = null;
        this.previewNew = null;
        this.previewEffect = false;
        this.onAnnounce(t('動かした選択が絵の外に出ているので、縁取り・影は付けられません'));
        this.onChange();
        return;
      }
      this.commitFloating();
    }
    this.preview = op;
    this.previewNew = op ? newLayer : null;
    this.previewEffect = op !== null;
    this.onChange();
  }

  /** キャンバスの大きさを変える（16・32・64）。選択は外す。 */
  resizeCanvas(size: CanvasSize, mode: ResizeMode): void {
    if (size === this.doc.size) return;
    this.step(t('キャンバスの大きさ'), () => {
      dropFloating(this.doc);
      // 全レイヤーを同じ大きさにする（SPEC §31.13）
      mapAllPixels(this.doc, (px) => resizeSquare(px, size, mode));
      this.doc.size = size;
      this.setSettings({});
      this.doc.selection = null;
      // 大きさが変わったら、前回のカーソルの位置は対応しない。次に出すときは中央から
      this.lastCursor = null;
      // 対称の軸も、新しい大きさの中央へ
      this.mirrorAxis = centerAxis(size);
      this.axisFor = size;
      this.textStyle.px = clampTextPx(this.textStyle.px, size);
    });
  }

  /** 余白をカットして、同じ大きさの中央へ寄せる。 */
  trimMargins(): void {
    this.step(t('余白をカット'), () => {
      dropFloating(this.doc);
      // 全レイヤーの描かれた部分の和の囲みで決め、全レイヤーを同じだけ動かす（レイヤーごとに寄せると重なりがずれる）
      const plan = trimPlan(layerList(this.doc, '').map((l) => l.pixels));
      if (plan) mapAllPixels(this.doc, (px) => moveBox(px, plan));
    });
  }

  /** 選択範囲（なければ絵の全体）をコピーする。 */
  copy(): boolean {
    this.commitPlaced();
    const px = copySelection(this.doc) ?? flatten(this.doc);
    this.clipboard = px;
    this.clipboardFresh = true;
    this.onAnnounce(t('コピーしました'));
    return true;
  }

  cut(): boolean {
    if (!this.doc.selection && !this.doc.floating) return false;
    this.copy();
    this.deleteSelected();
    return true;
  }

  /** 画像を浮いた選択として貼り付ける（選択ツールに替わる）。 */
  pastePixels(px: Pixels): void {
    if (this.drag) return;
    this.step(t('貼り付け'), () => {
      pasteAsFloating(this.doc, px);
    });
    this.tool = 'select';
    this.onAnnounce(t('貼り付けました。ドラッグで動かし、Enter で確定します'));
    this.onChange();
  }

  pasteInternal(): boolean {
    if (!this.clipboard) return false;
    this.pastePixels(this.clipboard);
    return true;
  }

  // ---- レイヤー（SPEC §31.12）。どの操作も、置いているもの・浮いた選択を先に作業中のレイヤーへ確定し、プレビューを捨て、カーソルを消してから行う ----

  /** 「レイヤー 1」（1 枚の絵を、初めてレイヤーとして扱うときの名前）。 */
  private implicitName(): string {
    return t('レイヤー {n}', { n: 1 });
  }

  private freeName(layers: readonly Layer[]): string {
    return freeLayerName(layers.map((l) => l.name), (n) => t('レイヤー {n}', { n }));
  }

  /** base がほかのレイヤーの名前と重なるなら、「base 2」「base 3」…にする（重ならなければそのまま。64 文字に収める）。 */
  private uniqueName(layers: readonly Layer[], base: string): string {
    const used = new Set(layers.map((l) => l.name));
    if (!used.has(base)) return base;
    for (let n = 2; ; n++) {
      const name = cleanLayerName(`${base} ${n}`);
      if (!used.has(name)) return name;
    }
  }

  /** レイヤーの枚数（レイヤーのない絵は 1）。 */
  get layerTotal(): number {
    return layerCount(this.doc);
  }

  /** 作業中のレイヤーの番号（下から数えて 0 始まり）。 */
  get activeLayer(): number {
    return this.doc.active ?? 0;
  }

  /** 作業中のレイヤーが非表示（か不透明度 0）か。描いても、見えない。 */
  get activeInvisible(): boolean {
    const l = this.layerRows[this.activeLayer];
    return !!l && (!l.visible || l.opacity === 0);
  }

  /** 置いているものが、非表示の作業中のレイヤーに確定されるとき（置き先がオフか、8 枚ある）の、置くときの読み上げに添える注意。 */
  private invisiblePlaceNote(): string {
    const pl = this.doc.placed;
    if (!pl || !this.activeInvisible) return '';
    return !this.placeToNewLayer || layerCount(this.doc) >= MAX_LAYERS ? ` ${t('作業中のレイヤーは非表示（か不透明度 0）なので、確定しても見えません')}` : '';
  }

  /** 描き始めに、作業中のレイヤーが見えないことを、1 回だけ知らせる（状態から決める：同じレイヤーでは続けて出さず、切り替え・表示にしたら解除）。 */
  private noteInvisible(): void {
    if (!this.activeInvisible) {
      this.invisibleNoted = null;
      return;
    }
    const l = this.layerRows[this.activeLayer]!;
    if (this.invisibleNoted === l.id) return;
    this.invisibleNoted = l.id;
    this.onAnnounce(t('作業中のレイヤー「{name}」は、非表示（か不透明度 0）です。描いても見えません', { name: l.name }));
  }

  /** 一覧に出すレイヤー（下から上の順。レイヤーのない絵は、1 枚の絵を 1 枚のレイヤーとして）。 */
  get layerRows(): readonly Layer[] {
    return layerList(this.doc, this.implicitName());
  }

  /** 直前に断ったレイヤーの操作の理由（そのあと何かが変わっていたら null。古い断りが残らない）。 */
  get layerNote(): string | null {
    return this.refusal && this.refusal.stamp === this.stamp() ? this.refusal.text : null;
  }

  /** 状態の印（履歴の数・やり直しの有無・レイヤーの並びと表示・作業中）。断りが、状態が変わったら消えるようにするためのもの。 */
  private stamp(): string {
    const l = this.doc.layers;
    return `${this.history.count}|${this.history.canRedo}|${l ? l.map((x) => `${x.id}${x.visible ? 1 : 0}`).join(',') : '-'}|${this.activeLayer}`;
  }

  private refuse(text: string, kind: LayerRefusal | 'name'): void {
    this.refusal = { text, stamp: this.stamp(), kind };
    this.onAnnounce(text);
  }

  /** 直前に断った操作の種類（layerNote が null のときは null）。縁取り・影の欄が、自分に関わる断りだけを出すのに使う。 */
  get layerRefusalKind(): LayerRefusal | 'name' | null {
    return this.layerNote !== null ? this.refusal!.kind : null;
  }

  private refusalText(r: LayerRefusal, edge: string): string {
    switch (r) {
      case 'max': return t('レイヤーは 8 枚までです。下と結合するか、削除してから足してください');
      case 'last': return t('最後の 1 枚のレイヤーは消せません');
      case 'hidden': return t('非表示のレイヤーがあるため結合できません。表示するか、削除してから結合してください');
      case 'empty': return t('縁取り・影を付ける中身がありません');
      case 'edge': return edge;
    }
  }

  /** レイヤーの id から、いまの番号（なければ -1）。確定でレイヤーが差し込まれると、番号は 1 つずれるので、操作は id で追う。 */
  private indexOfId(id: number | undefined): number {
    return id === undefined ? -1 : this.layerRows.findIndex((l) => l.id === id);
  }

  /** index のレイヤーの id（なければ undefined）。確定の前に控える。 */
  private idAt(index: number): number | undefined {
    return this.layerRows[index]?.id;
  }

  /**
   * 不透明度の途中の手・置いているもの・浮いた選択を、先に確定する。置いているものが新しいレイヤーになると、上のレイヤーの番号が 1 つずれる
   * （呼び出し側が確定の前に決めた番号は、ずれた別のレイヤーを指す）。確定の前に作業中だったレイヤーを、確定のあとも作業中に戻す
   * （「作業中のレイヤーに対する操作」が、確定で入った新しいレイヤーに効かないように。SPEC §31.12）。
   */
  /** 置いているもの・浮いた選択・不透明度の途中を確定し、作業中のレイヤーはそのままにする（画面が、確かめる前に呼ぶ）。 */
  commitPending(): void {
    this.settleKeepActive();
    this.onChange();
  }

  private settleKeepActive(): void {
    const keep = this.idAt(this.activeLayer);
    this.settle();
    const at = this.indexOfId(keep);
    if (at >= 0 && at !== this.activeLayer) {
      this.doc.active = at;
      link(this.doc);
    }
  }

  private settle(): void {
    this.endOpacity();
    this.commitPlaced();
    if (this.doc.floating) this.commitFloating();
  }

  /**
   * レイヤーを変える 1 手。先に、置いているもの（スタンプ・文字）と浮いた選択を作業中のレイヤーに確定する（それぞれ 1 手。SPEC §31.12）。
   * change が断り（LayerRefusal）を返したら、何も変えず（change の途中の書き換えも戻す）、履歴に積まず、理由を見える形で知らせる。
   */
  private layerStep(label: string, change: () => LayerRefusal | null, opts: { edge?: string; done?: () => string } = {}): boolean {
    if (this.drag) return false;
    this.settleKeepActive();
    this.arrow = null;
    this.placedMerge = null;
    this.refusal = null;
    this.invisibleNoted = null;
    this.begin();
    const r = change();
    if (r) {
      // 断った（change が書き換え始めていても戻す）。履歴には積まない
      restoreDoc(this.doc, this.before!);
      this.before = null;
      this.refuse(this.refusalText(r, opts.edge ?? ''), r);
      this.onChange();
      return false;
    }
    this.commit(label);
    if (opts.done) this.onAnnounce(opts.done());
    this.onChange();
    return true;
  }

  /** 作業中のレイヤーの上に、空のレイヤーを足して、作業中にする。 */
  addLayer(): boolean {
    let name = '';
    return this.layerStep(t('レイヤーを追加'), () => {
      if (layerCount(this.doc) >= MAX_LAYERS) return 'max';
      const layers = ensureLayers(this.doc, IMPLICIT_LAYER_ID, this.implicitName());
      name = this.freeName(layers);
      return insertLayer(this.doc, (this.doc.active ?? 0) + 1, blankLayer(this.nextLayerId++, name, this.doc.size), true);
    }, { done: () => t('レイヤー「{name}」を足しました', { name }) });
  }

  duplicateLayer(): boolean {
    let name = '';
    return this.layerStep(t('レイヤーを複製'), () => {
      if (layerCount(this.doc) >= MAX_LAYERS) return 'max';
      const layers = ensureLayers(this.doc, IMPLICIT_LAYER_ID, this.implicitName());
      const src = layers[this.doc.active ?? 0]!;
      name = this.uniqueName(layers, cleanLayerName(t('{name} のコピー', { name: src.name })));
      return duplicateLayer(this.doc, this.doc.active ?? 0, this.nextLayerId++, name);
    }, { done: () => t('レイヤー「{name}」を複製しました', { name }) });
  }

  /** 作業中のレイヤーを消す（最後の 1 枚は消せない）。中身があるときに確かめるのは、画面の側（isLayerBlank で調べる）。 */
  deleteLayer(index = this.activeLayer): boolean {
    let name = '';
    const id = this.idAt(index);
    return this.layerStep(t('レイヤーを削除'), () => {
      if (layerCount(this.doc) < 2) return 'last';
      const at = this.indexOfId(id);
      if (at < 0) return 'edge';
      name = this.doc.layers![at]?.name ?? '';
      return removeLayer(this.doc, at);
    }, { done: () => t('レイヤー「{name}」を削除しました', { name }) });
  }

  /** index のレイヤーに、中身がない（完全に透明）か。 */
  isLayerBlank(index: number): boolean {
    const l = this.layerRows[index];
    return !l || isBlank(l.pixels);
  }

  /** 作業中のレイヤーを、上（+1）か下（−1）へ動かす。 */
  moveLayer(dir: -1 | 1): boolean {
    return this.layerStep(dir === 1 ? t('レイヤーを上へ') : t('レイヤーを下へ'), () => (this.doc.layers ? moveLayer(this.doc, this.doc.active ?? 0, dir) : 'edge'), {
      edge: dir === 1 ? t('これより上には動かせません') : t('これより下には動かせません'),
      done: () => (dir === 1 ? t('レイヤーを上へ動かしました（上から {n} 番目）', { n: this.layerTotal - this.activeLayer }) : t('レイヤーを下へ動かしました（上から {n} 番目）', { n: this.layerTotal - this.activeLayer })),
    });
  }

  /** 作業中のレイヤーを、すぐ下のレイヤーに結合する。 */
  mergeDownLayer(): boolean {
    return this.layerStep(t('下のレイヤーと結合'), () => (this.doc.layers ? mergeDown(this.doc, this.doc.active ?? 0) : 'edge'), {
      edge: t('いちばん下のレイヤーは、下に結合できません'),
      done: () => t('下のレイヤーと結合しました'),
    });
  }

  /** すべてのレイヤーを 1 枚にする。 */
  mergeAllLayers(): boolean {
    return this.layerStep(t('すべてのレイヤーを結合'), () => (this.doc.layers ? mergeAll(this.doc) : 'edge'), {
      edge: t('結合するレイヤーがありません'),
      done: () => t('すべてのレイヤーを 1 枚に結合しました'),
    });
  }

  /** index のレイヤーの名前を変える（空・同じ名前なら何もしない。64 文字・制御文字なしに整える）。 */
  renameLayer(index: number, name: string): boolean {
    const clean = cleanLayerName(name).trim();
    const cur = this.layerRows[index];
    if (!cur) return false;
    if (clean === '') {
      this.refuse(t('レイヤーの名前を空にはできません'), 'name');
      this.onChange();
      return false;
    }
    if (clean === cur.name) return true;
    const id = cur.id;
    return this.layerStep(t('レイヤーの名前を変更'), () => {
      const layers = ensureLayers(this.doc, IMPLICIT_LAYER_ID, this.implicitName());
      const at = this.indexOfId(id);
      if (at < 0) return 'edge';
      layers[at]!.name = clean;
      return null;
    }, { done: () => t('名前を「{name}」に変えました', { name: clean }) });
  }

  /** index のレイヤーの表示・非表示を切り替える（出力が変わるので、1 手）。 */
  toggleLayerVisible(index: number): boolean {
    const id = this.idAt(index);
    if (id === undefined) return false;
    let now = true;
    return this.layerStep(t('レイヤーの表示の切り替え'), () => {
      const layers = ensureLayers(this.doc, IMPLICIT_LAYER_ID, this.implicitName());
      const at = this.indexOfId(id);
      if (at < 0) return 'edge';
      now = !layers[at]!.visible;
      layers[at]!.visible = now;
      return null;
    }, { done: () => (now ? t('レイヤーを表示しました') : t('レイヤーを非表示にしました。完了した絵には入りません')) });
  }

  /**
   * index のレイヤーの不透明度（0〜100）。final が false の間（スライダーを動かしている間）は、見た目だけを変えて履歴に積まず、
   * final が true（離したとき）か、ほかの操作が始まったとき（begin）に、1 手にまとめる（SPEC §31.12）。
   */
  setLayerOpacity(index: number, value: number, final: boolean): boolean {
    const id = this.idAt(index);
    if (this.drag || id === undefined) return false;
    const v = clamp(Math.round(value), 0, 100);
    if (this.opacityLabel === null) {
      if (this.layerRows[index]!.opacity === v && final) return true;
      this.settleKeepActive();
      this.arrow = null;
      this.placedMerge = null;
      this.refusal = null;
      this.invisibleNoted = null;
      this.begin();
      this.opacityLabel = t('レイヤーの不透明度');
    }
    const layers = ensureLayers(this.doc, IMPLICIT_LAYER_ID, this.implicitName());
    const at = this.indexOfId(id);
    if (at < 0) return false;
    layers[at]!.opacity = v;
    // 離したときは、先に 1 手にまとめてから画面を合わせる（元に戻すの表示に、この手が出る）
    if (final) this.endOpacity();
    this.onChange();
    return true;
  }

  /** 不透明度を動かしている最中か（画面のスライダーを、状態に合わせて書き戻さないための印）。 */
  get opacityPending(): boolean {
    return this.opacityLabel !== null;
  }

  /** 動かしていた不透明度を 1 手にする（何もなければ何もしない）。 */
  private endOpacity(): void {
    const label = this.opacityLabel;
    if (label === null) return;
    this.opacityLabel = null;
    this.commit(label);
  }

  /**
   * 作業中のレイヤーを替える。履歴の 1 手にはしない（選択と同じ「見ている場所」の切り替えで、元に戻すを消費しないため。SPEC §31.12）：
   * 戻す・やり直すと、その手を作ったときの作業中のレイヤーに戻る。置いているもの・浮いた選択は、替える前のレイヤーに確定し（それぞれ 1 手）、
   * プレビューは捨て、キーボードのカーソルも消す。
   */
  selectLayer(index: number): boolean {
    if (this.drag) return false;
    // 確定でレイヤーが差し込まれると番号がずれるので、替える先は id で追う
    const id = this.idAt(index);
    if (id === undefined) return false;
    if (index === this.activeLayer) return true;
    this.settle();
    this.dropPreview();
    this.setCursor(null);
    this.arrow = null;
    this.placedMerge = null;
    this.refusal = null;
    this.invisibleNoted = null;
    const at = this.indexOfId(id);
    if (at < 0) return false;
    this.doc.active = at;
    link(this.doc);
    this.onAnnounce(t('作業中のレイヤー：{name}', { name: this.layerRows[at]!.name }));
    this.onChange();
    return true;
  }

  /** Alt+[ ／ Alt+] ：作業中のレイヤーを、下（−1）・上（+1）のものに替える。端では何もしない。 */
  stepLayer(dir: -1 | 1): boolean {
    if (this.drag) return false;
    // 替える先は、確定の前の並びで決める（確定で「スタンプ」が差し込まれても、そこには止まらない。一覧の矢印と同じ行き先）。端なら、何も確定せず知らせるだけ
    const to = this.activeLayer + dir;
    if (to < 0 || to >= this.layerTotal) {
      this.onAnnounce(dir === 1 ? t('いちばん上のレイヤーです') : t('いちばん下のレイヤーです'));
      return true;
    }
    return this.selectLayer(to);
  }

  /**
   * ［完了］で返す内容。浮いた選択を確定した絵と、レイヤー（2 枚以上のときだけ）を、**同じ複製から**作る：
   * チャンクの合成と絵が、必ず同じ状態から作られる（SPEC §31.4 の不変条件）。1 枚（レイヤーなし・1 枚だけ）のときは layers は null（チャンクを書かない）。
   * untouched は、開いたときから見える絵もレイヤーの構成も変わっていないか（変わっていなければ、元のチャンクをバイト列のまま書き写せる）。
   */
  doneResult(): { pixels: Pixels; layers: ChunkLayers | null; untouched: boolean } {
    const copy: PaintDoc = { ...snapshotDoc(this.doc) };
    dropFloating(copy);
    const pixels = flatten(copy);
    const layers = copy.layers && copy.layers.length >= 2
      ? { active: copy.active ?? 0, layers: copy.layers.map((l) => ({ name: l.name, visible: l.visible, opacity: l.opacity, pixels: l.pixels, recipe: this.recipeFor(l) })) }
      : null;
    return { pixels, layers, untouched: !this.changed };
  }

  /**
   * 書き出すレシピ：開いたときから画素が変わっていないレイヤーだけ、レシピを残す（layers.ts の決まり：画素を直接描き換えたら null に戻す）。
   * 画素と合わないレシピを書くと、レシピから描き直す将来の版が、描き足した分を黙って捨ててしまう。開いたあとに作ったレイヤーは、もともと null。
   */
  private recipeFor(l: Layer): Layer['recipe'] {
    if (!l.recipe) return null;
    const first = this.initialLayers.find((x) => x.id === l.id);
    return first && equalPixels(first.pixels, l.pixels) ? l.recipe : null;
  }

  /** 見たままの絵（合成。選択があればその範囲の中）をコピーする（Ctrl+Shift+C）。浮いた選択があれば、その中身。 */
  copyVisible(): boolean {
    this.commitPlaced();
    const f = this.doc.floating;
    let px: Pixels;
    if (f) px = clonePixels(f.pixels);
    else {
      const flat = flatten(this.doc);
      const sel = this.doc.selection;
      const b = sel ? maskBounds(sel, this.doc.size) : null;
      if (!sel || !b) px = flat;
      else {
        px = createPixels(b.width, b.height);
        for (let y = 0; y < b.height; y++) {
          for (let x = 0; x < b.width; x++) {
            if (sel[(b.y + y) * this.doc.size + b.x + x] !== 0) setPixel(px, x, y, getPixel(flat, b.x + x, b.y + y));
          }
        }
      }
    }
    this.clipboard = px;
    this.clipboardFresh = true;
    this.onAnnounce(t('見たままの絵をコピーしました'));
    return true;
  }

  /** Esc：ドラッグの取り消し → 浮いた選択の確定 → 選択の解除 の順に、できることを 1 つだけする。何もなければ false。 */
  escape(): boolean {
    // 何も処理しなかった Esc（閉じる確認へ進む）では、カーソルに触らない。処理したときだけ、下の setCursor で消す
    const handled = this.escapeInner();
    if (handled) this.setCursor(null);
    return handled;
  }

  private escapeInner(): boolean {
    if (this.preview) {
      this.dropPreview();
      this.onChange();
      return true;
    }
    if (this.cancelDrag()) return true;
    // 置いているものがあれば確定する（空の文字は捨てる）。ドラッグ中の Esc は、上のドラッグの取り消しが先（SPEC §28.4）
    if (this.doc.placed) return this.commitPlaced();
    if (this.doc.floating) return this.commitFloating();
    if (this.doc.selection) {
      this.clearSelection();
      return true;
    }
    return false;
  }

  // ---- キー ----

  /** キー操作を処理する。処理したら true（呼び出し側が preventDefault する）。Ctrl+V は paste イベントで扱うので false。 */
  key(e: KeyInfo): boolean {
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (e.ctrl && !e.alt) {
      if (k === 'z') {
        if (e.shift) this.redo();
        else this.undo();
        return true;
      }
      if (k === 'y') {
        this.redo();
        return true;
      }
      if (k === 'a') {
        this.selectAllPixels();
        return true;
      }
      if (k === 'd') {
        this.clearSelection();
        return true;
      }
      if (k === 'c') {
        if (e.shift) this.copyVisible();
        else this.copy();
        return true;
      }
      // レイヤー（SPEC §31.12。ほかのキーとぶつからない：0.4.0〜0.5.x が使うのは Z・Y・A・D・C・X・V と矢印）
      if (k === 'n' && e.shift) return this.addLayer(), true;
      if (k === 'j' && !e.shift) return this.duplicateLayer(), true;
      if (k === 'e' && !e.shift) return this.mergeDownLayer(), true;
      if ((k === '[' || k === ']') && !e.shift) return this.moveLayer(k === ']' ? 1 : -1), true;
      if (k === 'x') return this.cut();
      if (k.startsWith('Arrow')) return this.arrowKey(k, e.shift, true);
      return false;
    }
    // Alt+[ ／ Alt+] ：作業中のレイヤーを下／上のものに替える
    if (e.alt && !e.ctrl && !e.shift && (k === '[' || k === ']')) return this.stepLayer(k === ']' ? 1 : -1);
    if (e.ctrl || e.alt) return false;
    if (k === 'Delete' || k === 'Backspace') {
      if (this.doc.placed) return this.discardPlaced();
      if (!this.doc.selection) return false;
      this.deleteSelected();
      return true;
    }
    if (k === 'Enter') {
      if (this.doc.placed) return this.commitPlaced();
      if (this.commitFloating()) return true;
      return this.kbdDown(e);
    }
    if (k === ' ') return this.kbdDown(e);
    if (k.startsWith('Arrow')) return this.arrowKey(k, e.shift, false);
    // 置いているものがあるときの [ ] は、ペンの太さではなく、置いているものの大きさ（Shift で 4）
    if (this.doc.placed && (k === '[' || k === ']' || k === '{' || k === '}')) return this.stepPlacedSize(k === '[' || k === '{' ? -1 : 1, e.shift || k === '{' || k === '}' ? 4 : 1);
    if (this.doc.placed?.kind === 'stamp' && (k === ',' || k === '.' || k === '<' || k === '>')) return this.stepStampAngle(k === ',' || k === '<' ? -1 : 1, e.shift || k === '<' || k === '>' ? 1 : 15);
    if (k === '[' || k === ']') return e.shift ? this.stepSizePreset(k === '[' ? -1 : 1) : this.adjustSize(k === '[' ? -1 : 1);
    // 日本語・US 配列では Shift+[ ] が { } になる
    if (k === '{' || k === '}') return this.stepSizePreset(k === '{' ? -1 : 1);
    if (k === 'y' && !e.shift) {
      this.cycleMirror();
      return true;
    }
    if (k === '/' && !e.shift) {
      this.toggleLockAlpha();
      return true;
    }
    if (e.shift && k === 'g') {
      this.setTool('gradient');
      return true;
    }
    if (e.shift && (k === 'm' || k === 'l')) {
      this.setTool(k === 'm' ? 'ellipseSelect' : 'lasso');
      return true;
    }
    if (e.shift) return false;
    const tools: Record<string, ToolId> = { p: 'pencil', b: 'brush', e: 'eraser', g: 'fill', i: 'picker', s: 'stamp', t: 'text', l: 'line', r: 'rect', o: 'ellipse', m: 'select', w: 'wand' };
    const next = tools[k];
    if (next) {
      this.setTool(next);
      return true;
    }
    if (k === 'x') {
      this.swapColors();
      return true;
    }
    if (k === 'd') {
      this.resetColors();
      return true;
    }
    return false;
  }

  /** キーを離したとき。Enter・Space で始めたキーボードの描画を終える。 */
  keyUp(key: string): boolean {
    if ((key !== 'Enter' && key !== ' ') || !this.kbdActive) return false;
    this.kbdActive = false;
    const c = this.cursorPos ?? this.lastCursor ?? { x: 0, y: 0 };
    this.pointerUp({ x: c.x, y: c.y, button: 0, shift: this.kbdShift, alt: false, ctrl: false });
    return true;
  }

  /** マウスがキャンバスの上を動いた：キーボードのカーソルを消す（画面からも消える）。 */
  dropCursor(): void {
    this.setCursor(null);
  }

  /** キーボードのカーソルを変える唯一の入口。変わったら onChange（再描画）を呼ぶ。 */
  private setCursor(pos: { x: number; y: number } | null): void {
    const cur = this.cursorPos;
    if (cur === pos || (cur && pos && cur.x === pos.x && cur.y === pos.y)) return;
    if (cur) this.lastCursor = cur;
    this.cursorPos = pos;
    if (pos) this.lastCursor = pos;
    this.onChange();
  }

  /** カーソルを出す（前回の位置があればそこ、なければ絵の中央）。位置と色を読み上げる。 */
  private showCursor(): void {
    const mid = Math.floor(this.doc.size / 2);
    const from = this.lastCursor ?? { x: mid, y: mid };
    const size = this.doc.size;
    this.setCursor({ x: clamp(from.x, 0, size - 1), y: clamp(from.y, 0, size - 1) });
    this.announceCursor();
  }

  private announceCursor(): void {
    const c = this.cursorPos;
    if (!c) return;
    const hex = rgbaToHex(sampleDoc(this.doc, c.x, c.y));
    this.onAnnounce(t('x {x}、y {y}、{color}', { x: c.x, y: c.y, color: hex ?? t('透明') }));
  }

  /** キーボードの描画を、いまの位置で確定して終える（ウィンドウが離れたとき・マウスが押されたとき）。 */
  releaseKeyboard(): void {
    if (!this.kbdActive) return;
    this.kbdActive = false;
    const c = this.cursorPos ?? this.lastCursor ?? { x: 0, y: 0 };
    this.pointerUp({ x: c.x, y: c.y, button: 0, shift: this.kbdShift, alt: false, ctrl: false });
  }

  /**
   * Enter・Space：カーソルが出ていなければ、カーソルを出すだけで、ツールは使わない（見えない場所に描かないため）。
   * 出ていれば、その位置でいまのツールを使い始める（離すまでがドラッグ。矢印で動かすと線になる）。
   */
  private kbdDown(e: KeyInfo): boolean {
    if (e.repeat) return true;
    if (this.drag || this.kbdActive) return true;
    if (!this.cursorPos) {
      this.showCursor();
      return true;
    }
    const c = this.cursorPos;
    this.kbdShift = e.shift;
    this.kbdStarting = true;
    try {
      this.pointerDown({ x: c.x, y: c.y, button: 0, shift: e.shift, alt: false, ctrl: false });
    } finally {
      this.kbdStarting = false;
    }
    // 塗りつぶし・自動選択のように、押した瞬間に終わるツールは、離すまで続ける描画がない
    this.kbdActive = this.drag !== null;
    return true;
  }

  /** キーボードのカーソルを動かす（出ていなければ、前回の位置か中央から）。描いている途中なら、そこまで線を引く。 */
  moveCursor(dx: number, dy: number, shift = false): void {
    const mid = Math.floor(this.doc.size / 2);
    const c = this.cursorPos ?? this.lastCursor ?? { x: mid, y: mid };
    const size = this.doc.size;
    this.setCursor({ x: clamp(c.x + dx, 0, size - 1), y: clamp(c.y + dy, 0, size - 1) });
    const n = this.cursorPos!;
    if (this.kbdActive) this.kbdShift = shift;
    if (this.kbdActive) this.pointerMove({ x: n.x, y: n.y, button: 0, shift, alt: false, ctrl: false });
    this.announceCursor();
    this.onChange();
  }

  /** 矢印：描いている途中か Ctrl ならカーソルを動かし、選択があれば選択範囲を動かし、なければカーソルを動かす。 */
  private arrowKey(key: string, shift: boolean, ctrl: boolean): boolean {
    const step = shift ? 4 : 1;
    const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
    const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0;
    // 置いているものがあるときの矢印は、それを動かす（キーボードのカーソルは出さない。カーソルを使うときは Ctrl＋矢印）
    if (this.doc.placed && !this.kbdActive && !ctrl) {
      if (this.drag) return true;
      return this.nudgePlaced(dx, dy);
    }
    if (this.kbdActive || ctrl || !this.doc.selection) {
      if (this.drag && !this.kbdActive) return true;
      this.moveCursor(dx, dy, shift);
      return true;
    }
    return this.arrowMove(key, shift);
  }

  /** 矢印キーで選択を 1 画素（Shift で 4 画素）動かす。連続して押した分は 1 手にまとめる。 */
  private arrowMove(key: string, shift: boolean): boolean {
    if (this.drag || !this.doc.selection) return false;
    this.endOpacity();
    const step = shift ? 4 : 1;
    const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
    const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0;
    this.dropPreview();
    this.setCursor(null);
    const merge = this.arrow !== null && this.arrow.key === key && this.now() - this.arrow.at < ARROW_MERGE_MS && this.history.last === this.arrow.entry;
    const before = merge ? null : snapshotDoc(this.doc);
    if (!this.doc.floating && !liftSelection(this.doc, false)) return true;
    const f = this.doc.floating!;
    setFloatingPos(this.doc, f.x + dx, f.y + dy);
    const after = snapshotDoc(this.doc);
    if (merge) this.history.amendLast(after);
    else if (before) {
      this.history.push({ label: t('選択範囲の移動'), before, after });
    }
    this.arrow = { at: this.now(), key, entry: this.history.last };
    this.onChange();
    return true;
  }
}

export function toolName(id: ToolId): string {
  switch (id) {
    case 'pencil': return t('鉛筆');
    case 'brush': return t('ブラシ');
    case 'eraser': return t('消しゴム');
    case 'fill': return t('塗りつぶし');
    case 'gradient': return t('グラデーション');
    case 'picker': return t('スポイト');
    case 'line': return t('直線');
    case 'rect': return t('四角形');
    case 'ellipse': return t('楕円');
    case 'select': return t('四角形の選択');
    case 'ellipseSelect': return t('楕円の選択');
    case 'lasso': return t('なげなわ');
    case 'wand': return t('自動選択');
    case 'stamp': return t('スタンプ');
    case 'text': return t('文字');
  }
}
