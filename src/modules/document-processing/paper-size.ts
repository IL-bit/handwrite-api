/**
 * Paper size policy shared by the DOCX analyzer and the compiler, so a size
 * the analysis accepts is laid out the same way at compile time.
 */

export interface PaperDimensionsMm {
  width: number;
  height: number;
}

export type SupportedPaperName = 'A4' | 'A3';

/** Sizes the plotter prints natively. */
export const SUPPORTED_PAPER_SIZES: ReadonlyArray<{
  name: SupportedPaperName;
  shortMm: number;
  longMm: number;
}> = [
  { name: 'A4', shortMm: 210, longMm: 297 },
  { name: 'A3', shortMm: 297, longMm: 420 },
];

/** Accepted deviation from a supported size, per side. */
export const PAPER_SIZE_TOLERANCE_MM = 3;

/**
 * Pages between A6 and A3 that are not A4/A3 themselves (Letter, Legal, A5,
 * B5, Executive, custom sizes) are fitted into A4 with a warning.
 */
export const NORMALIZATION_TARGET: SupportedPaperName = 'A4';
export const MIN_NORMALIZABLE_MM = { shortMm: 105 - 3, longMm: 148 - 3 }; // A6
export const MAX_NORMALIZABLE_MM = { shortMm: 297 + 3, longMm: 420 + 3 }; // A3

/** Word's page size when a section has no `w:pgSz`. */
export const DEFAULT_PAPER_NAME: SupportedPaperName = 'A4';
/** Word's default margins (1 inch) when a section has no `w:pgMar`. */
export const DEFAULT_MARGIN_MM = 25.4;

/** Informational: does not block pricing, shown in the analysis summary. */
export const PAPER_SIZE_NORMALIZED = 'PAPER_SIZE_NORMALIZED';
export const PAPER_SIZE_DEFAULTED = 'PAPER_SIZE_DEFAULTED';

/** Analysis warnings that inform the client but never block the order. */
export const INFORMATIONAL_ANALYSIS_WARNINGS: ReadonlySet<string> = new Set([
  PAPER_SIZE_NORMALIZED,
  PAPER_SIZE_DEFAULTED,
]);

/** The warnings that require the client to fix the document. */
export function blockingAnalysisWarnings(warnings: unknown): string[] {
  return Array.isArray(warnings)
    ? warnings.filter(
        (warning): warning is string =>
          typeof warning === 'string' &&
          !INFORMATIONAL_ANALYSIS_WARNINGS.has(warning),
      )
    : [];
}

export type PaperResolution =
  | {
      kind: 'SUPPORTED';
      name: SupportedPaperName;
      size: PaperDimensionsMm;
    }
  | {
      kind: 'NORMALIZED';
      name: SupportedPaperName;
      /** Target size, in the source orientation. */
      size: PaperDimensionsMm;
      source: PaperDimensionsMm;
    }
  | { kind: 'UNSUPPORTED'; source: PaperDimensionsMm };

function oriented(
  name: SupportedPaperName,
  landscape: boolean,
): PaperDimensionsMm {
  const paper = SUPPORTED_PAPER_SIZES.find(
    (candidate) => candidate.name === name,
  );
  if (paper === undefined) throw new Error(`Unknown paper ${name}`);
  return landscape
    ? { width: paper.longMm, height: paper.shortMm }
    : { width: paper.shortMm, height: paper.longMm };
}

/** The default page Word uses for a section without `w:pgSz`. */
export function defaultPaperSize(landscape = false): PaperDimensionsMm {
  return oriented(DEFAULT_PAPER_NAME, landscape);
}

/** Classifies a page size in millimetres. */
export function resolvePaperSize(
  widthMm: number,
  heightMm: number,
): PaperResolution {
  const source = { width: widthMm, height: heightMm };
  if (
    !Number.isFinite(widthMm) ||
    !Number.isFinite(heightMm) ||
    widthMm <= 0 ||
    heightMm <= 0
  ) {
    return { kind: 'UNSUPPORTED', source };
  }
  const short = Math.min(widthMm, heightMm);
  const long = Math.max(widthMm, heightMm);
  const landscape = widthMm > heightMm;
  for (const paper of SUPPORTED_PAPER_SIZES) {
    if (
      Math.abs(short - paper.shortMm) <= PAPER_SIZE_TOLERANCE_MM &&
      Math.abs(long - paper.longMm) <= PAPER_SIZE_TOLERANCE_MM
    ) {
      return {
        kind: 'SUPPORTED',
        name: paper.name,
        size: oriented(paper.name, landscape),
      };
    }
  }
  if (
    short >= MIN_NORMALIZABLE_MM.shortMm &&
    long >= MIN_NORMALIZABLE_MM.longMm &&
    short <= MAX_NORMALIZABLE_MM.shortMm &&
    long <= MAX_NORMALIZABLE_MM.longMm
  ) {
    return {
      kind: 'NORMALIZED',
      name: NORMALIZATION_TARGET,
      size: oriented(NORMALIZATION_TARGET, landscape),
      source,
    };
  }
  return { kind: 'UNSUPPORTED', source };
}

/** Twips (1/1440 inch) to millimetres; `null` for missing or broken values. */
export function twipsToMm(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const twips = Number(value);
  if (!Number.isFinite(twips) || twips < 0) return null;
  return twips / 56.6929133858;
}

/** Formats a size for client messages, e.g. `216×279 мм`. */
export function formatPaperSize(size: PaperDimensionsMm): string {
  const format = (value: number) =>
    Number.isFinite(value) && value > 0 ? String(Math.round(value)) : '?';
  return `${format(size.width)}×${format(size.height)} мм`;
}

export interface PaperMarginsMm {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** Fits margins into the target page by scaling each axis proportionally. */
export function scaleMargins(
  margins: PaperMarginsMm,
  source: PaperDimensionsMm,
  target: PaperDimensionsMm,
): PaperMarginsMm {
  const x = source.width > 0 ? target.width / source.width : 1;
  const y = source.height > 0 ? target.height / source.height : 1;
  return {
    top: margins.top * y,
    right: margins.right * x,
    bottom: margins.bottom * y,
    left: margins.left * x,
  };
}

/**
 * Formats of the order media. A4 sheets take the page size and margins from
 * the document; every A5 medium (A5 sheets, our notebook, the client's
 * notebook) is written into the same 135 × 190 mm area — the notebook's own
 * margins are already outside it, so Word's margins are ignored.
 */
export type MediaFormat = 'A4' | 'A5';

export interface MediaPageGeometry {
  widthMm: number;
  heightMm: number;
  /** Word's page margins are not applied; paragraph indents still are. */
  ignoreDocumentMargins: boolean;
  /** Notebook lines; absent → line height and letter size from Word. */
  grid?: {
    lineHeightMm: number;
    paragraphSpacingMm: number;
    xHeightMm: number;
    maxAscentMm: number;
  };
}

export const MEDIA_PAGE_GEOMETRY: Readonly<
  Record<MediaFormat, MediaPageGeometry | null>
> = {
  A4: null,
  // 5 mm cells: a line is two cells with no gap between lines, a paragraph
  // gap is one cell, a lowercase letter fills one cell, capitals ≤ 2 cells.
  A5: {
    widthMm: 135,
    heightMm: 190,
    ignoreDocumentMargins: true,
    grid: {
      lineHeightMm: 10,
      paragraphSpacingMm: 5,
      xHeightMm: 5,
      maxAscentMm: 10,
    },
  },
};

/** `format` from a media type's catalog metadata; anything else is A4. */
export function mediaFormatOf(metadata: unknown): MediaFormat {
  return typeof metadata === 'object' &&
    metadata !== null &&
    !Array.isArray(metadata) &&
    (metadata as { format?: unknown }).format === 'A5'
    ? 'A5'
    : 'A4';
}

export function pageGeometryForMedia(
  metadata: unknown,
): MediaPageGeometry | null {
  return MEDIA_PAGE_GEOMETRY[mediaFormatOf(metadata)];
}

/**
 * Volume of the order on its media: A5 media use the page count measured on
 * the 135 × 190 mm page. Analyses made before it was measured fall back to
 * the document's own page count.
 */
export function pageCountForMedia(
  analysis: { pageCount: number | null; a5PageCount?: number | null },
  mediaMetadata: unknown,
): number | null {
  if (analysis.pageCount === null) return null;
  return mediaFormatOf(mediaMetadata) === 'A5'
    ? (analysis.a5PageCount ?? analysis.pageCount)
    : analysis.pageCount;
}
