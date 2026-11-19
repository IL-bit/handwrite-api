import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { CompilationError } from '../compilation-errors.js';

/** A point of a picture line, in mm from the picture's top-left corner. */
export interface PicturePoint {
  xMm: number;
  yMm: number;
}

/**
 * Raster step at which a picture is read: a pen line is about 0.5 mm, so a
 * 0.25 mm grid keeps every line the pen can draw and nothing finer.
 */
const SAMPLE_MM = 0.25;
const MAX_SAMPLES_PER_SIDE = 1600;
/** Lines simplified to this deviation (mm): below the pen's own width. */
const SIMPLIFY_MM = 0.12;
/** Shorter lines are scan noise, not drawing. */
const MIN_LINE_MM = 0.6;
const MAX_POINTS = 200_000;

interface Raster {
  width: number;
  height: number;
  /** Luminance 0 (black) … 255 (white), transparency composited on white. */
  luminance: Float32Array;
}

function decode(bytes: Buffer, sourceReference: string): Raster {
  let width: number;
  let height: number;
  let rgba: Uint8Array;
  try {
    if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
      const png = PNG.sync.read(bytes);
      ({ width, height } = png);
      rgba = png.data;
    } else if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      const image = jpeg.decode(bytes, {
        useTArray: true,
        formatAsRGBA: true,
        maxResolutionInMP: 60,
        maxMemoryUsageInMB: 512,
      });
      ({ width, height } = image);
      rgba = image.data;
    } else {
      throw new CompilationError('UNSUPPORTED_IMAGE_FORMAT', sourceReference);
    }
  } catch (error) {
    if (error instanceof CompilationError) throw error;
    throw new CompilationError('INVALID_IMAGE', sourceReference);
  }
  if (width <= 0 || height <= 0) {
    throw new CompilationError('INVALID_IMAGE', sourceReference);
  }
  const luminance = new Float32Array(width * height);
  for (let index = 0; index < width * height; index += 1) {
    const r = rgba[index * 4]!;
    const g = rgba[index * 4 + 1]!;
    const b = rgba[index * 4 + 2]!;
    const alpha = rgba[index * 4 + 3]! / 255;
    const value = 0.299 * r + 0.587 * g + 0.114 * b;
    luminance[index] = value * alpha + 255 * (1 - alpha);
  }
  return { width, height, luminance };
}

/** Box-averages the picture onto a `columns × rows` grid of ink cells. */
function inkGrid(raster: Raster, columns: number, rows: number): Uint8Array {
  const { width, height, luminance } = raster;
  // integral image for exact box averages at any scale
  const integral = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let rowSum = 0;
    for (let x = 0; x < width; x += 1) {
      rowSum += luminance[y * width + x]!;
      integral[(y + 1) * (width + 1) + x + 1] =
        integral[y * (width + 1) + x + 1]! + rowSum;
    }
  }
  const sum = (x0: number, y0: number, x1: number, y1: number) =>
    integral[y1 * (width + 1) + x1]! -
    integral[y0 * (width + 1) + x1]! -
    integral[y1 * (width + 1) + x0]! +
    integral[y0 * (width + 1) + x0]!;
  const ink = new Uint8Array(columns * rows);
  for (let row = 0; row < rows; row += 1) {
    const y0 = Math.floor((row * height) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((row + 1) * height) / rows));
    for (let column = 0; column < columns; column += 1) {
      const x0 = Math.floor((column * width) / columns);
      const x1 = Math.max(x0 + 1, Math.floor(((column + 1) * width) / columns));
      const average = sum(x0, y0, x1, y1) / ((x1 - x0) * (y1 - y0));
      ink[row * columns + column] = average < 128 ? 1 : 0;
    }
  }
  return ink;
}

/** Zhang–Suen thinning: ink areas become one-cell-wide centre lines. */
function thin(ink: Uint8Array, columns: number, rows: number): void {
  const at = (x: number, y: number) =>
    x < 0 || y < 0 || x >= columns || y >= rows ? 0 : ink[y * columns + x]!;
  let changed = true;
  const remove: number[] = [];
  while (changed) {
    changed = false;
    for (const pass of [0, 1]) {
      remove.length = 0;
      for (let y = 0; y < rows; y += 1) {
        for (let x = 0; x < columns; x += 1) {
          if (ink[y * columns + x] !== 1) continue;
          const p2 = at(x, y - 1);
          const p3 = at(x + 1, y - 1);
          const p4 = at(x + 1, y);
          const p5 = at(x + 1, y + 1);
          const p6 = at(x, y + 1);
          const p7 = at(x - 1, y + 1);
          const p8 = at(x - 1, y);
          const p9 = at(x - 1, y - 1);
          const neighbours = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (neighbours < 2 || neighbours > 6) continue;
          const sequence = [p2, p3, p4, p5, p6, p7, p8, p9, p2];
          let transitions = 0;
          for (let index = 0; index < 8; index += 1)
            if (sequence[index] === 0 && sequence[index + 1] === 1)
              transitions += 1;
          if (transitions !== 1) continue;
          if (
            pass === 0
              ? p2 * p4 * p6 !== 0 || p4 * p6 * p8 !== 0
              : p2 * p4 * p8 !== 0 || p2 * p6 * p8 !== 0
          )
            continue;
          remove.push(y * columns + x);
        }
      }
      for (const index of remove) ink[index] = 0;
      if (remove.length > 0) changed = true;
    }
  }
}

const OFFSETS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
] as const;

/** Follows the one-cell-wide lines into polylines of cell indexes. */
function trace(ink: Uint8Array, columns: number, rows: number): number[][] {
  const neighbours = (index: number): number[] => {
    const x = index % columns;
    const y = (index - x) / columns;
    const result: number[] = [];
    for (const [dx, dy] of OFFSETS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= columns || ny >= rows) continue;
      const neighbour = ny * columns + nx;
      if (ink[neighbour] !== 1) continue;
      // a diagonal step next to a straight one is the same connection
      if (dx !== 0 && dy !== 0) {
        if (ink[y * columns + nx] === 1 || ink[ny * columns + x] === 1)
          continue;
      }
      result.push(neighbour);
    }
    return result;
  };
  const used = new Set<string>();
  const key = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const lines: number[][] = [];
  const walk = (start: number, next: number) => {
    const line = [start, next];
    used.add(key(start, next));
    let previous = start;
    let current = next;
    for (;;) {
      const around = neighbours(current);
      if (around.length !== 2) break; // an end or a junction
      const following = around[0] === previous ? around[1]! : around[0]!;
      if (used.has(key(current, following))) break;
      used.add(key(current, following));
      line.push(following);
      previous = current;
      current = following;
    }
    lines.push(line);
  };
  const cells: number[] = [];
  for (let index = 0; index < ink.length; index += 1)
    if (ink[index] === 1) cells.push(index);
  // from ends and junctions first, then whatever is left (closed loops)
  for (const pass of ['nodes', 'loops'] as const) {
    for (const cell of cells) {
      const around = neighbours(cell);
      if (pass === 'nodes' && around.length === 2) continue;
      if (around.length === 0) {
        if (pass === 'nodes') lines.push([cell]);
        continue;
      }
      for (const next of around)
        if (!used.has(key(cell, next))) walk(cell, next);
    }
  }
  return lines;
}

function simplify(points: PicturePoint[], epsilon: number): PicturePoint[] {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    const a = points[first]!;
    const b = points[last]!;
    const dx = b.xMm - a.xMm;
    const dy = b.yMm - a.yMm;
    const length = Math.hypot(dx, dy);
    let worst = -1;
    let worstDistance = 0;
    for (let index = first + 1; index < last; index += 1) {
      const p = points[index]!;
      const distance =
        length === 0
          ? Math.hypot(p.xMm - a.xMm, p.yMm - a.yMm)
          : Math.abs(dy * p.xMm - dx * p.yMm + b.xMm * a.yMm - b.yMm * a.xMm) /
            length;
      if (distance > worstDistance) {
        worstDistance = distance;
        worst = index;
      }
    }
    if (worst !== -1 && worstDistance > epsilon) {
      keep[worst] = 1;
      stack.push([first, worst], [worst, last]);
    }
  }
  return points.filter((_point, index) => keep[index] === 1);
}

/**
 * Two passes of a 3-point average over the inner points: grid steps of the
 * centre line become a smooth pen line; the ends stay where they are.
 */
function smooth(points: PicturePoint[]): PicturePoint[] {
  let current = points;
  for (let pass = 0; pass < 2; pass += 1) {
    if (current.length < 3) return current;
    current = current.map((point, index, all) =>
      index === 0 || index === all.length - 1
        ? point
        : {
            xMm: (all[index - 1]!.xMm + point.xMm + all[index + 1]!.xMm) / 3,
            yMm: (all[index - 1]!.yMm + point.yMm + all[index + 1]!.yMm) / 3,
          },
    );
  }
  return current;
}

function lengthOf(points: PicturePoint[]): number {
  let total = 0;
  for (let index = 1; index < points.length; index += 1)
    total += Math.hypot(
      points[index]!.xMm - points[index - 1]!.xMm,
      points[index]!.yMm - points[index - 1]!.yMm,
    );
  return total;
}

/**
 * Turns a picture of the DOCX into pen lines for a `widthMm × heightMm`
 * box: dark areas are reduced to their centre lines, as a person would
 * sketch them. Coordinates are mm from the top-left corner of the box.
 */
export function vectorizePicture(
  bytes: Buffer,
  widthMm: number,
  heightMm: number,
  sourceReference: string,
): PicturePoint[][] {
  const raster = decode(bytes, sourceReference);
  const scale = Math.max(
    1,
    Math.max(widthMm, heightMm) / SAMPLE_MM / MAX_SAMPLES_PER_SIDE,
  );
  const columns = Math.max(1, Math.round(widthMm / SAMPLE_MM / scale));
  const rows = Math.max(1, Math.round(heightMm / SAMPLE_MM / scale));
  const ink = inkGrid(raster, columns, rows);
  thin(ink, columns, rows);
  const cellWidth = widthMm / columns;
  const cellHeight = heightMm / rows;
  const result: PicturePoint[][] = [];
  let pointCount = 0;
  for (const line of trace(ink, columns, rows)) {
    const points = simplify(
      smooth(
        line.map((index) => {
          const x = index % columns;
          const y = (index - x) / columns;
          return { xMm: (x + 0.5) * cellWidth, yMm: (y + 0.5) * cellHeight };
        }),
      ),
      SIMPLIFY_MM,
    );
    if (points.length < 2 || lengthOf(points) < MIN_LINE_MM) continue;
    pointCount += points.length;
    if (pointCount > MAX_POINTS) {
      throw new CompilationError('IMAGE_TOO_DETAILED', sourceReference);
    }
    result.push(
      points.map((point) => ({
        xMm: Math.round(point.xMm * 1000) / 1000,
        yMm: Math.round(point.yMm * 1000) / 1000,
      })),
    );
  }
  return result;
}
