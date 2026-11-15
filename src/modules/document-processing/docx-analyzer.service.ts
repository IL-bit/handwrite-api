import { Injectable } from '@nestjs/common';
import { XMLParser } from 'fast-xml-parser';
import { ContentCategory } from '../../generated/prisma/enums.js';
import {
  InvalidDocxError,
  type ValidatedDocx,
} from './docx-validator.service.js';
import {
  DEFAULT_MARGIN_MM,
  PAPER_SIZE_DEFAULTED,
  PAPER_SIZE_NORMALIZED,
  defaultPaperSize,
  resolvePaperSize,
  scaleMargins,
  twipsToMm,
} from './paper-size.js';

export interface PaperSize {
  section: number;
  name: 'A3' | 'A4' | 'UNSUPPORTED';
  orientation: 'PORTRAIT' | 'LANDSCAPE';
  /** Size the document is laid out on (the A4 target when normalized). */
  widthMm: number;
  heightMm: number;
  marginsMm: {
    top: number;
    right: number;
    bottom: number;
    left: number;
  } | null;
  /** Size declared in the DOCX when it differs from `widthMm × heightMm`. */
  sourceWidthMm?: number;
  sourceHeightMm?: number;
  normalized?: boolean;
  /** The section had no `w:pgSz`; Word's default page is assumed. */
  defaulted?: boolean;
}

export interface StructuralAnalysis {
  paperSizes: PaperSize[];
  contentSummary: Record<string, number | boolean | ContentCategory[]>;
  warnings: string[];
}

type XmlValue = Record<string, unknown> | unknown[] | string | number | boolean;

function visit(
  value: unknown,
  key: string,
  callback: (value: unknown) => void,
): void {
  if (Array.isArray(value)) {
    for (const item of value) visit(item, key, callback);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  for (const [childKey, child] of Object.entries(value)) {
    if (childKey === key) {
      if (Array.isArray(child)) child.forEach(callback);
      else callback(child);
    }
    visit(child as XmlValue, key, callback);
  }
}

function count(value: unknown, key: string): number {
  let result = 0;
  visit(value, key, () => (result += 1));
  return result;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function roundMm(value: number): number {
  return Math.round(value * 10) / 10;
}

function roundMargins(margins: PaperSize['marginsMm']): PaperSize['marginsMm'] {
  return margins === null
    ? null
    : {
        top: roundMm(margins.top),
        right: roundMm(margins.right),
        bottom: roundMm(margins.bottom),
        left: roundMm(margins.left),
      };
}

@Injectable()
export class DocxAnalyzerService {
  private readonly parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    allowBooleanAttributes: false,
    processEntities: false,
  });

  analyze(docx: ValidatedDocx): StructuralAnalysis {
    const documentXml = docx.parts.get('word/document.xml');
    if (documentXml === undefined) {
      throw new InvalidDocxError('DOCX_REQUIRED_PART_MISSING');
    }
    let document: unknown;
    try {
      document = this.parser.parse(documentXml.toString('utf8')) as unknown;
    } catch {
      throw new InvalidDocxError('DOCX_XML_INVALID');
    }
    const paperSizes: PaperSize[] = [];
    const sectionWarnings = new Set<string>();
    visit(document, 'w:sectPr', (sectionValue) => {
      paperSizes.push(
        this.sectionPaper(sectionValue, paperSizes.length + 1, sectionWarnings),
      );
    });
    if (paperSizes.length === 0) {
      // A body without any w:sectPr: Word lays it out on its default page.
      paperSizes.push(this.sectionPaper(null, 1, sectionWarnings));
    }

    let pageBreaks = 0;
    visit(document, 'w:br', (br) => {
      const value = asRecord(br);
      if (value?.['w:type'] === 'page') pageBreaks += 1;
    });
    let headings = 0;
    visit(document, 'w:pStyle', (style) => {
      const value = asRecord(style)?.['w:val'];
      if (typeof value === 'string' && /^(heading|title)/iu.test(value))
        headings += 1;
    });

    const bold = count(document, 'w:b') > 0;
    const italic = count(document, 'w:i') > 0;
    const underline = count(document, 'w:u') > 0;
    const textColors = count(document, 'w:color');
    const contentCategories: ContentCategory[] = [ContentCategory.MAIN_TEXT];
    if (headings > 0) contentCategories.push(ContentCategory.HEADINGS);
    if (bold || italic || underline || textColors > 0) {
      contentCategories.push(ContentCategory.EMPHASIS);
    }

    const warnings = new Set<string>(sectionWarnings);
    if (paperSizes.some((paper) => paper.name === 'UNSUPPORTED')) {
      warnings.add('UNSUPPORTED_PAPER_SIZE');
    }
    for (const [element, warning] of [
      ['w:altChunk', 'ALT_CHUNK_PRESENT'],
      ['w:object', 'EMBEDDED_OBJECT_PRESENT'],
      ['w:txbxContent', 'TEXT_BOX_PRESENT'],
      ['w:ins', 'TRACKED_CHANGES_PRESENT'],
      ['w:del', 'TRACKED_CHANGES_PRESENT'],
    ] as const) {
      if (count(document, element) > 0) warnings.add(warning);
    }

    return {
      paperSizes,
      contentSummary: {
        contentCategories,
        sections: paperSizes.length,
        paragraphs: count(document, 'w:p'),
        tables: count(document, 'w:tbl'),
        embeddedImages: count(document, 'a:blip'),
        explicitPageBreaks: pageBreaks,
        headings,
        bold,
        italic,
        underline,
        textColors,
      },
      warnings: [...warnings],
    };
  }

  /** Paper of one section, normalized by the shared paper size policy. */
  private sectionPaper(
    sectionValue: unknown,
    section: number,
    warnings: Set<string>,
  ): PaperSize {
    const record = asRecord(sectionValue);
    const pageSize = asRecord(record?.['w:pgSz']);
    const margin = asRecord(record?.['w:pgMar']);
    const landscapeFlag = pageSize?.['w:orient'] === 'landscape';
    let widthMm: number | null;
    let heightMm: number | null;
    let defaulted = false;
    if (
      pageSize === null ||
      (pageSize['w:w'] === undefined && pageSize['w:h'] === undefined)
    ) {
      const fallback = defaultPaperSize(landscapeFlag);
      widthMm = fallback.width;
      heightMm = fallback.height;
      defaulted = true;
      warnings.add(PAPER_SIZE_DEFAULTED);
    } else {
      widthMm = twipsToMm(pageSize['w:w']);
      heightMm = twipsToMm(pageSize['w:h']);
    }
    const source = { width: widthMm ?? 0, height: heightMm ?? 0 };
    const resolution = resolvePaperSize(source.width, source.height);
    const marginsMm =
      margin === null
        ? null
        : {
            top: twipsToMm(margin['w:top']) ?? DEFAULT_MARGIN_MM,
            right: twipsToMm(margin['w:right']) ?? DEFAULT_MARGIN_MM,
            bottom: twipsToMm(margin['w:bottom']) ?? DEFAULT_MARGIN_MM,
            left: twipsToMm(margin['w:left']) ?? DEFAULT_MARGIN_MM,
          };
    if (resolution.kind === 'UNSUPPORTED') {
      return {
        section,
        name: 'UNSUPPORTED',
        orientation:
          landscapeFlag || source.width > source.height
            ? 'LANDSCAPE'
            : 'PORTRAIT',
        widthMm: roundMm(source.width),
        heightMm: roundMm(source.height),
        marginsMm: roundMargins(marginsMm),
      };
    }
    const size = resolution.size;
    const normalized = resolution.kind === 'NORMALIZED';
    if (normalized) warnings.add(PAPER_SIZE_NORMALIZED);
    return {
      section,
      name: resolution.name,
      orientation:
        landscapeFlag || size.width > size.height ? 'LANDSCAPE' : 'PORTRAIT',
      widthMm: roundMm(size.width),
      heightMm: roundMm(size.height),
      marginsMm: roundMargins(
        normalized && marginsMm !== null
          ? scaleMargins(marginsMm, source, size)
          : marginsMm,
      ),
      ...(normalized
        ? {
            normalized: true,
            sourceWidthMm: roundMm(source.width),
            sourceHeightMm: roundMm(source.height),
          }
        : {}),
      ...(defaulted ? { defaulted: true } : {}),
    };
  }
}
