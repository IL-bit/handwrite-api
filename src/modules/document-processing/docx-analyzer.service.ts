import { Injectable } from '@nestjs/common';
import { XMLParser } from 'fast-xml-parser';
import { ContentCategory } from '../../generated/prisma/enums.js';
import type { ValidatedDocx } from './docx-validator.service.js';

interface PaperSize {
  section: number;
  name: 'A3' | 'A4' | 'UNSUPPORTED';
  orientation: 'PORTRAIT' | 'LANDSCAPE';
  widthMm: number;
  heightMm: number;
  marginsMm: {
    top: number;
    right: number;
    bottom: number;
    left: number;
  } | null;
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

function twipsToMm(value: unknown): number {
  const twips = Number(value);
  return Number.isFinite(twips) ? Math.round((twips / 56.6929) * 10) / 10 : 0;
}

function classifyPaper(widthMm: number, heightMm: number): PaperSize['name'] {
  const short = Math.min(widthMm, heightMm);
  const long = Math.max(widthMm, heightMm);
  if (Math.abs(short - 210) <= 3 && Math.abs(long - 297) <= 3) return 'A4';
  if (Math.abs(short - 297) <= 3 && Math.abs(long - 420) <= 3) return 'A3';
  return 'UNSUPPORTED';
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
    if (documentXml === undefined)
      throw new Error('DOCX_REQUIRED_PART_MISSING');
    const document = this.parser.parse(documentXml.toString('utf8')) as unknown;
    const paperSizes: PaperSize[] = [];
    visit(document, 'w:sectPr', (sectionValue) => {
      const section = asRecord(sectionValue);
      const pageSize = asRecord(section?.['w:pgSz']);
      if (pageSize === null) return;
      const widthMm = twipsToMm(pageSize['w:w']);
      const heightMm = twipsToMm(pageSize['w:h']);
      const margin = asRecord(section?.['w:pgMar']);
      paperSizes.push({
        section: paperSizes.length + 1,
        name: classifyPaper(widthMm, heightMm),
        orientation:
          pageSize['w:orient'] === 'landscape' || widthMm > heightMm
            ? 'LANDSCAPE'
            : 'PORTRAIT',
        widthMm,
        heightMm,
        marginsMm:
          margin === null
            ? null
            : {
                top: twipsToMm(margin['w:top']),
                right: twipsToMm(margin['w:right']),
                bottom: twipsToMm(margin['w:bottom']),
                left: twipsToMm(margin['w:left']),
              },
      });
    });
    if (paperSizes.length === 0) {
      paperSizes.push({
        section: 1,
        name: 'UNSUPPORTED',
        orientation: 'PORTRAIT',
        widthMm: 0,
        heightMm: 0,
        marginsMm: null,
      });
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

    const warnings = new Set<string>();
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
}
