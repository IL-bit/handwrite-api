import { Injectable } from '@nestjs/common';
import { XMLParser } from 'fast-xml-parser';
import type { ValidatedDocx } from '../../document-processing/docx-validator.service.js';
import {
  DEFAULT_MARGIN_MM,
  defaultPaperSize,
  resolvePaperSize,
  scaleMargins,
} from '../../document-processing/paper-size.js';
import { CompilationError } from '../compilation-errors.js';
import type {
  CompilationWarning,
  ContentCategory,
  NormalizedBlock,
  NormalizedDocument,
  NormalizedTextRun,
  PageMarginsMm,
  PageSizeMm,
} from '../compilation.types.js';

type OrderedNode = Record<string, unknown>;

function record(value: unknown): OrderedNode | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as OrderedNode)
    : null;
}

function children(node: OrderedNode, name: string): OrderedNode[] {
  const value = node[name];
  return Array.isArray(value)
    ? value.map(record).filter((item): item is OrderedNode => item !== null)
    : [];
}

function attributes(node: OrderedNode): OrderedNode {
  return record(node[':@']) ?? {};
}

function firstChild(nodes: OrderedNode[], name: string): OrderedNode | null {
  for (const node of nodes) {
    if (name in node) return node;
  }
  return null;
}

function textOf(nodes: OrderedNode[]): string {
  return nodes
    .map((node) => node['#text'])
    .filter((value): value is string | number =>
      ['string', 'number'].includes(typeof value),
    )
    .join('');
}

function findAll(
  value: unknown,
  name: string,
  result: OrderedNode[] = [],
): OrderedNode[] {
  if (Array.isArray(value)) {
    for (const child of value) findAll(child, name, result);
    return result;
  }
  const node = record(value);
  if (node === null) return result;
  if (name in node) result.push(node);
  for (const child of Object.values(node)) findAll(child, name, result);
  return result;
}

function twipsToMm(value: unknown): number {
  const twips = Number(value);
  if (!Number.isFinite(twips) || twips < 0) {
    throw new CompilationError('INVALID_DOCX_MEASUREMENT');
  }
  return twips / 56.6929133858;
}

function normalizedText(value: string, sourceReference: string): string {
  const normalized = value
    .normalize('NFC')
    .replaceAll('\u00a0', ' ')
    .replaceAll('\u00ad', '');
  if (
    [...normalized].some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return (
        (code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127
      );
    })
  ) {
    throw new CompilationError(
      'UNSUPPORTED_CONTROL_CHARACTER',
      sourceReference,
    );
  }
  return normalized;
}

function hasProperty(nodes: OrderedNode[], name: string): boolean {
  return firstChild(nodes, name) !== null;
}

function propertyValue(nodes: OrderedNode[], name: string): unknown {
  const property = firstChild(nodes, name);
  return property === null ? undefined : attributes(property)[`w:val`];
}

function categoryFor(
  heading: boolean,
  bold: boolean,
  italic: boolean,
  underline: boolean,
  color: string | null,
): ContentCategory {
  if (heading) return 'HEADINGS';
  if (bold || italic || underline || (color !== null && color !== '000000')) {
    return 'EMPHASIS';
  }
  return 'MAIN_TEXT';
}

function parsePaper(section: OrderedNode | null): {
  size: PageSizeMm;
  margins: PageMarginsMm;
  orientation: 'PORTRAIT' | 'LANDSCAPE';
} {
  const sectionChildren =
    section === null
      ? []
      : Object.values(section).flatMap((value) =>
          Array.isArray(value)
            ? value
                .map(record)
                .filter((item): item is OrderedNode => item !== null)
            : [],
        );
  const pageSize = firstChild(sectionChildren, 'w:pgSz');
  const pageMargins = firstChild(sectionChildren, 'w:pgMar');
  const sizeAttributes = pageSize === null ? {} : attributes(pageSize);
  const landscapeFlag = sizeAttributes['w:orient'] === 'landscape';
  // Same paper policy as the analysis: no w:pgSz → Word's default page;
  // Letter and other sizes between A6 and A3 are fitted into A4.
  const declared =
    sizeAttributes['w:w'] === undefined && sizeAttributes['w:h'] === undefined
      ? defaultPaperSize(landscapeFlag)
      : {
          width: twipsToMm(sizeAttributes['w:w']),
          height: twipsToMm(sizeAttributes['w:h']),
        };
  const resolution = resolvePaperSize(declared.width, declared.height);
  const { width, height } =
    resolution.kind === 'NORMALIZED' ? resolution.size : declared;
  const marginAttributes =
    pageMargins === null ? null : attributes(pageMargins);
  const declaredMargins =
    marginAttributes === null
      ? {
          top: DEFAULT_MARGIN_MM,
          right: DEFAULT_MARGIN_MM,
          bottom: DEFAULT_MARGIN_MM,
          left: DEFAULT_MARGIN_MM,
        }
      : {
          top: twipsToMm(marginAttributes['w:top']),
          right: twipsToMm(marginAttributes['w:right']),
          bottom: twipsToMm(marginAttributes['w:bottom']),
          left: twipsToMm(marginAttributes['w:left']),
        };
  const margins =
    resolution.kind === 'NORMALIZED' && marginAttributes !== null
      ? scaleMargins(declaredMargins, declared, resolution.size)
      : declaredMargins;
  if (
    width <= 0 ||
    height <= 0 ||
    margins.left + margins.right >= width ||
    margins.top + margins.bottom >= height
  ) {
    throw new CompilationError('INVALID_PAGE_GEOMETRY');
  }
  return {
    size: { width, height },
    margins,
    orientation: landscapeFlag || width > height ? 'LANDSCAPE' : 'PORTRAIT',
  };
}

@Injectable()
export class DocumentNormalizer {
  private readonly parser = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: '',
    processEntities: false,
    trimValues: false,
  });

  normalize(docx: ValidatedDocx, sourceSha256: string): NormalizedDocument {
    const xml = docx.parts.get('word/document.xml');
    if (xml === undefined)
      throw new CompilationError('DOCX_REQUIRED_PART_MISSING');
    const parsed = this.parser.parse(xml.toString('utf8')) as unknown;
    for (const [element, code] of [
      ['w:tbl', 'UNSUPPORTED_TABLE'],
      ['w:drawing', 'UNSUPPORTED_IMAGE'],
      ['w:pict', 'UNSUPPORTED_IMAGE'],
      ['w:object', 'UNSUPPORTED_EMBEDDED_OBJECT'],
      ['w:altChunk', 'UNSUPPORTED_ALT_CHUNK'],
      ['w:txbxContent', 'UNSUPPORTED_TEXT_BOX'],
      ['w:ins', 'UNSUPPORTED_TRACKED_CHANGES'],
      ['w:del', 'UNSUPPORTED_TRACKED_CHANGES'],
      ['w:moveFrom', 'UNSUPPORTED_TRACKED_CHANGES'],
      ['w:moveTo', 'UNSUPPORTED_TRACKED_CHANGES'],
      ['w:fldSimple', 'UNSUPPORTED_FIELD'],
      ['w:instrText', 'UNSUPPORTED_FIELD'],
      ['w:sdt', 'UNSUPPORTED_CONTENT_CONTROL'],
      ['m:oMath', 'UNSUPPORTED_EQUATION'],
      ['m:oMathPara', 'UNSUPPORTED_EQUATION'],
    ] as const) {
      if (findAll(parsed, element).length > 0) throw new CompilationError(code);
    }

    const bodies = findAll(parsed, 'w:body');
    if (bodies.length !== 1)
      throw new CompilationError('INVALID_DOCUMENT_BODY');
    const body = bodies[0];
    if (body === undefined) throw new CompilationError('INVALID_DOCUMENT_BODY');
    const bodyChildren = Object.values(body).flatMap((value) =>
      Array.isArray(value)
        ? value.map(record).filter((item): item is OrderedNode => item !== null)
        : [],
    );
    const sectionProperties = findAll(body, 'w:sectPr');
    if (sectionProperties.length !== 1) {
      throw new CompilationError('UNSUPPORTED_MULTIPLE_SECTIONS');
    }
    const paper = parsePaper(sectionProperties.at(-1) ?? null);
    const blocks: NormalizedBlock[] = [];
    const warnings: CompilationWarning[] = [];
    let paragraphNumber = 0;

    for (const child of bodyChildren) {
      if ('w:p' in child) {
        paragraphNumber += 1;
        this.appendParagraph(child, paragraphNumber, blocks, warnings);
      } else if (
        !('w:sectPr' in child) &&
        !(
          typeof child['#text'] === 'string' &&
          child['#text'].trim().length === 0
        )
      ) {
        throw new CompilationError('UNSUPPORTED_BLOCK_ELEMENT');
      }
    }

    return {
      schemaVersion: 1,
      sourceSha256,
      sections: [
        {
          paperSizeMm: paper.size,
          orientation: paper.orientation,
          marginsMm: paper.margins,
          blocks,
        },
      ],
      warnings,
    };
  }

  private appendParagraph(
    paragraph: OrderedNode,
    paragraphNumber: number,
    blocks: NormalizedBlock[],
    warnings: CompilationWarning[],
  ): void {
    const sourceReference = `paragraph:${paragraphNumber}`;
    const paragraphChildren = Object.values(paragraph).flatMap((value) =>
      Array.isArray(value)
        ? value.map(record).filter((item): item is OrderedNode => item !== null)
        : [],
    );
    const properties = firstChild(paragraphChildren, 'w:pPr');
    const propertyNodes =
      properties === null
        ? []
        : Object.values(properties).flatMap((value) =>
            Array.isArray(value)
              ? value
                  .map(record)
                  .filter((item): item is OrderedNode => item !== null)
              : [],
          );
    const styleValue = propertyValue(propertyNodes, 'w:pStyle');
    const style = typeof styleValue === 'string' ? styleValue : '';
    const heading = /^(heading|title)/iu.test(style);
    const alignmentValue = propertyValue(propertyNodes, 'w:jc');
    if (
      typeof alignmentValue === 'string' &&
      alignmentValue !== 'left' &&
      alignmentValue !== 'start'
    ) {
      throw new CompilationError(
        'UNSUPPORTED_PARAGRAPH_ALIGNMENT',
        sourceReference,
      );
    }
    const pageBreakBefore = firstChild(propertyNodes, 'w:pageBreakBefore');
    const pageBreakValue =
      pageBreakBefore === null
        ? undefined
        : attributes(pageBreakBefore)['w:val'];
    if (
      pageBreakBefore !== null &&
      pageBreakValue !== '0' &&
      pageBreakValue !== 'false' &&
      blocks.length > 0
    ) {
      blocks.push({ kind: 'explicitPageBreak', sourceReference });
    }
    const runNodes = findAll(paragraph, 'w:r');
    let currentRuns: NormalizedTextRun[] = [];
    let runNumber = 0;
    const flush = () => {
      blocks.push({
        kind: heading ? 'heading' : 'paragraph',
        runs: currentRuns,
        sourceReference,
      });
      currentRuns = [];
    };

    for (const run of runNodes) {
      runNumber += 1;
      const runReference = `${sourceReference}:run:${runNumber}`;
      const runChildren = Object.values(run).flatMap((value) =>
        Array.isArray(value)
          ? value
              .map(record)
              .filter((item): item is OrderedNode => item !== null)
          : [],
      );
      const runProperties = firstChild(runChildren, 'w:rPr');
      const runPropertyNodes =
        runProperties === null
          ? []
          : Object.values(runProperties).flatMap((value) =>
              Array.isArray(value)
                ? value
                    .map(record)
                    .filter((item): item is OrderedNode => item !== null)
                : [],
            );
      const bold = hasProperty(runPropertyNodes, 'w:b');
      const italic = hasProperty(runPropertyNodes, 'w:i');
      const underline = hasProperty(runPropertyNodes, 'w:u');
      const colorValue = propertyValue(runPropertyNodes, 'w:color');
      const color =
        typeof colorValue === 'string' ? colorValue.toUpperCase() : null;
      if (bold || italic || underline || color !== null) {
        warnings.push({
          code: 'FORMATTING_MAPPED_TO_CATEGORY_ONLY',
          severity: 'WARNING',
          sourceReference: runReference,
        });
      }
      let text = '';
      for (const child of runChildren) {
        if ('w:t' in child) text += textOf(children(child, 'w:t'));
        if ('w:tab' in child) text += '    ';
        if ('w:cr' in child) text += '\n';
        if ('w:br' in child) {
          const type = attributes(child)['w:type'];
          if (type === 'page') {
            if (text.length > 0) {
              currentRuns.push({
                text: normalizedText(text, runReference),
                category: categoryFor(heading, bold, italic, underline, color),
                bold,
                italic,
                underline,
                color,
                sourceReference: runReference,
              });
              text = '';
            }
            flush();
            blocks.push({
              kind: 'explicitPageBreak',
              sourceReference: runReference,
            });
          } else {
            text += '\n';
          }
        }
      }
      if (text.length > 0) {
        currentRuns.push({
          text: normalizedText(text, runReference),
          category: categoryFor(heading, bold, italic, underline, color),
          bold,
          italic,
          underline,
          color,
          sourceReference: runReference,
        });
      }
    }
    if (currentRuns.length > 0 || runNodes.length === 0) flush();
  }
}
