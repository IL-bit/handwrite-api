import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { CompilationError } from '../compilation-errors.js';
import type {
  CursiveAnchors,
  HandwritingAsset,
  HandwritingGlyph,
  PageLayout,
  Point,
  Polyline,
  StrokeGroup,
} from '../compilation.types.js';
import {
  CONNECTOR_MIN_GAP_MM,
  connectorPoints,
  joinsFromAbove,
  letterBody,
  writtenForm,
  printVariants,
} from './cursive.js';
import {
  ANCHOR_REACH_EM,
  anchorDirection,
  cutLeadIn,
  LEAD_IN_CUT_EM,
  letterVariation,
  lineDriftMm,
  lineShiftMm,
  penLifted,
  smoothTrace,
  spread,
} from './natural-variation.js';
import {
  BLEND_MAX_SHARE,
  BLEND_MIN_SHARE,
  blendPartners,
  blendVariants,
  fatigue,
  isTracedHand,
  letterContext,
  varyLoops,
} from './letter-variety.js';
import { GLYPH_SIMPLIFY_MM, simplifyPoints } from './simplify-points.js';
import { printBody, punctuationShift } from './punctuation.js';
import { chainStrokes } from './stroke-chain.js';

type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

function inside(points: readonly Point[], bounds: Bounds): boolean {
  return points.every(
    (point) =>
      point.xMm >= bounds.minX &&
      point.xMm <= bounds.maxX &&
      point.yMm >= bounds.minY &&
      point.yMm <= bounds.maxY,
  );
}

/** Least gap between the ink of two joined letters (em). */
export const LETTER_GAP_EM = 0.015;
/** Push of the line taken back at each space between words (em). */
export const PUSH_ABSORB_EM = 0.15;
/**
 * Least gap between words, in lowercase letter heights: taking the push
 * back must not close the space, and a leaning word must not run into the
 * next one.
 */
export const WORD_MIN_GAP_X_HEIGHTS = 0.7;
/** Lowercase height when the hand has too few letters to measure (em). */
const FALLBACK_X_HEIGHT_EM = 0.3;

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
        !exactKeys(
          variant,
          variant.cursive === undefined
            ? ['id', 'strokes']
            : ['id', 'strokes', 'cursive'],
        ) ||
        typeof variant.id !== 'string' ||
        variant.id.length === 0 ||
        !Array.isArray(variant.strokes) ||
        variant.strokes.length > MAX_STROKES_PER_GLYPH
      ) {
        throw new CompilationError('INVALID_HANDWRITING_ASSET');
      }
      if (variant.cursive !== undefined) assertCursiveAnchors(variant.cursive);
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

function assertCursiveAnchors(anchors: unknown): void {
  const point = (value: unknown) =>
    typeof value === 'object' &&
    value !== null &&
    exactKeys(value, ['x', 'y']) &&
    finite((value as { x: number }).x) &&
    finite((value as { y: number }).y) &&
    Math.abs((value as { x: number }).x) <= MAX_ABSOLUTE_COORDINATE &&
    Math.abs((value as { y: number }).y) <= MAX_ABSOLUTE_COORDINATE;
  if (
    typeof anchors !== 'object' ||
    anchors === null ||
    !Object.keys(anchors).every((key) =>
      ['entry', 'exit', 'form'].includes(key),
    )
  ) {
    throw new CompilationError('INVALID_HANDWRITING_ASSET');
  }
  const { entry, exit, form } = anchors as CursiveAnchors;
  // a word start has no entry; a word end and «Г», «П», «Т» have no exit
  const entryRequired = form !== 'initial' && form !== 'free';
  const exitRequired = form === undefined || form === 'medial';
  if (
    (form !== undefined &&
      !['initial', 'medial', 'final', 'free'].includes(form)) ||
    (entry === undefined ? entryRequired : !point(entry)) ||
    (form === 'initial' && entry !== undefined) ||
    (exit === undefined ? exitRequired : !point(exit)) ||
    (form === 'final' && exit !== undefined) ||
    (entry !== undefined && exit !== undefined && exit.x <= entry.x)
  ) {
    throw new CompilationError('INVALID_HANDWRITING_ASSET');
  }
}

/**
 * Deterministic variant choice. Print text never takes the joined-writing
 * («пропись») form; a print glyph that only has that form falls back to it.
 */
function variantFor(glyph: HandwritingGlyph, seed: string, sourceId: string) {
  const candidates = printVariants(glyph);
  const pool = candidates.length > 0 ? candidates : glyph.variants;
  const digest = createHash('sha256')
    .update(`${seed}:${sourceId}:${glyph.unicodeSequence}`)
    .digest();
  return pool[digest.readUInt32BE(0) % pool.length];
}

@Injectable()
export class HandwritingEngine {
  /**
   * `naturalVariation` (on by default) gives the writing the drift of a
   * hand: no letter is written as its stored sample (see
   * `letter-variety.ts`), the baseline floats, and the pen is now and then
   * lifted inside a long word. It applies to «пропись» and to the print
   * text of a traced hand; an outline font is written as it is.
   */
  vectorize(
    layout: PageLayout,
    asset: HandwritingAsset,
    seed: string,
    options: { naturalVariation?: boolean } = {},
  ): StrokeGroup[] {
    const naturalVariation = options.naturalVariation ?? true;
    const tracedHand = isTracedHand(asset.glyphs);
    const glyphs = new Map(
      asset.glyphs.map((glyph) => [glyph.unicodeSequence, glyph]),
    );
    const groupMap = new Map<string, StrokeGroup>();
    for (const page of layout.pages) {
      // Exit point (mm) of the previous joined-writing letter on the page.
      let previousExit: Point | null = null;
      // the direction the pen leaves that exit in
      let previousExitDirection: Point | undefined;
      // height of that exit in the letter's own units
      let previousExitFontY: number | null = null;
      // id of the first letter of the word being written
      let wordStart: string | null = null;
      // how far the line is moved right so letters do not run into each
      // other (mm), the line it belongs to and the right of the last letter
      let pushMm = 0;
      let pushLine: number | null = null;
      let previousRight: number | null = null;
      for (const placement of page.glyphs) {
        const glyph = glyphs.get(placement.character);
        if (glyph === undefined) {
          throw new CompilationError(
            'MISSING_GLYPH',
            placement.sourceReference,
          );
        }
        let variant =
          placement.variantId === undefined
            ? variantFor(glyph, seed, placement.id)
            : glyph.variants.find(
                (candidate) => candidate.id === placement.variantId,
              );
        if (variant === undefined)
          throw new CompilationError('MISSING_GLYPH_VARIANT');
        const joined =
          placement.variantId !== undefined && variant.cursive !== undefined;
        // the letter varies when it is joined writing or a traced hand
        const varies = naturalVariation && (joined || tracedHand);
        if (varies) {
          // a shape between two samples of the letter
          const partners = blendPartners(
            variant,
            joined ? glyph.variants : printVariants(glyph),
          );
          if (partners.length > 0) {
            const [pick = 0, share = 0] = spread(
              `${seed}:blend:${placement.id}`,
              2,
            );
            const partner =
              partners[
                Math.min(
                  partners.length - 1,
                  Math.floor(((pick + 1) / 2) * partners.length),
                )
              ]!;
            variant =
              blendVariants(
                variant,
                partner,
                BLEND_MIN_SHARE +
                  ((BLEND_MAX_SHARE - BLEND_MIN_SHARE) * (share + 1)) / 2,
                asset.unitsPerEm,
              ) ?? variant;
          }
        }
        const bounds = page.printableBounds;
        // a word is named by its first letter: all its letters vary together
        if (placement.word?.index === 0) wordStart = placement.id;
        const context = letterContext(
          fatigue(
            page.pageNumber,
            (placement.baselineYMm - bounds.minY) /
              Math.max(1, bounds.maxY - bounds.minY),
          ),
          placement.word,
          placement.word === undefined || wordStart === null
            ? undefined
            : `${seed}:${wordStart}`,
        );
        const scale = placement.heightMm / asset.unitsPerEm;
        // a traced comma or full stop goes where a hand puts it on the line
        const lift =
          tracedHand && !joined
            ? punctuationShift(placement.character, variant, printBody(asset))
            : 0;
        const plainSheet = (point: { x: number; y: number }): Point => ({
          xMm: placement.xMm + point.x * scale,
          yMm:
            placement.baselineYMm -
            placement.heightMm +
            (point.y + lift) * scale,
        });
        const key = `${page.pageNumber}:${placement.dependencyKey}:${placement.toolId}`;
        const group = groupMap.get(key) ?? {
          pageNumber: page.pageNumber,
          dependencyKey: placement.dependencyKey,
          toolId: placement.toolId,
          strokes: [],
        };
        // a joined form is written with its connections made short
        const written =
          placement.variantId !== undefined && variant.cursive !== undefined
            ? writtenForm(
                variant as typeof variant & {
                  cursive: NonNullable<typeof variant.cursive>;
                },
                asset.unitsPerEm,
                letterBody(asset),
              )
            : null;
        // a traced letter is written in whole movements, not in the pieces
        // the tracer broke it into
        const letterStrokes = written?.strokes ?? variant.strokes;
        const traced = written !== null || tracedHand;
        const wholeStrokes = traced
          ? chainStrokes(letterStrokes, asset.unitsPerEm)
          : letterStrokes;
        const sourceStrokes = varies
          ? varyLoops(
              wholeStrokes,
              `${seed}:letter:${placement.id}`,
              context.amount,
            )
          : wholeStrokes;
        let toSheet = plainSheet;
        if (varies) {
          // the letter varies around the bottom of its ink; the line drifts
          let minX = Number.POSITIVE_INFINITY;
          let maxX = Number.NEGATIVE_INFINITY;
          let maxY = Number.NEGATIVE_INFINITY;
          for (const stroke of sourceStrokes)
            for (const point of stroke.points) {
              minX = Math.min(minX, point.x);
              maxX = Math.max(maxX, point.x);
              maxY = Math.max(maxY, point.y);
            }
          const vary = letterVariation(
            `${seed}:letter:${placement.id}`,
            asset.unitsPerEm,
            { x: (minX + maxX) / 2, y: Math.min(maxY, asset.unitsPerEm) },
            context,
          );
          const varied = (point: { x: number; y: number }): Point => {
            const sheet = plainSheet(vary(point));
            const shift = lineShiftMm(
              seed,
              page.pageNumber,
              placement.baselineYMm,
              plainSheet(point).xMm,
              page.printableBounds.minX,
            );
            return {
              xMm: sheet.xMm + shift.xMm,
              yMm:
                sheet.yMm +
                shift.yMm +
                lineDriftMm(
                  seed,
                  page.pageNumber,
                  placement.baselineYMm,
                  plainSheet(point).xMm,
                  placement.heightMm,
                ),
            };
          };
          // at the edge of the printable area the letter stays as laid out
          if (
            sourceStrokes.every((stroke) =>
              inside(stroke.points.map(varied), page.printableBounds),
            )
          )
            toSheet = varied;
        }
        // Varied letters (a blend of two samples, leaning, larger) may run
        // into the letter before them, which the layout cannot know: such a
        // letter moves right, and so does the rest of the line, until the
        // spaces between words take the shift back.
        if (placement.baselineYMm !== pushLine) {
          pushLine = placement.baselineYMm;
          pushMm = 0;
          previousRight = null;
        }
        if (placement.word?.index === 0)
          pushMm = Math.max(0, pushMm - PUSH_ABSORB_EM * placement.heightMm);
        {
          const base = toSheet;
          let push = pushMm;
          const wordStart = placement.word?.index === 0;
          if (
            (placement.joinPrevious === true || wordStart) &&
            previousRight !== null
          ) {
            let minInk = Number.POSITIVE_INFINITY;
            for (const stroke of sourceStrokes)
              for (const point of stroke.points)
                minInk = Math.min(minInk, base(point).xMm + push);
            const body = printBody(asset);
            const xHeightEm =
              body === undefined
                ? FALLBACK_X_HEIGHT_EM
                : (body.baseline - body.top) / asset.unitsPerEm;
            const gapMm =
              (wordStart ? WORD_MIN_GAP_X_HEIGHTS * xHeightEm : LETTER_GAP_EM) *
              placement.heightMm;
            const need = previousRight + gapMm - minInk;
            if (need > 0) push += need;
          }
          const pushed =
            (shift: number) => (point: { x: number; y: number }) => {
              const sheet = base(point);
              return { xMm: sheet.xMm + shift, yMm: sheet.yMm };
            };
          // a push that leaves the printable area is not made
          if (
            push > 0 &&
            !sourceStrokes.every((stroke) =>
              inside(stroke.points.map(pushed(push)), page.printableBounds),
            )
          )
            push = 0;
          pushMm = push;
          if (push > 0) toSheet = pushed(push);
        }
        const sheetStrokes = sourceStrokes.map((stroke) =>
          stroke.points.map(toSheet),
        );
        // the next letter keeps clear of this one
        let letterRight: number | null = null;
        for (const points of sheetStrokes)
          for (const point of points)
            letterRight =
              letterRight === null
                ? point.xMm
                : Math.max(letterRight, point.xMm);
        previousRight = letterRight;
        const reachMm = placement.heightMm * ANCHOR_REACH_EM;
        if (placement.joinPrevious === true && previousExit !== null) {
          const lifted =
            naturalVariation &&
            penLifted(seed, placement.id, placement.word?.length);
          let entry =
            written?.entry === undefined ? null : toSheet(written.entry);
          // the lead-in starts at the height of the tail (as laid out)
          if (entry !== null && !lifted) {
            const cut = cutLeadIn(
              sheetStrokes,
              entry,
              previousExit,
              placement.heightMm * LEAD_IN_CUT_EM,
              reachMm,
            );
            // from a high tail the join goes to where the pen starts
            entry =
              cut ??
              (written?.start !== undefined &&
              previousExitFontY !== null &&
              joinsFromAbove(
                previousExitFontY,
                written.entry!.y,
                letterBody(asset),
              )
                ? toSheet(written.start)
                : entry);
          }
          if (
            entry !== null &&
            !lifted &&
            Math.hypot(
              entry.xMm - previousExit.xMm,
              entry.yMm - previousExit.yMm,
            ) > CONNECTOR_MIN_GAP_MM
          ) {
            const entryDirection = naturalVariation
              ? anchorDirection(sheetStrokes, entry, 'entry', reachMm)
              : undefined;
            let points = connectorPoints(previousExit, entry, 8, {
              ...(previousExitDirection === undefined
                ? {}
                : { exit: previousExitDirection }),
              ...(entryDirection === undefined
                ? {}
                : { entry: entryDirection }),
            });
            if (!inside(points, page.printableBounds))
              points = connectorPoints(previousExit, entry);
            const connector: Polyline = {
              sourceId: `${placement.id}:connector`,
              sourceReference: placement.sourceReference,
              category: placement.category,
              pageNumber: page.pageNumber,
              dependencyKey: placement.dependencyKey,
              toolId: placement.toolId,
              points,
              reversible: true,
              closed: false,
            };
            this.assertInsideBounds(connector, page.printableBounds);
            group.strokes.push(connector);
          }
        }
        previousExit =
          written?.exit === undefined ? null : toSheet(written.exit);
        previousExitFontY = written?.exit?.y ?? null;
        previousExitDirection =
          previousExit === null || !naturalVariation
            ? undefined
            : anchorDirection(sheetStrokes, previousExit, 'exit', reachMm);
        for (const [strokeIndex, stroke] of sourceStrokes.entries()) {
          const sheet = sheetStrokes[strokeIndex]!;
          // a traced line is drawn as a pen's smooth curve, kept on the sheet
          const points = simplifyPoints(
            traced && !stroke.closed
              ? smoothTrace(sheet).map((point) => ({
                  xMm: Math.min(
                    page.printableBounds.maxX,
                    Math.max(page.printableBounds.minX, point.xMm),
                  ),
                  yMm: Math.min(
                    page.printableBounds.maxY,
                    Math.max(page.printableBounds.minY, point.yMm),
                  ),
                }))
              : sheet,
            GLYPH_SIMPLIFY_MM,
          );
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
      for (const picture of page.pictures ?? []) {
        const key = `${page.pageNumber}:${picture.dependencyKey}:${picture.toolId}`;
        const group = groupMap.get(key) ?? {
          pageNumber: page.pageNumber,
          dependencyKey: picture.dependencyKey,
          toolId: picture.toolId,
          strokes: [],
        };
        for (const [lineIndex, points] of picture.lines.entries()) {
          if (points.length < 2) continue;
          const polyline: Polyline = {
            sourceId: `${picture.id}:line:${lineIndex + 1}`,
            sourceReference: picture.sourceReference,
            category: picture.category,
            pageNumber: page.pageNumber,
            dependencyKey: picture.dependencyKey,
            toolId: picture.toolId,
            points,
            reversible: true,
            closed: false,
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
