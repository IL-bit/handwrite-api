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

/**
 * How a slip of the pen is put right: a line through it, a scribble over
 * the whole word, a blot of tight loops, or (a letter left out and written
 * in above) a caret under the letter.
 */
export type SlipKind = 'line' | 'scribble' | 'blot' | 'insert';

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
  /** A slip of the pen: written, then crossed out (how: see `SlipKind`). */
  struck?: SlipKind;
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

/**
 * Word paragraph spacing as declared, in Word units: the layout turns it
 * into handwriting sizes (a Word line of the font → a handwriting line).
 */
export interface ParagraphSpacing {
  /** Space before / after, mm in Word. */
  beforeMm: number;
  afterMm: number;
  /** `w:beforeLines` / `w:afterLines`: in lines, wins over the mm value. */
  beforeLines?: number;
  afterLines?: number;
  /** Line spacing: a multiple of a single line, or a Word height in mm. */
  line?:
    | { rule: 'auto'; multiple: number }
    | { rule: 'exact' | 'atLeast'; mm: number };
  /** `w:contextualSpacing`: no space between paragraphs of one style. */
  contextual?: boolean;
  /** Paragraph style, for `contextual`. */
  styleId: string;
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
      /**
       * Word spacing (`w:spacing`, docDefaults → styles → direct). Absent
       * when the document declares none: the configured spacing is used.
       */
      spacing?: ParagraphSpacing;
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
    }
  | NormalizedTable;

/** A paragraph block — what a table cell holds. */
export type NormalizedParagraph = Extract<
  NormalizedBlock,
  { kind: 'paragraph' | 'heading' }
>;

/**
 * A Word table as Word draws it: fixed column widths (`w:tblGrid`), every
 * border drawn, text wrapped inside each cell in the handwriting.
 */
export interface NormalizedTable {
  kind: 'table';
  sourceReference: string;
  /** Widths of the grid columns in Word, mm. */
  columnsMm: number[];
  /** Left offset from the text column (`w:tblInd`), mm. */
  indentMm: number;
  alignment: 'left' | 'center' | 'right';
  rows: NormalizedTableRow[];
}

export interface NormalizedTableRow {
  /** Word row height (`w:trHeight`); the row grows if the text needs more. */
  minHeightMm: number;
  cells: NormalizedTableCell[];
}

export interface NormalizedTableCell {
  /** Grid columns the cell spans (`w:gridSpan`). */
  span: number;
  /** Continues the cell above (`w:vMerge`): no border between them, no text. */
  mergedWithAbove: boolean;
  verticalAlign: 'top' | 'center' | 'bottom';
  paragraphs: NormalizedParagraph[];
}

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

/**
 * Where the strokes of a personal hand come from. `pen`: the client filled
 * the blank on a tablet or phone and every stroke is the path of the pen,
 * in the order and direction it was written; `scan`: traced from a picture.
 */
export type HandSource = 'pen' | 'scan';

/**
 * A word the client wrote by hand (the control sentences, the word page),
 * measured in the font's em: its ink width and the space after it.
 */
export interface HandWordSample {
  text: string;
  widthEm: number;
  /** Absent on the last word of a written line. */
  gapAfterEm?: number;
}

export interface HandProfile {
  source: HandSource;
  /** Words of the client's own writing the spacing is fitted to. */
  words?: HandWordSample[];
}

export interface HandwritingAsset {
  schemaVersion: 1;
  unitsPerEm: number;
  ascent: number;
  descent: number;
  defaultAdvance: number;
  glyphs: HandwritingGlyph[];
  /** Personal hands made since pen strokes are read (absent before). */
  hand?: HandProfile;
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
  /** Place of the glyph in its word (0-based) and the word's length. */
  word?: { index: number; length: number };
  /** A slip of the pen: written, then crossed out with the letters next to it. */
  struck?: SlipKind;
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
  /**
   * Handwriting: the strokes are written in the order a hand writes them
   * (letter by letter, word by word) and the path optimizer keeps it.
   * Absent on pictures, which are drawn in the shortest order.
   */
  written?: true;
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
