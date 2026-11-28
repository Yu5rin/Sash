// 手ぶれ補正：ストロークの点列を整えてから、カバレッジにする（SPEC §26.3）。時間を使わない、決まった計算だけ。DOM に触らない。
// 「なめらかさ」（stroke.ts の SmoothLevel。縁のぼやけ）とは別の設定。ここでは、筆先が通る道筋そのものをなめらかにする。
//
// 方式：糸で引く（lazy brush）→ 直近の点の移動平均。
//   筆先は、ポインタから半径 R（絵の画素の単位）以上離れたときだけ、その差の分だけ動く。R の内側の細かい揺れは、筆先に伝わらない。
//   そのあと、筆先の直近 N 点の平均を取って、折れ線の角を丸める。
//   描く位置はポインタより少し遅れる。そこで、ストロークの終わりには、必ず離した位置まで引く（end）。

export type StabilizerLevel = 0 | 1 | 2 | 3;
export const STABILIZER_LEVELS: readonly StabilizerLevel[] = [0, 1, 2, 3];

/** 糸の半径（絵の画素）。0＝なし。 */
export const STABILIZER_RADIUS: Readonly<Record<StabilizerLevel, number>> = { 0: 0, 1: 0.6, 2: 1.2, 3: 2.4 };
/** 移動平均の点の数。1＝平均しない。 */
export const STABILIZER_WINDOW: Readonly<Record<StabilizerLevel, number>> = { 0: 1, 1: 3, 2: 5, 3: 8 };

export function normStabilizer(v: number | undefined): StabilizerLevel {
  if (!v || !Number.isFinite(v)) return 0;
  return Math.min(3, Math.max(0, Math.round(v))) as StabilizerLevel;
}

export interface Pt {
  x: number;
  y: number;
}

/**
 * 1 回のストローク分の補正。begin で始点を渡し、move で点を渡すたびに補正後の位置を受け取り、end で終点（離した位置）を渡す。
 * 座標は小数のまま渡す（切り捨てるのは、受け取った側）。level 0 は何もしない（そのまま返す）。
 */
export class Stabilizer {
  private readonly radius: number;
  private readonly window: number;
  private brush: Pt = { x: 0, y: 0 };
  private recent: Pt[] = [];

  constructor(readonly level: StabilizerLevel) {
    this.radius = STABILIZER_RADIUS[level];
    this.window = STABILIZER_WINDOW[level];
  }

  begin(x: number, y: number): Pt {
    this.brush = { x, y };
    this.recent = [{ x, y }];
    return { x, y };
  }

  move(x: number, y: number): Pt {
    if (this.level === 0) return { x, y };
    const dx = x - this.brush.x;
    const dy = y - this.brush.y;
    const d = Math.hypot(dx, dy);
    if (d > this.radius) {
      // 糸の長さ R を保つ位置まで、ポインタのほうへ引かれる
      const k = (d - this.radius) / d;
      this.brush = { x: this.brush.x + dx * k, y: this.brush.y + dy * k };
    }
    this.recent.push({ ...this.brush });
    if (this.recent.length > this.window) this.recent.shift();
    let sx = 0;
    let sy = 0;
    for (const p of this.recent) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / this.recent.length, y: sy / this.recent.length };
  }

  /** ストロークの終わり：離した位置そのものを返す（遅れた分は、呼び出し側が、直前の位置からここまで線で引く）。 */
  end(x: number, y: number): Pt {
    this.brush = { x, y };
    this.recent = [{ x, y }];
    return { x, y };
  }
}

/** 点列に補正をかけた結果（テスト・検討用）。始点と終点は入力のまま。 */
export function stabilizePath(points: readonly Pt[], level: StabilizerLevel): Pt[] {
  if (points.length === 0) return [];
  const s = new Stabilizer(level);
  const out: Pt[] = [s.begin(points[0]!.x, points[0]!.y)];
  for (let i = 1; i < points.length - 1; i++) out.push(s.move(points[i]!.x, points[i]!.y));
  if (points.length > 1) {
    const last = points.at(-1)!;
    out.push(s.end(last.x, last.y));
  }
  return out;
}
