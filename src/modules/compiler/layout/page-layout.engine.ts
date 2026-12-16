import { Injectable } from '@nestjs/common';
import { CompilationError } from '../compilation-errors.js';
import {
  connects,
  cursiveFormVariant,
  isCursiveLetter,
  JOIN_GAP_EM,
  JOIN_SLOPE_RATIO,
  joinsFromAbove,
  letterBody,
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
  NormalizedBlock,
  NormalizedDocument,
  NormalizedParagraph,
  NormalizedTable,
  NormalizedTextRun,
  PageLayout,
  PageMarginsMm,
  PageSizeMm,
} from '../compilation.types.js';
import { describeCharacter, withGlyphFallbacks } from './glyph-fallbacks.js';
import { handCase, withSlips } from './hand-case.js';
import { hyphenationPoints } from './hyphenation.js';
import {
  measureHand,
  notebookMetrics,
  wordLineMetrics,
} from './notebook-grid.js';
import { evenScripts } from '../handwriting/script-height.js';

/**
 * Smallest share of its size a picture is shrunk to so that it still fits
 * on the rest of a page; a picture that would need more goes to the next.
 */
/**
 * A word is hyphenated only when moving it whole would leave more than this
 * share of the line empty: people seldom hyphenate, a hyphen on nearly
 * every line gives a machine away.
 */
export const HYPHENATE_MIN_ROOM_SHARE = 0.22;
export const PICTURE_MIN_FIT_SCALE = 0.7;

/** Exit of the last joined-writing letter, for the next letter to attach. */
interface JoinPoint {
  character: string;
  exitX: number;
  /** Height of the exit in font units. */
  exitY: number;
  /** Rightmost ink of the letter (mm): the next one starts no further left. */
  right: number;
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

/** How far a joined letter may reach under the previous one (em). */
const LETTER_OVERLAP_EM = 0.01;

/** Extra room between letters and the space between words of a hand (mm). */
interface HandFit {
  letterMm: number;
  wordMm: number;
}
/** Limits of the fitted room between letters (em): a bad sample stays sane. */
export const HAND_FIT_MAX_LETTER_EM = 0.25;
export const HAND_FIT_MAX_TIGHTEN_EM = 0.05;
export const HAND_FIT_MAX_PRINT_LETTER_EM = 0.1;
/** The gap between words is at least this many gaps between letters. */
export const WORD_TO_LETTER_GAP = 2.5;
/**
 * An apostrophe inside a word (I'm, don't, it’s) hangs above the letters: a
 * hand writes the next letter under its tail, not a whole letter gap after
 * it, or the word falls apart («I'  m»): the next letter starts this share
 * of the apostrophe's ink width after its left edge, with no gap of its own.
 */
export const APOSTROPHE_TUCK_SHARE = 0.4;
/**
 * The space between two words is this share wider or narrower than the
 * hand's usual one, a new amount each time: on written pages the gaps
 * between words of one line differ by about a fifth either way.
 */
export const WORD_GAP_SPREAD = 0.25;
const APOSTROPHES = new Set([...`'’`]);
/** The fitted space between words is never narrower than this (em). */
export const HAND_FIT_MIN_WORD_EM = 0.05;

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

/** Word's default left / right cell margin. */
const TABLE_CELL_PADDING_X_MM = 1.9;
/** Room above and below the text of a cell. */
const TABLE_CELL_PADDING_Y_MM = 1;
/** A single line in Word is about 1.15 of the font size (Times, Calibri). */
const WORD_SINGLE_LINE_EM = 1.15;
const MM_PER_PT = 25.4 / 72;
/**
 * A gap between words, in lowercase letter heights. Measured on written
 * pages (Russian notebook pages and English lines), hands leave between
 * words about one and a half to two letters «о»; one read as typed.
 */
export const WORD_GAP_X_HEIGHTS = 1.5;

interface Point {
  xMm: number;
  yMm: number;
}

/** Text runs of a block, including every cell of a table. */
function blockRuns(block: NormalizedBlock): NormalizedTextRun[] {
  if (block.kind === 'paragraph' || block.kind === 'heading') return block.runs;
  if (block.kind === 'table') {
    return block.rows.flatMap((row) =>
      row.cells.flatMap((cell) =>
        cell.paragraphs.flatMap((paragraph) => paragraph.runs),
      ),
    );
  }
  return [];
}

/** Written in place of a character the handwriting has no cell for. */
const MISSING_GLYPH_REPLACEMENT = '?';

@Injectable()
export class PageLayoutEngine {
  layout(
    document: NormalizedDocument,
    sourceAsset: HandwritingAsset,
    configuration: CompilerConfiguration,
    input: CompilationInput,
    allowA3: boolean,
  ): PageLayout {
    // Latin capitals as tall as the Cyrillic ones
    const asset = evenScripts(sourceAsset);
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
    /**
     * Where text flows: the page's text column, or the inside of a table
     * cell while that cell is being laid out (no page breaks there).
     */
    const column = { minX: bounds.minX, maxX: bounds.maxX, maxY: bounds.maxY };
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
    let handMeasure: ReturnType<typeof measureHand> | undefined;
    // Every character the document writes (with fallbacks for missing ones)
    const writtenCharacters = section.blocks.flatMap((block) =>
      blockRuns(block).flatMap((run) => [
        ...withGlyphFallbacks(run.text, (character) => glyphs.has(character)),
      ]),
    );
    // A document that sets Word spacing anywhere is laid out by Word's
    // rules, where a paragraph that declares none has none (docDefaults
    // empty, Normal style bare): only a document with no spacing at all
    // gets the configured gaps.
    const declaresSpacing = section.blocks.some((block) =>
      block.kind === 'table'
        ? block.rows.some((row) =>
            row.cells.some((cell) =>
              cell.paragraphs.some(
                (paragraph) => paragraph.spacing !== undefined,
              ),
            ),
          )
        : (block.kind === 'paragraph' || block.kind === 'heading') &&
          block.spacing !== undefined,
    );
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
              writtenCharacters,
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
      // the hand is sized by its ink, as Word sets a font on its line
      handMeasure ??= measureHand(
        asset,
        input.writingStyle === 'CURSIVE',
        writtenCharacters,
      );
      const fit = wordLineMetrics(handMeasure, lineHeightMm);
      const metrics: TextMetrics = {
        emMm: fit.emMm,
        lineHeightMm,
        letterSpacingMm: input.density.letterSpacingMm * k,
        wordSpacingMm: WORD_GAP_X_HEIGHTS * fit.xHeightMm,
        emBottomOffsetMm: fit.emBottomOffsetMm,
        inkBottomOffsetMm: fit.inkBottomOffsetMm,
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
        column.minX,
        Math.min(
          column.minX + offsetMm,
          Math.max(column.minX, column.maxX - MIN_LINE_WIDTH_MM),
        ),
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
      if (lineTopY + inkBottomMm > column.maxY + 1e-9 && !pageIsEmpty()) {
        newPage();
      }
      // `baselineYMm` of a layout glyph is the bottom of its em box
      const baselineYMm = lineTopY + emBottomMm;
      const shiftMm =
        pending.length === 0
          ? 0
          : lineShiftShare * Math.max(0, column.maxX - lineRightX);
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
      if (character === ' ') return handFit(metrics).wordMm;
      const glyph = glyphs.get(character);
      if (glyph === undefined) throw new CompilationError('MISSING_GLYPH');
      return (
        (glyph.advanceWidth / asset.unitsPerEm) * metrics.emMm +
        metrics.letterSpacingMm
      );
    };
    const cursive = input.writingStyle === 'CURSIVE';
    /**
     * Room the client's own hand leaves between letters and between words
     * (mm, for one text size). A personal hand carries words the client
     * wrote with a pen (`hand.words`): each sample word is laid out here
     * as the client's letters, and the extra room between its letters is
     * whatever makes it as wide as the written one (the median over the
     * words). The space between words is the client's median gap.
     */
    const handFits = new Map<TextMetrics, HandFit>();
    let fitting = false;
    const handFit = (metrics: TextMetrics): HandFit => {
      const plain: HandFit = { letterMm: 0, wordMm: metrics.wordSpacingMm };
      const samples = asset.hand?.words;
      if (fitting || samples === undefined || samples.length === 0)
        return plain;
      const known = handFits.get(metrics);
      if (known !== undefined) return known;
      fitting = true;
      try {
        const letterShares: number[] = [];
        const wordGaps: number[] = [];
        for (const sample of samples) {
          const characters = [...sample.text];
          if (sample.gapAfterEm !== undefined)
            wordGaps.push(sample.gapAfterEm * metrics.emMm);
          if (
            characters.length < 2 ||
            characters.some((character) => !glyphs.has(character))
          )
            continue;
          let cursor = 0;
          let right = 0;
          let previous: JoinPoint | null = null;
          for (const [index, character] of characters.entries()) {
            const next = characters[index + 1];
            const placed = place(
              character,
              cursor,
              previous,
              cursive && next !== undefined && connects(character, next),
              metrics,
            );
            right = Math.max(right, placed.right);
            cursor = placed.nextCursor;
            previous = placed.join;
          }
          letterShares.push(
            (sample.widthEm * metrics.emMm - right) / (characters.length - 1),
          );
        }
        const median = (values: number[]) =>
          [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
        // Letters set apart (print) stand closer than the same letters
        // joined: a joining line takes room a gap does not.
        const letterMm = Math.min(
          (cursive ? HAND_FIT_MAX_LETTER_EM : HAND_FIT_MAX_PRINT_LETTER_EM) *
            metrics.emMm,
          Math.max(
            -HAND_FIT_MAX_TIGHTEN_EM * metrics.emMm,
            median(letterShares) ?? 0,
          ),
        );
        const gapMm = median(wordGaps);
        // room after a letter before the space is added to it
        const letterGapMm = metrics.letterSpacingMm + letterMm;
        const fit: HandFit = {
          letterMm,
          wordMm: Math.max(
            HAND_FIT_MIN_WORD_EM * metrics.emMm,
            // words must read as words: their gap well over a letter gap
            Math.max(
              gapMm ?? metrics.wordSpacingMm + letterGapMm,
              WORD_TO_LETTER_GAP * letterGapMm,
            ) - letterGapMm,
          ),
        };
        handFits.set(metrics, fit);
        return fit;
      } finally {
        fitting = false;
      }
    };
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
          nextCursor:
            right + metrics.letterSpacingMm + handFit(metrics).letterMm,
          join: null,
          joinPrevious: false,
        };
      }
      if (variant === undefined) {
        // a hand never leaves two gaps between words alike
        const advance =
          character === ' '
            ? advanceFor(character, metrics) *
              (1 +
                WORD_GAP_SPREAD *
                  ((samplePick(
                    `${input.sourceSha256}:gap:${lineTopY.toFixed(2)}:${cursor.toFixed(2)}`,
                  ) /
                    0xffffffff) *
                    2 -
                    1))
            : advanceFor(character, metrics);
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
      const written = writtenForm(
        variant,
        asset.unitsPerEm,
        letterBody(asset),
        asset.hand?.source !== 'pen',
      );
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
      // from a high tail the join goes to where the letter's pen starts
      const anchor =
        joinPrevious &&
        cut === undefined &&
        written.start !== undefined &&
        joinsFromAbove(previous.exitY, written.entry!.y, letterBody(asset))
          ? written.start
          : written.entry;
      // the joining stroke needs room to climb or drop between the anchors
      const joinGap = !joinPrevious
        ? 0
        : cut !== undefined
          ? CUT_JOIN_GAP_EM * metrics.emMm
          : JOIN_GAP_EM * metrics.emMm +
            JOIN_SLOPE_RATIO * Math.abs(previous.exitY - anchor!.y) * scale;
      const joinedX = !joinPrevious
        ? cursor - extent.minX * scale
        : cut !== undefined
          ? previous.exitX + joinGap - cut.xMm
          : previous.exitX + joinGap - anchor!.x * scale;
      // a joined letter never runs into the one before it (the first leg of
      // «т» leans left of where its pen starts)
      // ... and stands as far from it as the client's joins are long
      const originX = !joinPrevious
        ? joinedX
        : Math.max(
            joinedX,
            previous.right -
              LETTER_OVERLAP_EM * metrics.emMm -
              extent.minX * scale,
          ) + handFit(metrics).letterMm;
      const right = originX + extent.maxX * scale;
      return {
        originX,
        right,
        nextCursor: right + metrics.letterSpacingMm + handFit(metrics).letterMm,
        join:
          written.exit === undefined
            ? null
            : {
                character,
                exitX: originX + written.exit.x * scale,
                exitY: written.exit.y,
                right,
              },
        joinPrevious,
        variantId: variant.id,
      };
    };

    // Space between paragraphs as Word does it: the space after the
    // previous paragraph (already below it) + the space before the next.
    let previousParagraph: NormalizedParagraph | null = null;
    let spaceAfterMm: { page: LayoutPage; mm: number } | null = null;
    /**
     * Word spacing of a paragraph in handwriting sizes. A Word line of the
     * font (≈ 1.15 of its size) becomes the handwriting line of that size,
     * and every Word distance grows in the same proportion. Notebooks keep
     * their grid; a document without Word spacing keeps the configured one.
     */
    const paragraphSpacing = (
      block: NormalizedParagraph,
      metrics: TextMetrics,
    ): {
      beforeMm: number;
      afterMm: number;
      line: (runMetrics: TextMetrics) => number;
    } => {
      const spacing =
        block.spacing ??
        (declaresSpacing && block.kind !== 'heading'
          ? { beforeMm: 0, afterMm: 0, styleId: '' }
          : undefined);
      // On a notebook grid the lines keep the grid and Word's sizes are
      // ignored, but a paragraph Word sets with no space before or after
      // (lines of code, a list typed line by line) follows the previous
      // one directly: half a cell after each of them stretched a page of
      // code to half again its length.
      if (
        grid !== undefined &&
        block.kind !== 'heading' &&
        spacing !== undefined &&
        (spacing.beforeLines ?? spacing.beforeMm) === 0 &&
        (spacing.afterLines ?? spacing.afterMm) === 0
      ) {
        return {
          beforeMm: 0,
          afterMm: 0,
          line: (runMetrics) => runMetrics.lineHeightMm,
        };
      }
      if (
        spacing === undefined ||
        grid !== undefined ||
        typography === undefined
      ) {
        return {
          beforeMm: 0,
          afterMm:
            block.kind === 'heading'
              ? metrics.headingSpacingMm
              : metrics.paragraphSpacingMm,
          line: (runMetrics) => runMetrics.lineHeightMm,
        };
      }
      const sizePt = clampFontSizePt(
        block.fontSizePt ??
          block.runs[0]?.fontSizePt ??
          typography.defaultFontSizePt,
        typography,
      );
      const scale =
        metrics.lineHeightMm / (sizePt * WORD_SINGLE_LINE_EM * MM_PER_PT);
      const lineRule = spacing.line;
      return {
        beforeMm:
          spacing.beforeLines !== undefined
            ? spacing.beforeLines * metrics.lineHeightMm
            : spacing.beforeMm * scale,
        afterMm:
          spacing.afterLines !== undefined
            ? spacing.afterLines * metrics.lineHeightMm
            : spacing.afterMm * scale,
        line: (runMetrics) =>
          lineRule === undefined
            ? runMetrics.lineHeightMm
            : lineRule.rule === 'auto'
              ? runMetrics.lineHeightMm * lineRule.multiple
              : lineRule.rule === 'atLeast'
                ? Math.max(runMetrics.lineHeightMm, lineRule.mm * scale)
                : // exact: never so tight that letters run into each other
                  Math.max(runMetrics.emMm, lineRule.mm * scale),
      };
    };

    const layoutParagraph = (
      typed: NormalizedParagraph,
      blockIndex: number,
      spaceAfter: boolean,
      inCell = false,
    ) => {
      // no slips in a table: its cells are filled in with care
      const block = inCell ? handCase(typed) : withSlips(handCase(typed));
      const baseMetrics = metricsFor(
        block.fontSizePt ?? block.runs[0]?.fontSizePt,
      );
      const spacing = paragraphSpacing(block, baseMetrics);
      const spaced = (metrics: TextMetrics): TextMetrics => {
        const lineHeight = spacing.line(metrics);
        return lineHeight === metrics.lineHeightMm
          ? metrics
          : { ...metrics, lineHeightMm: lineHeight };
      };
      const paragraphMetrics = spaced(baseMetrics);
      // contextual spacing: no gap between paragraphs of the same style
      const sameStyle =
        previousParagraph?.spacing !== undefined &&
        block.spacing !== undefined &&
        previousParagraph.spacing.styleId === block.spacing.styleId;
      if (
        sameStyle &&
        previousParagraph?.spacing?.contextual === true &&
        spaceAfterMm !== null &&
        spaceAfterMm.page === page
      ) {
        lineTopY -= spaceAfterMm.mm;
      }
      // no space before at the top of a page (or of a cell)
      if (
        !(sameStyle && block.spacing?.contextual === true) &&
        !pageIsEmpty()
      ) {
        lineTopY += spacing.beforeMm;
      }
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
        const runMetrics = spaced(
          metricsFor(run.fontSizePt, run.sourceReference),
        );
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
          // the hand writes the start and the end of a word differently
          const wordLength = characters.filter(
            (character) => character !== ' ',
          ).length;
          let wordIndex = 0;
          const emit = (character: string, placed: Placement) => {
            if (character === ' ') return;
            glyphIndex += 1;
            const word = { index: wordIndex, length: wordLength };
            wordIndex += 1;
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
              ...(run.struck === undefined ? {} : { struck: run.struck }),
              word,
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
              const tucked =
                APOSTROPHES.has(character) &&
                placed.join === null &&
                index > 0 &&
                /\p{L}/u.test(pieceCharacters[index - 1]!) &&
                next !== undefined &&
                /\p{L}/u.test(next);
              cursor = tucked
                ? Math.min(
                    placed.nextCursor,
                    cursor + APOSTROPHE_TUCK_SHARE * (placed.right - cursor),
                  )
                : placed.nextCursor;
              previous = placed.join;
            }
            return { placements, right, nextCursor: cursor };
          };
          const fits = (right: number) => right <= column.maxX + 1e-9;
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
            // A hand hyphenates rarely: only when moving the word would
            // leave a wide gap at the end of the line.
            let hyphenated: ReturnType<typeof piece> | null = null;
            let breakAt = 0;
            if (
              glyphs.has('-') &&
              column.maxX - x >
                HYPHENATE_MIN_ROOM_SHARE * (column.maxX - lineStartX)
            ) {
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
      previousParagraph = block;
      spaceAfterMm = spaceAfter ? { page, mm: spacing.afterMm } : null;
      if (spaceAfterMm !== null) lineTopY += spaceAfterMm.mm;
      lineShiftShare = 0;
      lineStartX = column.minX;
      x = column.minX;
    };
    /**
     * A Word table: its column widths stay as in Word (shrunk evenly only
     * when wider than the text column), every border is drawn, and the text
     * of each cell wraps inside the cell in the handwriting. A row is as tall
     * as Word says, or taller when the handwriting needs more room; a row
     * that does not fit goes to the next page with its own top border.
     */
    const layoutTable = (block: NormalizedTable, blockIndex: number) => {
      const borderTool =
        input.toolsByCategory.DRAWINGS ?? input.toolsByCategory.MAIN_TEXT;
      if (borderTool === undefined) {
        throw new CompilationError(
          'MISSING_TOOL_MAPPING',
          block.sourceReference,
        );
      }
      const available = bounds.maxX - bounds.minX;
      const declared = block.columnsMm.reduce((sum, width) => sum + width, 0);
      const columnsMm =
        declared > 0
          ? block.columnsMm
          : block.columnsMm.map(() => available / block.columnsMm.length);
      const total = columnsMm.reduce((sum, width) => sum + width, 0);
      if (total <= 0 || block.rows.length === 0) return;
      const scale = Math.min(1, available / total);
      const width = total * scale;
      const left =
        block.alignment === 'center'
          ? bounds.minX + (available - width) / 2
          : block.alignment === 'right'
            ? bounds.maxX - width
            : bounds.minX +
              Math.max(0, Math.min(block.indentMm, available - width));
      const edges = [left];
      for (const columnWidth of columnsMm)
        edges.push(edges.at(-1)! + columnWidth * scale);
      const padY = grid === undefined ? TABLE_CELL_PADDING_Y_MM : 0;
      const snap = (heightMm: number) =>
        grid === undefined
          ? heightMm
          : Math.ceil(heightMm / grid.lineHeightMm - 1e-9) * grid.lineHeightMm;

      if (pending.length > 0) closeLine(metricsFor(undefined));
      lineShiftShare = 0;
      let lines: Point[][] = [];
      let borderIndex = 0;
      let firstRowOnPage = true;
      let lastRowEdges: Array<[number, number]> = [];
      /** Closes the borders written on this page with a bottom line. */
      const flushBorders = (bottom: number) => {
        for (const [from, to] of lastRowEdges) {
          lines.push([
            { xMm: from, yMm: bottom },
            { xMm: to, yMm: bottom },
          ]);
        }
        if (lines.length === 0) return;
        borderIndex += 1;
        (page.pictures ??= []).push({
          id: `table:${blockIndex + 1}:${borderIndex}`,
          lines,
          category: 'DRAWINGS',
          toolId: borderTool,
          dependencyKey: `block:${blockIndex + 1}`,
          sourceReference: block.sourceReference,
        });
        lines = [];
      };

      for (const row of block.rows) {
        // 1. every cell laid out on its own, from y = 0 of the cell
        let gridColumn = 0;
        const laidCells = row.cells.map((cell) => {
          const from = edges[Math.min(gridColumn, edges.length - 1)]!;
          gridColumn += Math.max(1, cell.span);
          const to = edges[Math.min(gridColumn, edges.length - 1)]!;
          const padX = Math.min(TABLE_CELL_PADDING_X_MM, (to - from) * 0.1);
          const saved = {
            page,
            lineTopY,
            x,
            lineStartX,
            minX: column.minX,
            maxX: column.maxX,
            maxY: column.maxY,
            previousParagraph,
            spaceAfterMm,
          };
          const scratch: LayoutPage = { ...page, glyphs: [], pictures: [] };
          page = scratch;
          column.minX = from + padX;
          column.maxX = Math.max(column.minX + 1, to - padX);
          column.maxY = Number.POSITIVE_INFINITY;
          lineTopY = 0;
          x = column.minX;
          lineStartX = column.minX;
          previousParagraph = null;
          spaceAfterMm = null;
          const paragraphs = cell.mergedWithAbove ? [] : cell.paragraphs;
          paragraphs.forEach((paragraph, index) => {
            layoutParagraph(
              paragraph,
              blockIndex,
              index < paragraphs.length - 1,
              true,
            );
          });
          const contentHeight = lineTopY;
          const glyphsOfCell = scratch.glyphs;
          page = saved.page;
          lineTopY = saved.lineTopY;
          x = saved.x;
          lineStartX = saved.lineStartX;
          column.minX = saved.minX;
          column.maxX = saved.maxX;
          column.maxY = saved.maxY;
          previousParagraph = saved.previousParagraph;
          spaceAfterMm = saved.spaceAfterMm;
          return { cell, from, to, contentHeight, glyphs: glyphsOfCell };
        });
        if (laidCells.length === 0) continue;
        const contentHeight = Math.max(
          0,
          ...laidCells.map((laid) => laid.contentHeight),
        );
        const rowHeight = snap(
          Math.max(
            row.minHeightMm,
            contentHeight + 2 * padY,
            metricsFor(undefined).lineHeightMm,
          ),
        );
        // 2. a row that does not fit starts on the next page
        if (lineTopY + rowHeight > bounds.maxY + 1e-9 && !pageIsEmpty()) {
          flushBorders(lineTopY);
          newPage();
          firstRowOnPage = true;
        }
        const top = lineTopY;
        const bottom = top + rowHeight;
        // 3. borders: top of a cell (unless it continues the merged cell
        //    above on the same page), left of every cell, right of the row
        for (const laid of laidCells) {
          if (firstRowOnPage || !laid.cell.mergedWithAbove) {
            lines.push([
              { xMm: laid.from, yMm: top },
              { xMm: laid.to, yMm: top },
            ]);
          }
          lines.push([
            { xMm: laid.from, yMm: top },
            { xMm: laid.from, yMm: bottom },
          ]);
        }
        const rowRight = laidCells.at(-1)!.to;
        lines.push([
          { xMm: rowRight, yMm: top },
          { xMm: rowRight, yMm: bottom },
        ]);
        // 4. the text moved into its cell
        for (const laid of laidCells) {
          const free = Math.max(0, rowHeight - 2 * padY - laid.contentHeight);
          const offset =
            top +
            padY +
            (laid.cell.verticalAlign === 'center'
              ? free / 2
              : laid.cell.verticalAlign === 'bottom'
                ? free
                : 0);
          for (const glyph of laid.glyphs) {
            page.glyphs.push({
              ...glyph,
              baselineYMm: glyph.baselineYMm + offset,
            });
          }
        }
        lineTopY = bottom;
        lastRowEdges = laidCells.map(
          (laid) => [laid.from, laid.to] as [number, number],
        );
        firstRowOnPage = false;
      }
      flushBorders(lineTopY);
      // the text after the table: one paragraph gap below it
      previousParagraph = null;
      spaceAfterMm = { page, mm: metricsFor(undefined).paragraphSpacingMm };
      lineTopY += spaceAfterMm.mm;
      lineStartX = bounds.minX;
      x = bounds.minX;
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
        let scale = Math.min(
          1,
          (bounds.maxX - left) / block.widthMm,
          (bounds.maxY - bounds.minY) / block.heightMm,
        );
        let heightMm = block.heightMm * scale;
        const roomMm = bounds.maxY - lineTopY;
        if (heightMm > roomMm + 1e-9 && !pageIsEmpty()) {
          // a picture a little too tall for the rest of the page is made
          // smaller there, not moved on: a moved flowchart left half of
          // every page of a report empty
          if (roomMm >= heightMm * PICTURE_MIN_FIT_SCALE) {
            scale *= roomMm / heightMm;
            heightMm = roomMm;
          } else {
            newPage();
          }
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
        previousParagraph = null;
        spaceAfterMm = null;
        lineStartX = bounds.minX;
        x = bounds.minX;
        continue;
      }
      if (block.kind === 'table') {
        layoutTable(block, blockIndex);
        continue;
      }
      layoutParagraph(block, blockIndex, true);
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
