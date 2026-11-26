import { Injectable } from '@nestjs/common';
import { CompilationError } from '../compilation-errors.js';
import {
  connects,
  cursiveFormVariant,
  isCursiveLetter,
  JOIN_GAP_EM,
  JOIN_SLOPE_RATIO,
  writtenForm,
  type WrittenForm,
} from '../handwriting/cursive.js';
import {
  ANCHOR_REACH_EM,
  CUT_JOIN_GAP_EM,
  cutLeadIn,
  LEAD_IN_CUT_EM,
  samplePick,
} from '../handwriting/natural-variation.js';
import {
  clampFontSizePt,
  lineHeightForFontSizeMm,
} from '../compiler-configuration.js';
import type {
  CompilationInput,
  CompilerConfiguration,
  HandwritingAsset,
  LayoutGlyph,
  LayoutPage,
  NormalizedDocument,
  PageLayout,
  PageMarginsMm,
  PageSizeMm,
} from '../compilation.types.js';
import { describeCharacter, withGlyphFallbacks } from './glyph-fallbacks.js';
import { hyphenationPoints } from './hyphenation.js';
import { notebookMetrics } from './notebook-grid.js';

/** Exit of the last joined-writing letter, for the next letter to attach. */
interface JoinPoint {
  character: string;
  exitX: number;
  /** Height of the exit in font units. */
  exitY: number;
}

interface Placement {
  /** Glyph origin (font x = 0) on the sheet. */
  originX: number;
  /** Rightmost ink, for wrapping. */
  right: number;
  /** Pen position for the next character. */
  nextCursor: number;
  join: JoinPoint | null;
  joinPrevious: boolean;
  variantId?: string;
}

const writtenExtentCache = new WeakMap<
  WrittenForm,
  { minX: number; maxX: number }
>();

/** Horizontal ink extent of a joined form as written (anchors included). */
function writtenExtent(form: WrittenForm): { minX: number; maxX: number } {
  const cached = writtenExtentCache.get(form);
  if (cached !== undefined) return cached;
  const xs = form.strokes.flatMap((stroke) =>
    stroke.points.map((point) => point.x),
  );
  if (form.entry !== undefined) xs.push(form.entry.x);
  if (form.exit !== undefined) xs.push(form.exit.x);
  const extent =
    xs.length === 0
      ? { minX: 0, maxX: 0 }
      : { minX: Math.min(...xs), maxX: Math.max(...xs) };
  writtenExtentCache.set(form, extent);
  return extent;
}

interface TextMetrics {
  emMm: number;
  lineHeightMm: number;
  letterSpacingMm: number;
  wordSpacingMm: number;
  paragraphSpacingMm: number;
  headingSpacingMm: number;
  /** Line top → bottom of the em box; absent = `emMm` (box on the line top). */
  emBottomOffsetMm?: number;
  /** Line top → lowest ink, for the page fit; absent = `emMm`. */
  inkBottomOffsetMm?: number;
}

/** Size of a power or an index against its line. */
export const SCRIPT_SCALE = 0.62;
/** How far an index sits below the line (em of the line). */
export const SUBSCRIPT_DROP = 0.08;

/** Narrowest text column an indent may leave on the line. */
const MIN_LINE_WIDTH_MM = 20;

function almostEqual(left: number, right: number): boolean {
  return Math.abs(left - right) <= 0.5;
}

/**
 * Document margins and the plotter's unreachable strips overlap: on each
 * side the larger one wins (document 30 mm vs clamps 22 mm → 30 mm, not 52).
 */
export function effectiveMarginsMm(
  document: PageMarginsMm,
  plotter: PageMarginsMm | undefined,
): PageMarginsMm {
  if (plotter === undefined) return document;
  return {
    top: Math.max(document.top, plotter.top),
    right: Math.max(document.right, plotter.right),
    bottom: Math.max(document.bottom, plotter.bottom),
    left: Math.max(document.left, plotter.left),
  };
}

/** Written in place of a character the handwriting has no cell for. */
const MISSING_GLYPH_REPLACEMENT = '?';

@Injectable()
export class PageLayoutEngine {
  layout(
    document: NormalizedDocument,
    asset: HandwritingAsset,
    configuration: CompilerConfiguration,
    input: CompilationInput,
    allowA3: boolean,
  ): PageLayout {
    if (document.sections.length !== 1) {
      throw new CompilationError('UNSUPPORTED_MULTIPLE_SECTIONS');
    }
    const section = document.sections[0];
    if (section === undefined) throw new CompilationError('EMPTY_DOCUMENT');
    // A5 media (sheets and notebooks): the page is the media's writing area,
    // whatever page size and margins the document declares.
    const geometry = input.pageGeometry;
    let pageSize: PageSizeMm;
    let documentMargins: PageMarginsMm;
    if (geometry !== undefined) {
      pageSize = { width: geometry.widthMm, height: geometry.heightMm };
      documentMargins = geometry.ignoreDocumentMargins
        ? { top: 0, right: 0, bottom: 0, left: 0 }
        : section.marginsMm;
    } else {
      const paper = configuration.supportedPaperSizes.find(
        (candidate) =>
          (almostEqual(candidate.width, section.paperSizeMm.width) &&
            almostEqual(candidate.height, section.paperSizeMm.height)) ||
          (almostEqual(candidate.width, section.paperSizeMm.height) &&
            almostEqual(candidate.height, section.paperSizeMm.width)),
      );
      if (paper === undefined)
        throw new CompilationError('UNSUPPORTED_PAPER_SIZE');
      if (paper.name === 'A3' && !allowA3) {
        throw new CompilationError('A3_CONSENT_REQUIRED');
      }
      pageSize = section.paperSizeMm;
      documentMargins = section.marginsMm;
    }

    const glyphs = new Map(
      asset.glyphs.map((glyph) => [glyph.unicodeSequence, glyph]),
    );
    const pages: LayoutPage[] = [];
    const margins = effectiveMarginsMm(documentMargins, input.plotterMarginsMm);
    if (
      margins.left + margins.right >= pageSize.width ||
      margins.top + margins.bottom >= pageSize.height
    ) {
      throw new CompilationError('INVALID_PAGE_MARGINS');
    }
    const bounds = {
      minX: margins.left,
      minY: margins.top,
      maxX: pageSize.width - margins.right,
      maxY: pageSize.height - margins.bottom,
    };
    const createPage = (): LayoutPage => {
      const page: LayoutPage = {
        pageNumber: pages.length + 1,
        sizeMm: pageSize,
        printableBounds: bounds,
        glyphs: [],
      };
      pages.push(page);
      return page;
    };
    const warnings = [...document.warnings];
    const missingCharacters = new Set<string>();
    const typography = configuration.typography;
    const metricsCache = new Map<number, TextMetrics>();
    // A5 / notebooks: one fixed size on a 5 mm grid, Word sizes are ignored.
    const grid = geometry?.grid;
    const gridMetrics: TextMetrics | null =
      grid === undefined
        ? null
        : (() => {
            const notebook = notebookMetrics(
              asset,
              grid,
              input.writingStyle === 'CURSIVE',
              section.blocks.flatMap((block) =>
                !('runs' in block)
                  ? []
                  : block.runs.flatMap((run) => [
                      ...withGlyphFallbacks(run.text, (character) =>
                        glyphs.has(character),
                      ),
                    ]),
              ),
            );
            return {
              emMm: notebook.emMm,
              lineHeightMm: grid.lineHeightMm,
              // letters are set by their ink (see `place`): a fifth of a
              // lowercase letter between letters, one cell between words
              letterSpacingMm: notebook.xHeightMm * 0.2,
              wordSpacingMm: grid.xHeightMm,
              paragraphSpacingMm: grid.paragraphSpacingMm,
              headingSpacingMm: grid.paragraphSpacingMm,
              emBottomOffsetMm: notebook.emBottomOffsetMm,
              inkBottomOffsetMm: notebook.inkBottomOffsetMm,
            };
          })();
    /**
     * Sizes of one Word size on the sheet. Without `typography`
     * (configuration v1) every size uses the fixed density as before.
     */
    const metricsFor = (
      fontSizePt: number | undefined,
      sourceReference?: string,
    ): TextMetrics => {
      if (gridMetrics !== null) return gridMetrics;
      if (typography === undefined) {
        return {
          emMm: input.density.glyphHeightMm,
          lineHeightMm: configuration.layout.lineHeightMm,
          letterSpacingMm: input.density.letterSpacingMm,
          wordSpacingMm: configuration.layout.wordSpacingMm,
          paragraphSpacingMm: configuration.layout.paragraphSpacingMm,
          headingSpacingMm: configuration.layout.headingSpacingMm,
        };
      }
      const declared = fontSizePt ?? typography.defaultFontSizePt;
      const size = clampFontSizePt(declared, typography);
      if (size !== declared && sourceReference !== undefined) {
        warnings.push({
          code: 'FONT_SIZE_CLAMPED',
          severity: 'WARNING',
          sourceReference,
          parameters: { declaredPt: declared, usedPt: size },
        });
      }
      const cached = metricsCache.get(size);
      if (cached !== undefined) return cached;
      const lineHeightMm = lineHeightForFontSizeMm(size, typography);
      const k = lineHeightMm / typography.referenceLineHeightMm;
      const metrics: TextMetrics = {
        emMm: typography.referenceGlyphEmMm * k,
        lineHeightMm,
        letterSpacingMm: input.density.letterSpacingMm * k,
        wordSpacingMm: configuration.layout.wordSpacingMm * k,
        paragraphSpacingMm: configuration.layout.paragraphSpacingMm * k,
        headingSpacingMm: configuration.layout.headingSpacingMm * k,
      };
      metricsCache.set(size, metrics);
      return metrics;
    };

    let page = createPage();
    // Top of the line being filled; its baseline is known only once the
    // line is complete (the largest size on the line decides it).
    let lineTopY = bounds.minY;
    // `baselineShiftMm`: powers sit higher than the line (indices on it)
    let pending: Array<
      Omit<LayoutGlyph, 'baselineYMm'> & { baselineShiftMm?: number }
    > = [];
    // Line top → em box bottom / lowest ink, the largest size on the line.
    let lineEmBottomMm = 0;
    let lineInkBottomMm = 0;
    let lineHeightMm = 0;
    let x = bounds.minX;
    // Where wrapped lines of the current paragraph start (left indent).
    let lineStartX = bounds.minX;
    // Right edge of the ink on the line being filled, and how the finished
    // line is moved into the free space (0 left, 0.5 centre, 1 right).
    let lineRightX = -Infinity;
    let lineShiftShare = 0;
    let glyphIndex = 0;
    // Indents live inside the effective margin and never reach under it.
    const indentX = (offsetMm: number) =>
      Math.max(
        bounds.minX,
        Math.min(bounds.minX + offsetMm, bounds.maxX - MIN_LINE_WIDTH_MM),
      );
    const pageIsEmpty = () =>
      page.glyphs.length === 0 &&
      (page.pictures?.length ?? 0) === 0 &&
      lineTopY <= bounds.minY + 1e-9;
    const newPage = () => {
      page = createPage();
      lineTopY = bounds.minY;
    };
    /** Places the filled line; `empty` sizes a line without glyphs. */
    const closeLine = (empty: TextMetrics) => {
      const emBottomMm =
        pending.length === 0
          ? (empty.emBottomOffsetMm ?? empty.emMm)
          : lineEmBottomMm;
      const inkBottomMm =
        pending.length === 0
          ? (empty.inkBottomOffsetMm ?? empty.emMm)
          : lineInkBottomMm;
      const heightMm = pending.length === 0 ? empty.lineHeightMm : lineHeightMm;
      if (lineTopY + inkBottomMm > bounds.maxY + 1e-9 && !pageIsEmpty()) {
        newPage();
      }
      // `baselineYMm` of a layout glyph is the bottom of its em box
      const baselineYMm = lineTopY + emBottomMm;
      const shiftMm =
        pending.length === 0
          ? 0
          : lineShiftShare * Math.max(0, bounds.maxX - lineRightX);
      for (const { baselineShiftMm = 0, ...glyph } of pending)
        page.glyphs.push({
          ...glyph,
          xMm: glyph.xMm + shiftMm,
          baselineYMm: baselineYMm + baselineShiftMm,
        });
      lineTopY += heightMm;
      pending = [];
      lineRightX = -Infinity;
      lineEmBottomMm = 0;
      lineInkBottomMm = 0;
      lineHeightMm = 0;
      x = lineStartX;
    };
    const advanceFor = (character: string, metrics: TextMetrics): number => {
      if (character === ' ') return metrics.wordSpacingMm;
      const glyph = glyphs.get(character);
      if (glyph === undefined) throw new CompilationError('MISSING_GLYPH');
      return (
        (glyph.advanceWidth / asset.unitsPerEm) * metrics.emMm +
        metrics.letterSpacingMm
      );
    };
    const cursive = input.writingStyle === 'CURSIVE';
    /**
     * Where a character goes when the pen is at `cursor`. In «пропись» a
     * Russian/Kyrgyz letter is positioned by its anchors: its entry lands on
     * the exit of the previous joined letter of the word.
     */
    const place = (
      character: string,
      cursor: number,
      previous: JoinPoint | null,
      joinNext: boolean,
      metrics: TextMetrics,
    ): Placement => {
      const glyph = character === ' ' ? undefined : glyphs.get(character);
      const joinsPrevious =
        previous !== null && connects(previous.character, character);
      const variant =
        cursive && glyph !== undefined && isCursiveLetter(character)
          ? cursiveFormVariant(
              glyph,
              joinsPrevious,
              joinNext,
              // which sample of the letter: fixed by its place on the line
              samplePick(
                `${input.sourceSha256}:${character}:${cursor.toFixed(2)}`,
              ),
            )
          : undefined;
      if (variant === undefined && glyph !== undefined) {
        // The letter starts where its ink starts, whatever empty space it
        // had in the template cell: letters stand as close as handwriting,
        // `letterSpacingMm` apart (a template cell is much wider than a
        // letter, so its advance would leave gaps like «П р и в е т»).
        const scale = metrics.emMm / asset.unitsPerEm;
        const right =
          cursor + (glyph.boundingBox.maxX - glyph.boundingBox.minX) * scale;
        return {
          originX: cursor - glyph.boundingBox.minX * scale,
          right,
          nextCursor: right + metrics.letterSpacingMm,
          join: null,
          joinPrevious: false,
        };
      }
      if (variant === undefined) {
        const advance = advanceFor(character, metrics);
        // Ink may reach past the advance (a dot written at the right of
        // its cell): the line wraps on whichever ends further right.
        const inkRight =
          glyph === undefined
            ? cursor
            : cursor +
              (glyph.boundingBox.maxX / asset.unitsPerEm) * metrics.emMm;
        return {
          originX: cursor,
          right: Math.max(cursor + advance, inkRight),
          nextCursor: cursor + advance,
          join: null,
          joinPrevious: false,
        };
      }
      const scale = metrics.emMm / asset.unitsPerEm;
      const written = writtenForm(variant, asset.unitsPerEm);
      const extent = writtenExtent(written);
      const joinPrevious = joinsPrevious && written.entry !== undefined;
      // A tail ending above the baseline flows into the next upstroke: the
      // lead-in is written from the height of the tail (the vectorizer cuts
      // it there), so the letter stands by that cut, close to the tail.
      const cut = joinPrevious
        ? cutLeadIn(
            written.strokes.map((stroke) =>
              stroke.points.map((point) => ({
                xMm: point.x * scale,
                yMm: point.y * scale,
              })),
            ),
            { xMm: written.entry!.x * scale, yMm: written.entry!.y * scale },
            { xMm: Number.NEGATIVE_INFINITY, yMm: previous.exitY * scale },
            LEAD_IN_CUT_EM * metrics.emMm,
            ANCHOR_REACH_EM * metrics.emMm,
          )
        : undefined;
      // the joining stroke needs room to climb or drop between the anchors
      const joinGap = !joinPrevious
        ? 0
        : cut !== undefined
          ? CUT_JOIN_GAP_EM * metrics.emMm
          : JOIN_GAP_EM * metrics.emMm +
            JOIN_SLOPE_RATIO *
              Math.abs(previous.exitY - written.entry!.y) *
              scale;
      const originX = !joinPrevious
        ? cursor - extent.minX * scale
        : cut !== undefined
          ? previous.exitX + joinGap - cut.xMm
          : previous.exitX + joinGap - written.entry!.x * scale;
      const right = originX + extent.maxX * scale;
      return {
        originX,
        right,
        nextCursor: right + metrics.letterSpacingMm,
        join:
          written.exit === undefined
            ? null
            : {
                character,
                exitX: originX + written.exit.x * scale,
                exitY: written.exit.y,
              },
        joinPrevious,
        variantId: variant.id,
      };
    };

    let pictureIndex = 0;
    for (const [blockIndex, block] of section.blocks.entries()) {
      if (block.kind === 'explicitPageBreak') {
        lineStartX = bounds.minX;
        if (!pageIsEmpty()) newPage();
        continue;
      }
      if (block.kind === 'picture') {
        // Pictures are drawn with the «drawings» tool when the order has
        // one, otherwise with the main text pen.
        const toolId =
          input.toolsByCategory.DRAWINGS ?? input.toolsByCategory.MAIN_TEXT;
        if (toolId === undefined) {
          throw new CompilationError(
            'MISSING_TOOL_MAPPING',
            block.sourceReference,
          );
        }
        const left = indentX(block.indentMm?.leftMm ?? 0);
        // Word size, shrunk to the text column and the page if larger
        const scale = Math.min(
          1,
          (bounds.maxX - left) / block.widthMm,
          (bounds.maxY - bounds.minY) / block.heightMm,
        );
        const heightMm = block.heightMm * scale;
        if (lineTopY + heightMm > bounds.maxY + 1e-9 && !pageIsEmpty()) {
          newPage();
        }
        const top = lineTopY;
        pictureIndex += 1;
        (page.pictures ??= []).push({
          id: `picture:${pictureIndex}`,
          lines: block.lines.map((line) =>
            line.map((point) => ({
              xMm: left + point.xMm * scale,
              yMm: top + point.yMm * scale,
            })),
          ),
          category: 'DRAWINGS',
          toolId,
          dependencyKey: `block:${blockIndex + 1}`,
          sourceReference: block.sourceReference,
        });
        // notebooks: the text after the picture stays on the line grid
        const occupied =
          grid === undefined
            ? heightMm
            : Math.ceil(heightMm / grid.lineHeightMm - 1e-9) *
              grid.lineHeightMm;
        lineTopY += occupied;
        lineStartX = bounds.minX;
        x = bounds.minX;
        continue;
      }
      const paragraphMetrics = metricsFor(
        block.fontSizePt ?? block.runs[0]?.fontSizePt,
      );
      let lastMetrics = paragraphMetrics;
      const indent = block.indentMm ?? { leftMm: 0, firstLineMm: 0 };
      lineStartX = indentX(indent.leftMm);
      x = indentX(indent.leftMm + indent.firstLineMm);
      lineShiftShare =
        block.alignment === 'center'
          ? 0.5
          : block.alignment === 'right'
            ? 1
            : 0;
      for (const run of block.runs) {
        const toolId = input.toolsByCategory[run.category];
        if (toolId === undefined) {
          throw new CompilationError(
            'MISSING_TOOL_MAPPING',
            run.sourceReference,
          );
        }
        const runMetrics = metricsFor(run.fontSizePt, run.sourceReference);
        lastMetrics = runMetrics;
        // A power or an index is the same handwriting, smaller: its em box
        // stands on the line's em box bottom (an index) or is raised to the
        // top of the line's em box (a power); the line keeps its own size.
        const metrics: TextMetrics =
          run.verticalAlign === undefined
            ? runMetrics
            : {
                ...runMetrics,
                emMm: runMetrics.emMm * SCRIPT_SCALE,
                letterSpacingMm: runMetrics.letterSpacingMm * SCRIPT_SCALE,
                wordSpacingMm: runMetrics.wordSpacingMm * SCRIPT_SCALE,
                emBottomOffsetMm:
                  runMetrics.emBottomOffsetMm ?? runMetrics.emMm,
                inkBottomOffsetMm:
                  runMetrics.inkBottomOffsetMm ?? runMetrics.emMm,
              };
        const baselineShiftMm =
          run.verticalAlign === 'superscript'
            ? -(1 - SCRIPT_SCALE) * runMetrics.emMm
            : run.verticalAlign === 'subscript'
              ? SUBSCRIPT_DROP * runMetrics.emMm
              : 0;
        // A character the handwriting has no cell for is written as «?»
        // (or left out) with a warning: one rare symbol must not stop a
        // whole order. The warning names each character for the operator.
        let text = '';
        for (const character of withGlyphFallbacks(run.text, (candidate) =>
          glyphs.has(candidate),
        )) {
          if (
            character === ' ' ||
            character === '\t' ||
            character === '\n' ||
            glyphs.has(character)
          ) {
            text += character;
            continue;
          }
          missingCharacters.add(describeCharacter(character));
          text += glyphs.has(MISSING_GLYPH_REPLACEMENT)
            ? MISSING_GLYPH_REPLACEMENT
            : ' ';
        }
        const segments = text.split(/(\s+)/u);
        for (const segment of segments) {
          if (segment.length === 0) continue;
          if (segment.includes('\n')) {
            const lines = segment.split('\n');
            for (const [lineIndex, line] of lines.entries()) {
              for (const character of line)
                x += advanceFor(character === '\t' ? ' ' : character, metrics);
              if (lineIndex < lines.length - 1) closeLine(metrics);
            }
            continue;
          }
          const characters = [...segment].map((character) =>
            character === '\t' ? ' ' : character,
          );
          const emit = (character: string, placed: Placement) => {
            if (character === ' ') return;
            glyphIndex += 1;
            pending.push({
              id: `glyph:${glyphIndex}`,
              character,
              xMm: placed.originX,
              heightMm: metrics.emMm,
              category: run.category,
              toolId,
              dependencyKey: `block:${blockIndex + 1}`,
              sourceReference: run.sourceReference,
              ...(placed.variantId === undefined
                ? {}
                : { variantId: placed.variantId }),
              ...(placed.joinPrevious ? { joinPrevious: true } : {}),
              ...(baselineShiftMm === 0 ? {} : { baselineShiftMm }),
            });
            lineEmBottomMm = Math.max(
              lineEmBottomMm,
              metrics.emBottomOffsetMm ?? metrics.emMm,
            );
            lineInkBottomMm = Math.max(
              lineInkBottomMm,
              metrics.inkBottomOffsetMm ?? metrics.emMm,
            );
            lineHeightMm = Math.max(lineHeightMm, metrics.lineHeightMm);
            lineRightX = Math.max(lineRightX, placed.right);
          };
          /** Lays out a piece of a word from `cursor` (letters joined). */
          const piece = (
            pieceCharacters: readonly string[],
            cursor: number,
          ) => {
            const placements: { character: string; placed: Placement }[] = [];
            let previous: JoinPoint | null = null;
            let right = cursor;
            for (const [index, character] of pieceCharacters.entries()) {
              const next = pieceCharacters[index + 1];
              const placed = place(
                character,
                cursor,
                previous,
                cursive && next !== undefined && connects(character, next),
                metrics,
              );
              placements.push({ character, placed });
              if (character !== ' ') right = Math.max(right, placed.right);
              cursor = placed.nextCursor;
              previous = placed.join;
            }
            return { placements, right, nextCursor: cursor };
          };
          const fits = (right: number) => right <= bounds.maxX + 1e-9;
          const write = (laid: ReturnType<typeof piece>) => {
            for (const { character, placed } of laid.placements)
              emit(character, placed);
            x = laid.nextCursor;
          };
          if (segment.trim().length === 0) {
            write(piece(characters, x));
            continue;
          }
          let rest = characters;
          while (rest.length > 0) {
            const whole = piece(rest, x);
            if (fits(whole.right)) {
              write(whole);
              break;
            }
            // Russian / Kyrgyz: the longest start of the word that fits with
            // a hyphen stays on this line; other words move whole.
            let hyphenated: ReturnType<typeof piece> | null = null;
            let breakAt = 0;
            if (glyphs.has('-')) {
              for (const point of hyphenationPoints(rest).reverse()) {
                const candidate = piece([...rest.slice(0, point), '-'], x);
                if (fits(candidate.right)) {
                  hyphenated = candidate;
                  breakAt = point;
                  break;
                }
              }
            }
            if (hyphenated !== null) {
              write(hyphenated);
              closeLine(metrics);
              rest = rest.slice(breakAt);
              continue;
            }
            if (x > lineStartX) {
              closeLine(metrics);
              continue;
            }
            // A word longer than the whole line is split where it overflows;
            // the join breaks there.
            let previous: JoinPoint | null = null;
            for (const [index, character] of rest.entries()) {
              const next = rest[index + 1];
              const joinNext =
                cursive && next !== undefined && connects(character, next);
              let placed = place(character, x, previous, joinNext, metrics);
              if (character !== ' ' && !fits(placed.right) && x > lineStartX) {
                closeLine(metrics);
                placed = place(character, x, null, joinNext, metrics);
              }
              emit(character, placed);
              x = placed.nextCursor;
              previous = placed.join;
            }
            break;
          }
        }
      }
      closeLine(lastMetrics);
      lineTopY +=
        block.kind === 'heading'
          ? paragraphMetrics.headingSpacingMm
          : paragraphMetrics.paragraphSpacingMm;
      lineShiftShare = 0;
      lineStartX = bounds.minX;
      x = bounds.minX;
    }

    if (missingCharacters.size > 0) {
      warnings.push({
        code: 'MISSING_GLYPHS_REPLACED',
        severity: 'WARNING',
        parameters: {
          count: missingCharacters.size,
          characters: [...missingCharacters].slice(0, 20).join(', '),
        },
      });
    }
    return { schemaVersion: 1, pages, warnings };
  }
}
