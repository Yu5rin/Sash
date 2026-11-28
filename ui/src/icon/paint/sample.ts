// 太さ・筆先・硬さ・なめらかさの「実寸の見本」。いまの設定で描かれる線（または図形）を、実際の画素で作る。DOM に触らない。
// 設定を変えるたびに作り直して、小さな canvas に出す（paintPanels.ts）。キャンバスと同じ関数で描くので、描いた結果と食い違わない。

import type { Rgba } from './color';
import { createPixels, type Pixels } from './pixels';
import type { ToolId, ToolSettings } from './session';
import {
  ellipseCoverage, lineCoverage, newCoverage, rectCoverage, renderCoverage, strokeBrushLine, strokePencilLine,
} from './stroke';

/** 見本の一辺（画素）。 */
export const SAMPLE_SIZE = 40;

/** そのツールの見本。大きさを持たないツールは null。 */
export function strokeSample(tool: ToolId, s: ToolSettings, color: Rgba): Pixels | null {
  const n = SAMPLE_SIZE;
  const px = createPixels(n, n);
  const opacity = s.opacity;
  const lock = false;
  if (tool === 'pencil' || tool === 'eraser' || tool === 'brush') {
    const cov = newCoverage(n);
    const pts: [number, number][] = [[6, 28], [14, 12], [24, 26], [34, 14]];
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1]!;
      const [x1, y1] = pts[i]!;
      if (tool === 'brush') strokeBrushLine(cov, n, x0, y0, x1, y1, { size: s.brushSize, hardness: s.hardness, smooth: s.smooth });
      else strokePencilLine(cov, n, x0, y0, x1, y1, { size: s.size, round: s.round });
    }
    renderCoverage(px, cov, color, tool === 'brush' || tool === 'pencil' ? opacity : 100, null, lock);
    return px;
  }
  if (tool === 'line') {
    renderCoverage(px, lineCoverage(n, 6, 30, 34, 10, s.shapeWidth, s.smooth), color, opacity, null, lock);
    return px;
  }
  if (tool === 'rect' || tool === 'ellipse') {
    const cov = tool === 'rect' ? rectCoverage(n, 6, 8, 33, 31, s.shapeWidth, s.smooth) : ellipseCoverage(n, 6, 8, 33, 31, s.shapeWidth, s.smooth);
    if (s.shapeFill !== 'outline') renderCoverage(px, cov.fill, s.shapeFill === 'fill' ? color : { ...color, a: Math.round(color.a * 0.35) }, opacity, null, lock);
    if (s.shapeFill !== 'fill') renderCoverage(px, cov.outline, color, opacity, null, lock);
    return px;
  }
  return null;
}
