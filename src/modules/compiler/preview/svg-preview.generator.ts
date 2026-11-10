import { Injectable } from '@nestjs/common';
import { CompilationError } from '../compilation-errors.js';
import type {
  CompilerConfiguration,
  LayoutPage,
  Point,
  StrokeGroup,
} from '../compilation.types.js';

const COLORS = ['#145DA0', '#A61B1B', '#2E7D32', '#6A1B9A', '#C45A00'];

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function number(value: number, precision: number): string {
  if (!Number.isFinite(value)) throw new CompilationError('INVALID_GEOMETRY');
  const rounded = value.toFixed(precision).replace(/\.?0+$/u, '');
  return rounded === '-0' ? '0' : rounded;
}

function points(value: Point[], precision: number): string {
  return value
    .map(
      (point) =>
        `${number(point.xMm, precision)},${number(point.yMm, precision)}`,
    )
    .join(' ');
}

@Injectable()
export class SvgPreviewGenerator {
  generate(
    page: LayoutPage,
    groups: StrokeGroup[],
    configuration: CompilerConfiguration,
  ): string {
    const pageGroups = groups.filter(
      (group) => group.pageNumber === page.pageNumber,
    );
    const strokes = pageGroups.flatMap((group) => group.strokes);
    const pointCount = strokes.reduce(
      (sum, stroke) => sum + stroke.points.length,
      0,
    );
    if (
      strokes.length + 2 > configuration.preview.maxElements ||
      pointCount > configuration.preview.maxPoints
    ) {
      throw new CompilationError('SVG_LIMIT_EXCEEDED');
    }
    const toolIds = [
      ...new Set(pageGroups.map((group) => group.toolId)),
    ].sort();
    const colorByTool = new Map(
      toolIds.map((toolId, index) => [
        toolId,
        COLORS[index % COLORS.length] ?? '#000000',
      ]),
    );
    const precision = configuration.numericPrecision;
    const lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<svg xmlns="http://www.w3.org/2000/svg" width="${number(page.sizeMm.width, precision)}mm" height="${number(page.sizeMm.height, precision)}mm" viewBox="0 0 ${number(page.sizeMm.width, precision)} ${number(page.sizeMm.height, precision)}" role="img" aria-label="Compilation preview page ${page.pageNumber}">`,
      `<rect x="${number(page.printableBounds.minX, precision)}" y="${number(page.printableBounds.minY, precision)}" width="${number(page.printableBounds.maxX - page.printableBounds.minX, precision)}" height="${number(page.printableBounds.maxY - page.printableBounds.minY, precision)}" fill="none" stroke="#B8B8B8" stroke-width="0.2"/>`,
    ];
    for (const toolId of toolIds) {
      lines.push(
        `<g data-tool-id="${escapeXml(toolId)}" fill="none" stroke="${colorByTool.get(toolId) ?? '#000000'}" stroke-width="0.35" stroke-linecap="round" stroke-linejoin="round">`,
      );
      for (const group of pageGroups.filter(
        (candidate) => candidate.toolId === toolId,
      )) {
        for (const stroke of group.strokes) {
          lines.push(
            `<polyline data-source-id="${escapeXml(stroke.sourceId)}" points="${points(stroke.points, precision)}"/>`,
          );
        }
      }
      lines.push('</g>');
    }
    lines.push('</svg>');
    const svg = lines.join('\n');
    if (Buffer.byteLength(svg) > configuration.preview.maxBytes) {
      throw new CompilationError('SVG_SIZE_LIMIT_EXCEEDED');
    }
    if (/<script|foreignObject|(?:href|src)\s*=|<!DOCTYPE/iu.test(svg)) {
      throw new CompilationError('UNSAFE_SVG_GENERATED');
    }
    return svg;
  }
}
