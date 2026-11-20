export type { ContentCategory } from '../../generated/prisma/enums.js';
import type { ContentCategory } from '../../generated/prisma/enums.js';

export interface CompilationWarning {
  code: string;
  severity: 'WARNING';
  sourceReference?: string;
  parameters?: Record<string, string | number | boolean>;
}

export interface CompilationInput {
  schemaVersion: 1;
  compilationId: string;
  orderId: string;
  orderVersion: number;
  sourceFileId: string;
  sourceSha256: string;
  documentAnalysisId: string;
  documentAnalysisVersion: number;
  parserVersion: string;
  renderer: { name: string; version: string };
  pageCount: number;
  paperSizes: unknown;
  contentCategories: ContentCategory[];
  handwritingProfileId: string;
  handwritingAsset: {
    id: string;
    version: number;
    sha256: string;
  };
  toolsByCategory: Partial<Record<ContentCategory, string>>;
  density: { glyphHeightMm: number; letterSpacingMm: number };
  compilerConfiguration: {
    id: string;
    version: number;
    checksum: string;
  };
  /**
   * Unreachable strip of the sheet on each side for the verified plotter
   * profile(s) of the order media. The layout margin on a side is
   * max(document margin, plotter margin). Absent in older snapshots.
   */
  plotterMarginsMm?: PageMarginsMm;
  /**
   * Page of the order media when it does not follow the document (A5 sheets
   * and notebooks: 135 × 190 mm, Word margins ignored). Absent = the page
   * size and margins of the document, as in all older snapshots.
   */
  pageGeometry?: {
    widthMm: number;
    heightMm: number;
    ignoreDocumentMargins: boolean;
    /** Notebook lines: fixed line height and letter size, Word sizes ignored. */
    grid?: NotebookGrid;
  };
  /** Absent = PRINT (all snapshots before «пропись»). */
  writingStyle?: WritingStyle;
  createdAt: string;
}

/**
 * Notebook writing grid (A5 sheets and notebooks, 5 mm cells): every line
 * is `lineHeightMm` (two cells) with no gap between lines, the first line
 * starts at the top-left corner of the writing area, paragraphs are
 * separated by `paragraphSpacingMm` (one cell). A lowercase letter is
 * `xHeightMm` (one cell) tall unless the tallest character would then rise
 * more than `maxAscentMm` above the baseline.
 */
export interface NotebookGrid {
  lineHeightMm: number;
  paragraphSpacingMm: number;
  xHeightMm: number;
  maxAscentMm: number;
}

export interface PageSizeMm {
  width: number;
  height: number;
}

export interface PageMarginsMm {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface NormalizedTextRun {
  text: string;
  category: ContentCategory;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color: string | null;
  sourceReference: string;
  /** Word size in points (`w:sz` / 2) as declared; absent → configuration default. */
  fontSizePt?: number;
  /** Powers and indices: written smaller, above or below the line. */
  verticalAlign?: 'superscript' | 'subscript';
}

/**
 * Paragraph indentation from DOCX `w:ind`, measured from the page's text
 * area (inside the effective margin). `firstLineMm` is relative to `leftMm`;
 * negative means a hanging first line.
 */
export interface ParagraphIndentMm {
  leftMm: number;
  firstLineMm: number;
}

/** DOCX `w:jc` other than left; justified text is written from the left. */
export type ParagraphAlignment = 'center' | 'right';

export type NormalizedBlock =
  | {
      kind: 'paragraph' | 'heading';
      runs: NormalizedTextRun[];
      sourceReference: string;
      /** Absent when the paragraph has no indentation. */
      indentMm?: ParagraphIndentMm;
      /** Absent for left (and justified) paragraphs. */
      alignment?: ParagraphAlignment;
      /** Size of the paragraph mark: height of an empty paragraph. */
      fontSizePt?: number;
    }
  | {
      kind: 'explicitPageBreak';
      sourceReference: string;
    }
  | {
      /** A picture of the DOCX, already turned into pen lines. */
      kind: 'picture';
      sourceReference: string;
      /** Size in Word (`wp:extent`). */
      widthMm: number;
      heightMm: number;
      /** Pen lines, mm from the picture's top-left corner at Word size. */
      lines: Array<Array<{ xMm: number; yMm: number }>>;
      indentMm?: ParagraphIndentMm;
    };

export interface NormalizedSection {
  paperSizeMm: PageSizeMm;
  orientation: 'PORTRAIT' | 'LANDSCAPE';
  marginsMm: PageMarginsMm;
  blocks: NormalizedBlock[];
}

export interface NormalizedDocument {
  schemaVersion: 1;
  sourceSha256: string;
  sections: NormalizedSection[];
  warnings: CompilationWarning[];
}

export interface HandwritingPoint {
  x: number;
  y: number;
}

export interface HandwritingStroke {
  points: HandwritingPoint[];
  closed: boolean;
}

export interface HandwritingGlyphVariant {
  id: string;
  strokes: HandwritingStroke[];
  /**
   * Present only on the joined-writing («пропись») form of a Cyrillic
   * letter: where the connecting stroke enters and leaves the letter, in
   * font units. Print text never uses such a variant.
   */
  cursive?: CursiveAnchors;
}

/**
 * Place of a joined form in a word: `initial` starts a word (joined only to
 * the right), `medial` is joined on both sides, `final` ends a word.
 */
export type CursiveForm = 'initial' | 'medial' | 'final' | 'free';

export interface CursiveAnchors {
  /** Absent on a form that starts a word. */
  entry?: { x: number; y: number };
  /** Absent on a form that ends a word (and on «Г», «П», «Т»). */
  exit?: { x: number; y: number };
  /**
   * HW-SFF-6.0 forms; older handwriting has one form, used as `medial`.
   * `free` (HW-SFF-7.0-C): one form for every place in a word, its samples
   * written as inside a word; either join may be missing.
   */
  form?: CursiveForm;
}

/** PRINT — letters apart (default); CURSIVE — joined Cyrillic «пропись». */
export type WritingStyle = 'PRINT' | 'CURSIVE';

export interface HandwritingGlyph {
  unicodeSequence: string;
  advanceWidth: number;
  boundingBox: { minX: number; minY: number; maxX: number; maxY: number };
  variants: HandwritingGlyphVariant[];
}

export interface HandwritingAsset {
  schemaVersion: 1;
  unitsPerEm: number;
  ascent: number;
  descent: number;
  defaultAdvance: number;
  glyphs: HandwritingGlyph[];
}

export interface CompilerConfiguration {
  schemaVersion: 1;
  numericPrecision: number;
  supportedPaperSizes: Array<{
    name: 'A4' | 'A3';
    width: number;
    height: number;
  }>;
  layout: {
    lineHeightMm: number;
    paragraphSpacingMm: number;
    headingSpacingMm: number;
    wordSpacingMm: number;
  };
  optimizer: { operationBudget: number; joinToleranceMm: number };
  simulation: {
    drawSpeedMmPerSecond: number;
    travelSpeedMmPerSecond: number;
    penLiftSeconds: number;
    toolChangeSeconds: number;
    pageHandlingSeconds: number;
  };
  preview: { maxElements: number; maxPoints: number; maxBytes: number };
  /**
   * Text size from the DOCX (Word points → handwriting millimetres).
   * Absent in configuration v1: every glyph uses `density.glyphHeightMm`
   * and `layout.lineHeightMm` as before.
   */
  typography?: CompilerTypography;
}

/**
 * Piecewise-linear size scale anchored by the owner:
 * `minFontSizePt` = `minLineHeightMm` (half a line, one notebook cell) and
 * `referenceFontSizePt` = `referenceLineHeightMm` (one line, two cells);
 * above the reference the line height grows in proportion to the size.
 */
export interface CompilerTypography {
  referenceFontSizePt: number;
  referenceLineHeightMm: number;
  referenceGlyphEmMm: number;
  minFontSizePt: number;
  minLineHeightMm: number;
  maxFontSizePt: number;
  defaultFontSizePt: number;
}

export interface LayoutGlyph {
  id: string;
  character: string;
  xMm: number;
  baselineYMm: number;
  heightMm: number;
  category: ContentCategory;
  toolId: string;
  dependencyKey: string;
  sourceReference: string;
  /** Cursive layout only: the variant the layout positioned by its anchors. */
  variantId?: string;
  /** Cursive layout only: joined to the previous glyph of the word. */
  joinPrevious?: boolean;
}

/** A picture placed on the page: its pen lines in sheet mm. */
export interface LayoutPicture {
  id: string;
  lines: Point[][];
  category: ContentCategory;
  toolId: string;
  dependencyKey: string;
  sourceReference: string;
}

export interface LayoutPage {
  pageNumber: number;
  sizeMm: PageSizeMm;
  printableBounds: { minX: number; minY: number; maxX: number; maxY: number };
  glyphs: LayoutGlyph[];
  /** Absent on layouts without pictures. */
  pictures?: LayoutPicture[];
}

export interface PageLayout {
  schemaVersion: 1;
  pages: LayoutPage[];
  warnings: CompilationWarning[];
}

export interface Point {
  xMm: number;
  yMm: number;
}

export interface Polyline {
  sourceId: string;
  sourceReference: string;
  category: ContentCategory;
  pageNumber: number;
  dependencyKey: string;
  toolId: string;
  points: Point[];
  reversible: boolean;
  closed: boolean;
}

export interface StrokeGroup {
  pageNumber: number;
  dependencyKey: string;
  toolId: string;
  strokes: Polyline[];
}

export type ToolpathCommand =
  | { kind: 'PAGE_BOUNDARY'; pageNumber: number }
  | { kind: 'PAUSE_FOR_TOOL_CHANGE'; toolId: string }
  | { kind: 'MOVE_RAPID'; point: Point; pageNumber: number; toolId: string }
  | { kind: 'PEN_DOWN'; pageNumber: number; toolId: string }
  | {
      kind: 'MOVE_DRAW';
      point: Point;
      pageNumber: number;
      toolId: string;
      sourceId: string;
    }
  | { kind: 'PEN_UP'; pageNumber: number; toolId: string };

export interface CompilationStatistics {
  strokeCount: number;
  pointCount: number;
  drawDistanceMm: number;
  idleDistanceBeforeMm: number;
  idleDistanceAfterMm: number;
  idleReductionMm: number;
  idleReductionPercent: number;
  penDownCount: number;
  penUpCount: number;
  toolChangeCount: number;
  pageCount: number;
  optimizationOperations: number;
}

export interface CompilationEstimate {
  estimatedSeconds: number;
  confidence: 'UNCONFIRMED_SIMULATION';
  assumptions: string[];
}

export interface ArtifactDescriptor {
  kind:
    | 'NORMALIZED_DOCUMENT'
    | 'PAGE_LAYOUT'
    | 'VECTOR_LAYER'
    | 'TOOLPATH'
    | 'SVG_PREVIEW'
    | 'MANIFEST';
  pageNumber: number | null;
  toolId: string | null;
  storageKey: string;
  sha256: string;
  sizeBytes: number;
  mediaType: string;
  schemaVersion: 1;
}
