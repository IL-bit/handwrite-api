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
  createdAt: string;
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
}

export type NormalizedBlock =
  | {
      kind: 'paragraph' | 'heading';
      runs: NormalizedTextRun[];
      sourceReference: string;
    }
  | {
      kind: 'explicitPageBreak';
      sourceReference: string;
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
}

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
}

export interface LayoutPage {
  pageNumber: number;
  sizeMm: PageSizeMm;
  printableBounds: { minX: number; minY: number; maxX: number; maxY: number };
  glyphs: LayoutGlyph[];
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
