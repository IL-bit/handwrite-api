import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { CompilationError } from '../compilation-errors.js';
import type {
  HandwritingAsset,
  HandwritingGlyph,
  PageLayout,
  Polyline,
  StrokeGroup,
} from '../compilation.types.js';

const MAX_ASSET_GLYPHS = 512;
const MAX_VARIANTS_PER_GLYPH = 8;
const MAX_STROKES_PER_GLYPH = 256;
const MAX_POINTS_PER_STROKE = 10_000;
const MAX_TOTAL_POINTS = 1_000_000;
const MAX_ABSOLUTE_COORDINATE = 1_000_000;

function finite(value: number): boolean {
  return Number.isFinite(value);
}

function exactKeys(candidate: object, expected: string[]): boolean {
  return (
    Object.keys(candidate).sort().join('|') === [...expected].sort().join('|')
  );
}

export function parseHandwritingAsset(value: unknown): HandwritingAsset {
  if (typeof value !== 'object' || value === null) {
    throw new CompilationError('INVALID_HANDWRITING_ASSET');
  }
  const asset = value as Partial<HandwritingAsset>;
  if (
    !exactKeys(value, [
      'schemaVersion',
      'unitsPerEm',
      'ascent',
      'descent',
      'defaultAdvance',
      'glyphs',
    ]) ||
    asset.schemaVersion !== 1 ||
    !finite(asset.unitsPerEm ?? Number.NaN) ||
    (asset.unitsPerEm ?? 0) <= 0 ||
    !finite(asset.ascent ?? Number.NaN) ||
    !finite(asset.descent ?? Number.NaN) ||
    !finite(asset.defaultAdvance ?? Number.NaN) ||
    !Array.isArray(asset.glyphs) ||
    asset.glyphs.length === 0 ||
    asset.glyphs.length > MAX_ASSET_GLYPHS
  ) {
    throw new CompilationError('INVALID_HANDWRITING_ASSET');
  }
  const sequences = new Set<string>();
  let totalPoints = 0;
  for (const glyph of asset.glyphs) {
    if (
      !exactKeys(glyph, [
        'unicodeSequence',
        'advanceWidth',
        'boundingBox',
        'variants',
      ]) ||
      typeof glyph.unicodeSequence !== 'string' ||
      glyph.unicodeSequence.length === 0 ||
      sequences.has(glyph.unicodeSequence) ||
      !finite(glyph.advanceWidth) ||
      glyph.advanceWidth <= 0 ||
      !Array.isArray(glyph.variants) ||
      glyph.variants.length === 0 ||
      glyph.variants.length > MAX_VARIANTS_PER_GLYPH
    ) {
      throw new CompilationError('INVALID_HANDWRITING_ASSET');
    }
    if (
      !exactKeys(glyph.boundingBox, ['minX', 'minY', 'maxX', 'maxY']) ||
      !finite(glyph.boundingBox.minX) ||
      !finite(glyph.boundingBox.minY) ||
      !finite(glyph.boundingBox.maxX) ||
      !finite(glyph.boundingBox.maxY) ||
      glyph.boundingBox.minX > glyph.boundingBox.maxX ||
      glyph.boundingBox.minY > glyph.boundingBox.maxY ||
      Object.values(glyph.boundingBox).some(
        (coordinate) => Math.abs(coordinate) > MAX_ABSOLUTE_COORDINATE,
      )
    ) {
      throw new CompilationError('INVALID_HANDWRITING_ASSET');
    }
    sequences.add(glyph.unicodeSequence);
    for (const variant of glyph.variants) {
      if (
        !exactKeys(variant, ['id', 'strokes']) ||
        typeof variant.id !== 'string' ||
        variant.id.length === 0 ||
        !Array.isArray(variant.strokes) ||
        variant.strokes.length > MAX_STROKES_PER_GLYPH
      ) {
        throw new CompilationError('INVALID_HANDWRITING_ASSET');
      }
      for (const stroke of variant.strokes) {
        if (
          !exactKeys(stroke, ['points', 'closed']) ||
          typeof stroke.closed !== 'boolean' ||
          !Array.isArray(stroke.points) ||
          stroke.points.length < 2 ||
          stroke.points.length > MAX_POINTS_PER_STROKE
        ) {
          throw new CompilationError('INVALID_HANDWRITING_GEOMETRY');
        }
        const distinct = new Set<string>();
        for (const point of stroke.points) {
          if (
            !exactKeys(point, ['x', 'y']) ||
            !finite(point.x) ||
            !finite(point.y) ||
            Math.abs(point.x) > MAX_ABSOLUTE_COORDINATE ||
            Math.abs(point.y) > MAX_ABSOLUTE_COORDINATE
          ) {
            throw new CompilationError('INVALID_HANDWRITING_GEOMETRY');
          }
          distinct.add(`${point.x}:${point.y}`);
          totalPoints += 1;
          if (totalPoints > MAX_TOTAL_POINTS) {
            throw new CompilationError('INVALID_HANDWRITING_GEOMETRY');
          }
        }
        if (distinct.size < 2)
          throw new CompilationError('INVALID_HANDWRITING_GEOMETRY');
      }
    }
  }
  return asset as HandwritingAsset;
}

function variantFor(glyph: HandwritingGlyph, seed: string, sourceId: string) {
  const digest = createHash('sha256')
    .update(`${seed}:${sourceId}:${glyph.unicodeSequence}`)
    .digest();
  return glyph.variants[digest.readUInt32BE(0) % glyph.variants.length];
}

@Injectable()
export class HandwritingEngine {
  vectorize(
    layout: PageLayout,
    asset: HandwritingAsset,
    seed: string,
  ): StrokeGroup[] {
    const glyphs = new Map(
      asset.glyphs.map((glyph) => [glyph.unicodeSequence, glyph]),
    );
    const groupMap = new Map<string, StrokeGroup>();
    for (const page of layout.pages) {
      for (const placement of page.glyphs) {
        const glyph = glyphs.get(placement.character);
        if (glyph === undefined) {
          throw new CompilationError(
            'MISSING_GLYPH',
            placement.sourceReference,
          );
        }
        const variant = variantFor(glyph, seed, placement.id);
        if (variant === undefined)
          throw new CompilationError('MISSING_GLYPH_VARIANT');
        const scale = placement.heightMm / asset.unitsPerEm;
        const key = `${page.pageNumber}:${placement.dependencyKey}:${placement.toolId}`;
        const group = groupMap.get(key) ?? {
          pageNumber: page.pageNumber,
          dependencyKey: placement.dependencyKey,
          toolId: placement.toolId,
          strokes: [],
        };
        for (const [strokeIndex, stroke] of variant.strokes.entries()) {
          const points = stroke.points.map((point) => ({
            xMm: placement.xMm + point.x * scale,
            yMm: placement.baselineYMm - placement.heightMm + point.y * scale,
          }));
          const polyline: Polyline = {
            sourceId: `${placement.id}:stroke:${strokeIndex + 1}`,
            sourceReference: placement.sourceReference,
            category: placement.category,
            pageNumber: page.pageNumber,
            dependencyKey: placement.dependencyKey,
            toolId: placement.toolId,
            points,
            reversible: !stroke.closed,
            closed: stroke.closed,
          };
          this.assertInsideBounds(polyline, page.printableBounds);
          group.strokes.push(polyline);
        }
        groupMap.set(key, group);
      }
    }
    return [...groupMap.values()].sort(
      (left, right) =>
        left.pageNumber - right.pageNumber ||
        left.dependencyKey.localeCompare(right.dependencyKey) ||
        left.toolId.localeCompare(right.toolId),
    );
  }

  private assertInsideBounds(
    stroke: Polyline,
    bounds: { minX: number; minY: number; maxX: number; maxY: number },
  ): void {
    for (const point of stroke.points) {
      if (
        !finite(point.xMm) ||
        !finite(point.yMm) ||
        point.xMm < bounds.minX - 1e-8 ||
        point.xMm > bounds.maxX + 1e-8 ||
        point.yMm < bounds.minY - 1e-8 ||
        point.yMm > bounds.maxY + 1e-8
      ) {
        throw new CompilationError(
          'GEOMETRY_OUT_OF_BOUNDS',
          stroke.sourceReference,
        );
      }
    }
  }
}
