import { Injectable } from '@nestjs/common';
import { CompilationError } from '../compilation-errors.js';
import {
  connects,
  cursiveVariant,
  isCursiveLetter,
  JOIN_GAP_EM,
  joinedForm,
} from '../handwriting/cursive.js';
import {
  clampFontSizePt,
  lineHeightForFontSizeMm,
} from '../compiler-configuration.js';
import type {
  CompilationInput,
  CompilerConfiguration,
  HandwritingAsset,
  HandwritingGlyphVariant,
  LayoutGlyph,
  LayoutPage,
  NormalizedDocument,
  PageLayout,
  PageMarginsMm,
  PageSizeMm,
} from '../compilation.types.js';
import { describeCharacter, withGlyphFallbacks } from './glyph-fallbacks.js';
import { notebookMetrics } from './notebook-grid.js';

/** Exit of the last joined-writing letter, for the next letter to attach. */
interface JoinPoint {
  character: string;
  exitX: number;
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

const extentCache = new WeakMap<
  HandwritingGlyphVariant,
  { minX: number; maxX: number }
>();

function variantExtent(variant: HandwritingGlyphVariant): {
  minX: number;
  maxX: number;
} {
  const cached = extentCache.get(variant);
  if (cached !== undefined) return cached;
  const xs = variant.strokes.flatMap((stroke) =>
    stroke.points.map((point) => point.x),
  );
  const extent =
    xs.length === 0
      ? { minX: 0, maxX: 0 }
      : { minX: Math.min(...xs), maxX: Math.max(...xs) };
  extentCache.set(variant, extent);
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
                block.kind === 'explicitPageBreak'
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
    let pending: Array<Omit<LayoutGlyph, 'baselineYMm'>> = [];
    // Line top → em box bottom / lowest ink, the largest size on the line.
    let lineEmBottomMm = 0;
    let lineInkBottomMm = 0;
    let lineHeightMm = 0;
    let x = bounds.minX;
    // Where wrapped lines of the current paragraph start (left indent).
    let lineStartX = bounds.minX;
    let glyphIndex = 0;
    // Indents live inside the effective margin and never reach under it.
    const indentX = (offsetMm: number) =>
      Math.max(
        bounds.minX,
        Math.min(bounds.minX + offsetMm, bounds.maxX - MIN_LINE_WIDTH_MM),
      );
    const pageIsEmpty = () =>
      page.glyphs.length === 0 && lineTopY <= bounds.minY + 1e-9;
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
      for (const glyph of pending) page.glyphs.push({ ...glyph, baselineYMm });
      lineTopY += heightMm;
      pending = [];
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
      metrics: TextMetrics,
    ): Placement => {
      const glyph = character === ' ' ? undefined : glyphs.get(character);
      const variant =
        cursive && glyph !== undefined && isCursiveLetter(character)
          ? cursiveVariant(glyph)
          : undefined;
      if (
        variant === undefined &&
        gridMetrics !== null &&
        glyph !== undefined
      ) {
        // Notebook: the letter starts where its ink starts, whatever empty
        // space it had in the template cell.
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
      const extent = variantExtent(variant);
      const joinPrevious =
        previous !== null && connects(previous.character, character);
      let originX: number;
      if (joinPrevious) {
        const joined = joinedForm(variant, asset.unitsPerEm);
        originX =
          previous.exitX +
          (joined.trimmed ? JOIN_GAP_EM * metrics.emMm : 0) -
          joined.entry.x * scale;
      } else {
        originX =
          cursor - Math.min(variant.cursive.entry.x, extent.minX) * scale;
      }
      const right =
        originX + Math.max(extent.maxX, variant.cursive.exit.x) * scale;
      return {
        originX,
        right,
        nextCursor: right + metrics.letterSpacingMm,
        join: {
          character,
          exitX: originX + variant.cursive.exit.x * scale,
        },
        joinPrevious,
        variantId: variant.id,
      };
    };

    for (const [blockIndex, block] of section.blocks.entries()) {
      if (block.kind === 'explicitPageBreak') {
        lineStartX = bounds.minX;
        if (!pageIsEmpty()) newPage();
        continue;
      }
      const paragraphMetrics = metricsFor(
        block.fontSizePt ?? block.runs[0]?.fontSizePt,
      );
      let lastMetrics = paragraphMetrics;
      const indent = block.indentMm ?? { leftMm: 0, firstLineMm: 0 };
      lineStartX = indentX(indent.leftMm);
      x = indentX(indent.leftMm + indent.firstLineMm);
      for (const run of block.runs) {
        const toolId = input.toolsByCategory[run.category];
        if (toolId === undefined) {
          throw new CompilationError(
            'MISSING_TOOL_MAPPING',
            run.sourceReference,
          );
        }
        const metrics = metricsFor(run.fontSizePt, run.sourceReference);
        lastMetrics = metrics;
        const text = withGlyphFallbacks(run.text, (character) =>
          glyphs.has(character),
        );
        for (const character of text) {
          if (
            character !== ' ' &&
            character !== '\t' &&
            character !== '\n' &&
            !glyphs.has(character)
          ) {
            throw new CompilationError(
              'MISSING_GLYPH',
              `${run.sourceReference}: ${describeCharacter(character)}`,
            );
          }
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
          // Dry run from x = 0 gives the width of the whole word.
          let measureCursor = 0;
          let measurePrevious: JoinPoint | null = null;
          for (const character of characters) {
            const measured = place(
              character,
              measureCursor,
              measurePrevious,
              metrics,
            );
            measureCursor = measured.nextCursor;
            measurePrevious = measured.join;
          }
          const segmentWidth = measureCursor;
          if (
            segment.trim().length > 0 &&
            x > lineStartX &&
            x + segmentWidth > bounds.maxX
          ) {
            closeLine(metrics);
          }
          let previous: JoinPoint | null = null;
          for (const character of characters) {
            let placed = place(character, x, previous, metrics);
            if (character !== ' ' && placed.right > bounds.maxX + 1e-9) {
              // A word longer than the line is split; the join breaks there.
              closeLine(metrics);
              placed = place(character, x, null, metrics);
            }
            if (character !== ' ') {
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
            }
            x = placed.nextCursor;
            previous = placed.join;
          }
        }
      }
      closeLine(lastMetrics);
      lineTopY +=
        block.kind === 'heading'
          ? paragraphMetrics.headingSpacingMm
          : paragraphMetrics.paragraphSpacingMm;
      lineStartX = bounds.minX;
      x = bounds.minX;
    }

    return { schemaVersion: 1, pages, warnings };
  }
}
