import { PNG } from 'pngjs';
import type { LayoutPage, StrokeGroup } from '../compilation.types.js';

export interface PngPageOptions {
  /** Pixels per millimetre of the sheet. */
  pxPerMm: number;
  /** Pen line width on the sheet. */
  penWidthMm: number;
  /** Notebook cells drawn under the writing, in mm (absent → plain sheet). */
  gridCellMm?: number;
}

const PAPER: readonly [number, number, number] = [255, 255, 255];
const GRID: readonly [number, number, number] = [196, 214, 232];
const INK: readonly [number, number, number] = [27, 60, 140];

/**
 * Raster picture of one page as the plotter will write it: the strokes of
 * the compiled handwriting in blue ink on white paper (with notebook cells
 * for A5 media). For the client to see the result before paying — not a
 * production artifact.
 */
export function renderPagePng(
  page: LayoutPage,
  groups: StrokeGroup[],
  options: PngPageOptions,
): Buffer {
  const scale = options.pxPerMm;
  const width = Math.max(1, Math.round(page.sizeMm.width * scale));
  const height = Math.max(1, Math.round(page.sizeMm.height * scale));
  const png = new PNG({ width, height, colorType: 2 });
  const data = png.data;
  for (let index = 0; index < width * height; index += 1) {
    data[index * 4] = PAPER[0];
    data[index * 4 + 1] = PAPER[1];
    data[index * 4 + 2] = PAPER[2];
    data[index * 4 + 3] = 255;
  }

  const blend = (
    x: number,
    y: number,
    color: readonly [number, number, number],
    alpha: number,
  ) => {
    if (x < 0 || y < 0 || x >= width || y >= height || alpha <= 0) return;
    const offset = (y * width + x) * 4;
    const a = Math.min(1, alpha);
    data[offset] = Math.round(data[offset]! * (1 - a) + color[0] * a);
    data[offset + 1] = Math.round(data[offset + 1]! * (1 - a) + color[1] * a);
    data[offset + 2] = Math.round(data[offset + 2]! * (1 - a) + color[2] * a);
  };

  if (options.gridCellMm !== undefined && options.gridCellMm > 0) {
    const step = options.gridCellMm * scale;
    for (let x = 0; x < width; x += step) {
      const column = Math.round(x);
      for (let y = 0; y < height; y += 1) blend(column, y, GRID, 0.9);
    }
    for (let y = 0; y < height; y += step) {
      const row = Math.round(y);
      for (let x = 0; x < width; x += 1) blend(x, row, GRID, 0.9);
    }
  }

  // A disc of the pen width stamped along every segment; coverage is kept
  // per pixel (max, not sum) so overlapping stamps do not darken the line.
  const radius = Math.max(0.6, (options.penWidthMm * scale) / 2);
  const reach = radius + 0.5;
  const coverage = new Float32Array(width * height);
  // Each pixel near a segment gets its distance to the segment once; the
  // coverage keeps the max so joints of a polyline do not darken.
  const segment = (ax: number, ay: number, bx: number, by: number) => {
    const minX = Math.max(0, Math.floor(Math.min(ax, bx) - reach));
    const maxX = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + reach));
    const minY = Math.max(0, Math.floor(Math.min(ay, by) - reach));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(ay, by) + reach));
    if (minX > maxX || minY > maxY) return;
    const dx = bx - ax;
    const dy = by - ay;
    const lengthSquared = dx * dx + dy * dy;
    for (let y = minY; y <= maxY; y += 1) {
      const py = y + 0.5 - ay;
      const row = y * width;
      for (let x = minX; x <= maxX; x += 1) {
        const px = x + 0.5 - ax;
        let t = lengthSquared === 0 ? 0 : (px * dx + py * dy) / lengthSquared;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const ex = px - t * dx;
        const ey = py - t * dy;
        const distanceSquared = ex * ex + ey * ey;
        if (distanceSquared >= reach * reach) continue;
        const value = Math.min(1, reach - Math.sqrt(distanceSquared));
        const index = row + x;
        if (value > coverage[index]!) coverage[index] = value;
      }
    }
  };
  for (const group of groups) {
    if (group.pageNumber !== page.pageNumber) continue;
    for (const stroke of group.strokes) {
      const points = stroke.points;
      const first = points[0];
      if (first === undefined) continue;
      if (points.length === 1) {
        segment(
          first.xMm * scale,
          first.yMm * scale,
          first.xMm * scale,
          first.yMm * scale,
        );
        continue;
      }
      for (let index = 1; index < points.length; index += 1) {
        const from = points[index - 1]!;
        const to = points[index]!;
        segment(
          from.xMm * scale,
          from.yMm * scale,
          to.xMm * scale,
          to.yMm * scale,
        );
      }
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const value = coverage[y * width + x]!;
      if (value > 0) blend(x, y, INK, value * 0.95);
    }
  }
  return PNG.sync.write(png, { colorType: 2 });
}
