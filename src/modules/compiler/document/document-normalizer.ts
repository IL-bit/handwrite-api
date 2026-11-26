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
import { vectorizePicture } from './image-vectorizer.js';
import type {
  ParagraphAlignment,
  CompilationWarning,
  ContentCategory,
  NormalizedBlock,
  NormalizedDocument,
  NormalizedParagraph,
  NormalizedTable,
  NormalizedTableCell,
  NormalizedTableRow,
  NormalizedTextRun,
  PageMarginsMm,
  ParagraphIndentMm,
  ParagraphSpacing,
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

const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/**
 * The parser keeps entities as written (no DTD expansion), so «<» in Word
 * arrives as «&lt;»: the five XML entities and character references are
 * decoded here, anything else is left as it is.
 */
function decodeXmlText(value: string): string {
  return value.replace(
    /&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/giu,
    (whole, name: string) => {
      if (name.startsWith('#')) {
        const code =
          name[1] === 'x' || name[1] === 'X'
            ? Number.parseInt(name.slice(2), 16)
            : Number.parseInt(name.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : whole;
      }
      return XML_ENTITIES[name] ?? whole;
    },
  );
}

/**
 * Unicode superscript and subscript characters (x², a₁) → the plain
 * character in a superscript/subscript run: a handwriting writes them with
 * its own glyphs, smaller, above or below the line.
 */
type ScriptAlign = 'superscript' | 'subscript';

function scriptPairs(
  characters: string,
  plain: string,
  verticalAlign: ScriptAlign,
): [string, { character: string; verticalAlign: ScriptAlign }][] {
  const plainCharacters = [...plain];
  return [...characters].map((character, index) => [
    character,
    { character: plainCharacters[index]!, verticalAlign },
  ]);
}

const SCRIPT_CHARACTERS = new Map([
  ...scriptPairs('⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ', '0123456789+−=()ni', 'superscript'),
  ...scriptPairs('₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎', '0123456789+−=()', 'subscript'),
]);

/** Splits a run where Unicode superscript/subscript characters start or end. */
function withScripts(run: NormalizedTextRun): NormalizedTextRun[] {
  if (![...run.text].some((character) => SCRIPT_CHARACTERS.has(character)))
    return [run];
  const parts: NormalizedTextRun[] = [];
  for (const character of run.text) {
    const script = SCRIPT_CHARACTERS.get(character);
    const verticalAlign = script?.verticalAlign ?? run.verticalAlign;
    const text = script?.character ?? character;
    const last = parts.at(-1);
    if (last !== undefined && last.verticalAlign === verticalAlign) {
      last.text += text;
      continue;
    }
    const part: NormalizedTextRun = { ...run, text };
    if (verticalAlign === undefined) delete part.verticalAlign;
    else part.verticalAlign = verticalAlign;
    parts.push(part);
  }
  return parts;
}

function textOf(nodes: OrderedNode[]): string {
  return decodeXmlText(
    nodes
      .map((node) => node['#text'])
      .filter((value): value is string | number =>
        ['string', 'number'].includes(typeof value),
      )
      .join(''),
  );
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

/** A `w:drawing` the pen can draw: exactly one embedded bitmap with a size. */
function isDrawablePicture(drawing: unknown): boolean {
  return (
    findAll(drawing, 'a:blip').length === 1 &&
    findAll(drawing, 'wp:extent').length === 1
  );
}

/**
 * Drops what the pen cannot draw before anything else looks at the tree:
 * - `mc:Fallback`: Word's legacy (VML `w:pict`) copy of the same object as
 *   its `mc:Choice` — only the modern copy is kept;
 * - Word shapes, charts, SmartArt and legacy VML (`w:pict`): lines, frames
 *   and arrows have no picture to vectorize. They used to fail the whole
 *   document (UNSUPPORTED_IMAGE) — now they are left out with a warning;
 * - `mc:AlternateContent` whose modern copy is a real picture is unwrapped
 *   so the picture is drawn like a plain `w:drawing`.
 * Mutates `value` (a freshly parsed tree).
 */
function stripUndrawableObjects(
  value: unknown,
  skipped: { count: number },
): void {
  if (Array.isArray(value)) {
    for (let index = value.length - 1; index >= 0; index -= 1) {
      const node = record(value[index]);
      if (node === null) continue;
      if ('mc:Fallback' in node) {
        value.splice(index, 1);
        continue;
      }
      if ('w:pict' in node) {
        skipped.count += 1;
        value.splice(index, 1);
        continue;
      }
      if ('w:drawing' in node && !isDrawablePicture(node)) {
        skipped.count += 1;
        value.splice(index, 1);
        continue;
      }
      if ('mc:AlternateContent' in node) {
        const drawings = findAll(node, 'w:drawing').filter(isDrawablePicture);
        if (drawings.length === 1) {
          value.splice(index, 1, drawings[0]);
        } else {
          skipped.count += 1;
          value.splice(index, 1);
        }
        continue;
      }
      stripUndrawableObjects(node, skipped);
    }
    return;
  }
  const node = record(value);
  if (node === null) return;
  for (const child of Object.values(node)) {
    stripUndrawableObjects(child, skipped);
  }
}

/** Tag of an ordered node (`preserveOrder` form): its one non-`:@` key. */
function tagOf(node: OrderedNode): string | null {
  for (const key of Object.keys(node)) if (key !== ':@') return key;
  return null;
}

function textRun(text: string): OrderedNode {
  return { 'w:r': [{ 'w:t': [{ '#text': text }] }] };
}

const TAB_RUN: OrderedNode = { 'w:r': [{ 'w:tab': [] }] };

const TO_SUPERSCRIPT = new Map(
  [...'0123456789+−-=()ni'].map((character, index) => [
    character,
    [...'⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻⁼⁽⁾ⁿⁱ'][index]!,
  ]),
);
const TO_SUBSCRIPT = new Map(
  [...'0123456789+−-=()'].map((character, index) => [
    character,
    [...'₀₁₂₃₄₅₆₇₈₉₊₋₋₌₍₎'][index]!,
  ]),
);

/** x² / a₁ when every character has a Unicode script form, else x^(…). */
function scripted(
  text: string,
  table: Map<string, string>,
  marker: string,
): string {
  const characters = [...text.trim()];
  if (characters.length === 0) return '';
  if (characters.every((character) => table.has(character))) {
    return characters.map((character) => table.get(character)!).join('');
  }
  return characters.length === 1
    ? `${marker}${characters[0]}`
    : `${marker}(${characters.join('')})`;
}

function mathValue(nodes: unknown, property: string): string | null {
  const found = findAll(nodes, property)[0];
  const value = found === undefined ? undefined : attributes(found)['m:val'];
  return typeof value === 'string' ? value : null;
}

/** Office Math as one line of text a pen can write: a/b, x², √(x), ∑… */
function linearMath(value: unknown): string {
  if (Array.isArray(value)) return value.map(linearMath).join('');
  const node = record(value);
  if (node === null) return '';
  const tag = tagOf(node);
  if (tag === null) return '';
  const inner = node[tag];
  const part = (name: string) =>
    linearMath(
      (Array.isArray(inner) ? inner : [])
        .map(record)
        .filter(
          (child): child is OrderedNode => child !== null && name in child,
        )
        .map((child) => child[name]),
    );
  const grouped = (text: string) =>
    [...text].length > 1 && /[+\-−*/=<>±·×÷ ]/u.test(text) ? `(${text})` : text;
  if (tag === '#text') return '';
  if (tag === 'm:t' || tag === 'w:t') return textOf(children(node, tag));
  if (tag.endsWith('Pr') || tag === 'w:rPr') return '';
  switch (tag) {
    case 'm:f':
      return `${grouped(part('m:num'))}/${grouped(part('m:den'))}`;
    case 'm:sSup':
      return `${part('m:e')}${scripted(part('m:sup'), TO_SUPERSCRIPT, '^')}`;
    case 'm:sSub':
      return `${part('m:e')}${scripted(part('m:sub'), TO_SUBSCRIPT, '_')}`;
    case 'm:sSubSup':
      return `${part('m:e')}${scripted(part('m:sub'), TO_SUBSCRIPT, '_')}${scripted(part('m:sup'), TO_SUPERSCRIPT, '^')}`;
    case 'm:rad': {
      const degree = part('m:deg').trim();
      return `${degree.length === 0 ? '' : scripted(degree, TO_SUPERSCRIPT, '^')}√(${part('m:e')})`;
    }
    case 'm:d': {
      const begin = mathValue(inner, 'm:begChr') ?? '(';
      const end = mathValue(inner, 'm:endChr') ?? ')';
      const separator = mathValue(inner, 'm:sepChr') ?? '|';
      const elements = (Array.isArray(inner) ? inner : [])
        .map(record)
        .filter(
          (child): child is OrderedNode => child !== null && 'm:e' in child,
        )
        .map((child) => linearMath(child['m:e']));
      return `${begin}${elements.join(separator)}${end}`;
    }
    case 'm:nary': {
      const operator = mathValue(inner, 'm:chr') ?? '∫';
      return `${operator}${scripted(part('m:sub'), TO_SUBSCRIPT, '_')}${scripted(part('m:sup'), TO_SUPERSCRIPT, '^')} ${part('m:e')}`;
    }
    case 'm:func':
      return `${part('m:fName')} ${part('m:e')}`;
    default:
      return linearMath(inner);
  }
}

/**
 * Turns what the layout does not model into plain paragraphs, instead of
 * refusing the whole document:
 * - a table nested in a table cell (a top-level table is drawn as a real
 *   table): one paragraph per row, cells separated by a tab;
 * - an equation (m:oMath / m:oMathPara): one line of text (a/b, x², √(x)).
 * Mutates `value` (a freshly parsed tree).
 */
function flattenTablesAndEquations(
  value: unknown,
  counts: { tables: number; equations: number },
  insideTable = false,
): void {
  if (Array.isArray(value)) {
    for (let index = value.length - 1; index >= 0; index -= 1) {
      const node = record(value[index]);
      if (node === null) continue;
      if ('m:oMathPara' in node || 'm:oMath' in node) {
        counts.equations += 1;
        const text = linearMath(node).replace(/\s+/gu, ' ').trim();
        value.splice(index, 1, ...(text.length === 0 ? [] : [textRun(text)]));
        continue;
      }
      // nested tables and equations inside the cells first
      flattenTablesAndEquations(node, counts, insideTable || 'w:tbl' in node);
      if ('w:tbl' in node && insideTable) {
        counts.tables += 1;
        const rows = children(node, 'w:tbl')
          .filter((child) => 'w:tr' in child)
          .map((row) => {
            const runs: OrderedNode[] = [];
            const cells = children(row, 'w:tr').filter(
              (child) => 'w:tc' in child,
            );
            cells.forEach((cell, cellIndex) => {
              if (cellIndex > 0) runs.push(TAB_RUN);
              const paragraphs = children(cell, 'w:tc').filter(
                (child) => 'w:p' in child,
              );
              paragraphs.forEach((paragraph, paragraphIndex) => {
                if (paragraphIndex > 0) runs.push(textRun(' '));
                runs.push(
                  ...children(paragraph, 'w:p').filter(
                    (child) => !('w:pPr' in child),
                  ),
                );
              });
            });
            return { 'w:p': runs };
          });
        value.splice(index, 1, ...rows);
      }
    }
    return;
  }
  const node = record(value);
  if (node === null) return;
  for (const child of Object.values(node)) {
    flattenTablesAndEquations(child, counts, insideTable);
  }
}

function twipsToMm(value: unknown): number {
  const twips = Number(value);
  if (!Number.isFinite(twips) || twips < 0) {
    throw new CompilationError('INVALID_DOCX_MEASUREMENT');
  }
  return twips / 56.6929133858;
}

/** Signed twips → mm (indentation may be negative); null when absent/invalid. */
function signedTwipsToMm(value: unknown): number | null {
  if (value === undefined) return null;
  const twips = Number(value);
  return Number.isFinite(twips) ? twips / 56.6929133858 : null;
}

function childNodes(node: OrderedNode | null): OrderedNode[] {
  return node === null
    ? []
    : Object.values(node).flatMap((value) =>
        Array.isArray(value)
          ? value
              .map(record)
              .filter((item): item is OrderedNode => item !== null)
          : [],
      );
}

/** Partial `w:ind`: only the sides the element actually declares. */
interface PartialIndent {
  left?: number;
  firstLine?: number;
}

function indentFrom(propertyNodes: OrderedNode[]): PartialIndent {
  const ind = firstChild(propertyNodes, 'w:ind');
  if (ind === null) return {};
  const values = attributes(ind);
  const result: PartialIndent = {};
  const left = signedTwipsToMm(values['w:left'] ?? values['w:start']);
  if (left !== null) result.left = left;
  const hanging = signedTwipsToMm(values['w:hanging']);
  const firstLine = signedTwipsToMm(values['w:firstLine']);
  // `hanging` wins over `firstLine` when both are present (ECMA-376 17.3.1.12).
  if (hanging !== null) result.firstLine = -hanging;
  else if (firstLine !== null) result.firstLine = firstLine;
  return result;
}

/** Word size in points from `w:sz` (half-points); null when absent/invalid. */
function fontSizeFrom(runPropertyNodes: OrderedNode[]): number | null {
  const value = propertyValue(runPropertyNodes, 'w:sz');
  if (value === undefined) return null;
  const halfPoints = Number(value);
  return Number.isFinite(halfPoints) && halfPoints > 0 ? halfPoints / 2 : null;
}

/** Partial `w:spacing` (+ `w:contextualSpacing`): only what is declared. */
interface PartialSpacing {
  beforeMm?: number;
  afterMm?: number;
  beforeLines?: number;
  afterLines?: number;
  line?: ParagraphSpacing['line'];
  contextual?: boolean;
}

/** Word's space of `w:beforeAutospacing` / `w:afterAutospacing` (14 pt). */
const AUTO_SPACING_MM = 14 * (25.4 / 72);

function isOn(value: unknown): boolean {
  return value !== '0' && value !== 'false' && value !== 'off';
}

function spacingFrom(propertyNodes: OrderedNode[]): PartialSpacing {
  const result: PartialSpacing = {};
  const contextual = firstChild(propertyNodes, 'w:contextualSpacing');
  if (contextual !== null) {
    result.contextual = isOn(attributes(contextual)['w:val']);
  }
  const spacing = firstChild(propertyNodes, 'w:spacing');
  if (spacing === null) return result;
  const values = attributes(spacing);
  const before = signedTwipsToMm(values['w:before']);
  if (before !== null) result.beforeMm = Math.max(0, before);
  const after = signedTwipsToMm(values['w:after']);
  if (after !== null) result.afterMm = Math.max(0, after);
  if (
    values['w:beforeAutospacing'] !== undefined &&
    isOn(values['w:beforeAutospacing'])
  ) {
    result.beforeMm = AUTO_SPACING_MM;
  }
  if (
    values['w:afterAutospacing'] !== undefined &&
    isOn(values['w:afterAutospacing'])
  ) {
    result.afterMm = AUTO_SPACING_MM;
  }
  const beforeLines = Number(values['w:beforeLines']);
  if (values['w:beforeLines'] !== undefined && Number.isFinite(beforeLines)) {
    result.beforeLines = Math.max(0, beforeLines / 100);
  }
  const afterLines = Number(values['w:afterLines']);
  if (values['w:afterLines'] !== undefined && Number.isFinite(afterLines)) {
    result.afterLines = Math.max(0, afterLines / 100);
  }
  const line = Number(values['w:line']);
  if (values['w:line'] !== undefined && Number.isFinite(line) && line > 0) {
    const rule = values['w:lineRule'];
    result.line =
      rule === 'exact' || rule === 'atLeast'
        ? { rule, mm: line / 56.6929133858 }
        : { rule: 'auto', multiple: line / 240 };
  }
  return result;
}

interface StyleRecord {
  basedOn: string | null;
  indent: PartialIndent;
  spacing: PartialSpacing;
  fontSizePt: number | null;
}

/**
 * Formatting inherited through `styles.xml` (as Word does):
 * docDefaults → style chain (`w:basedOn`) → direct properties.
 * Paragraph styles give indentation and text size; character styles
 * (`w:rStyle`) give text size.
 */
class DocumentStyleSheet {
  private readonly paragraphStyles = new Map<string, StyleRecord>();
  private readonly characterStyles = new Map<string, StyleRecord>();
  private defaultIndent: PartialIndent = {};
  private defaultSpacing: PartialSpacing = {};
  private defaultFontSizePt: number | null = null;
  private defaultParagraphStyleId: string | null = null;

  constructor(parsed: unknown) {
    if (parsed === null) return;
    const paragraphDefaults = findAll(parsed, 'w:pPrDefault')[0];
    if (paragraphDefaults !== undefined) {
      const pPr = firstChild(childNodes(paragraphDefaults), 'w:pPr');
      this.defaultIndent = indentFrom(childNodes(pPr));
      this.defaultSpacing = spacingFrom(childNodes(pPr));
    }
    const runDefaults = findAll(parsed, 'w:rPrDefault')[0];
    if (runDefaults !== undefined) {
      const rPr = firstChild(childNodes(runDefaults), 'w:rPr');
      this.defaultFontSizePt = fontSizeFrom(childNodes(rPr));
    }
    for (const style of findAll(parsed, 'w:style')) {
      const values = attributes(style);
      const type = values['w:type'];
      const id = values['w:styleId'];
      if (typeof id !== 'string') continue;
      const nodes = childNodes(style);
      const basedOn = propertyValue(nodes, 'w:basedOn');
      const record: StyleRecord = {
        basedOn: typeof basedOn === 'string' ? basedOn : null,
        indent: indentFrom(childNodes(firstChild(nodes, 'w:pPr'))),
        spacing: spacingFrom(childNodes(firstChild(nodes, 'w:pPr'))),
        fontSizePt: fontSizeFrom(childNodes(firstChild(nodes, 'w:rPr'))),
      };
      if (type === 'paragraph') {
        this.paragraphStyles.set(id, record);
        if (values['w:default'] === '1' || values['w:default'] === 'true') {
          this.defaultParagraphStyleId = id;
        }
      } else if (type === 'character') {
        this.characterStyles.set(id, record);
      }
    }
  }

  /** Style chain from the root ancestor down to `styleId`. */
  private chain(
    styles: Map<string, StyleRecord>,
    styleId: string | null,
  ): StyleRecord[] {
    const chain: StyleRecord[] = [];
    const seen = new Set<string>();
    let current = styleId;
    while (current !== null && !seen.has(current)) {
      seen.add(current);
      const style = styles.get(current);
      if (style === undefined) break;
      chain.push(style);
      current = style.basedOn;
    }
    return chain.reverse();
  }

  private paragraphChain(styleId: string | null): StyleRecord[] {
    return this.chain(
      this.paragraphStyles,
      styleId ?? this.defaultParagraphStyleId,
    );
  }

  resolveIndent(styleId: string | null, direct: PartialIndent): PartialIndent {
    return [
      this.defaultIndent,
      ...this.paragraphChain(styleId).map((style) => style.indent),
      direct,
    ].reduce<PartialIndent>((result, layer) => ({ ...result, ...layer }), {});
  }

  /**
   * Word spacing of a paragraph; null when neither docDefaults, the style
   * chain nor the paragraph declares any.
   */
  resolveSpacing(
    styleId: string | null,
    direct: PartialSpacing,
  ): ParagraphSpacing | null {
    const layers = [
      this.defaultSpacing,
      ...this.paragraphChain(styleId).map((style) => style.spacing),
      direct,
    ];
    if (layers.every((layer) => Object.keys(layer).length === 0)) return null;
    const merged = layers.reduce<PartialSpacing>((result, layer) => {
      const next = { ...result, ...layer };
      // a later mm value cancels inherited «lines» (and the other way round)
      if (layer.beforeMm !== undefined && layer.beforeLines === undefined)
        delete next.beforeLines;
      if (layer.afterMm !== undefined && layer.afterLines === undefined)
        delete next.afterLines;
      return next;
    }, {});
    return {
      beforeMm: merged.beforeMm ?? 0,
      afterMm: merged.afterMm ?? 0,
      ...(merged.beforeLines === undefined
        ? {}
        : { beforeLines: merged.beforeLines }),
      ...(merged.afterLines === undefined
        ? {}
        : { afterLines: merged.afterLines }),
      ...(merged.line === undefined ? {} : { line: merged.line }),
      ...(merged.contextual === true ? { contextual: true } : {}),
      styleId: styleId ?? this.defaultParagraphStyleId ?? '',
    };
  }

  /**
   * Text size of a run: direct `w:sz` → character style chain →
   * paragraph style chain → docDefaults. Null when nothing declares it.
   */
  resolveFontSizePt(
    paragraphStyleId: string | null,
    characterStyleId: string | null,
    direct: number | null,
  ): number | null {
    if (direct !== null) return direct;
    // Nearest declaration wins: character style before paragraph style,
    // the style itself before the styles it is based on.
    const nearestFirst = [
      ...this.chain(this.characterStyles, characterStyleId).reverse(),
      ...this.paragraphChain(paragraphStyleId).reverse(),
    ];
    for (const style of nearestFirst) {
      if (style.fontSizePt !== null) return style.fontSizePt;
    }
    return this.defaultFontSizePt;
  }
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

type PictureReader = (
  drawing: OrderedNode,
  sourceReference: string,
  indentMm: ParagraphIndentMm | undefined,
) => NormalizedBlock;

/** EMU (English Metric Units) per millimetre. */
const EMU_PER_MM = 36_000;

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
    const skippedObjects = { count: 0 };
    stripUndrawableObjects(parsed, skippedObjects);
    const simplified = { tables: 0, equations: 0 };
    flattenTablesAndEquations(parsed, simplified);
    for (const [element, code] of [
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
    const stylesXml = docx.parts.get('word/styles.xml');
    const styleSheet = new DocumentStyleSheet(
      stylesXml === undefined
        ? null
        : (this.parser.parse(stylesXml.toString('utf8')) as unknown),
    );
    const blocks: NormalizedBlock[] = [];
    const warnings: CompilationWarning[] = [];
    if (simplified.tables > 0) {
      warnings.push({
        code: 'TABLES_WRITTEN_AS_TEXT',
        severity: 'WARNING',
        parameters: { count: simplified.tables },
      });
    }
    if (simplified.equations > 0) {
      warnings.push({
        code: 'EQUATIONS_WRITTEN_AS_TEXT',
        severity: 'WARNING',
        parameters: { count: simplified.equations },
      });
    }
    if (skippedObjects.count > 0) {
      warnings.push({
        code: 'UNDRAWABLE_OBJECTS_SKIPPED',
        severity: 'WARNING',
        parameters: { count: skippedObjects.count },
      });
    }
    let paragraphNumber = 0;
    const relationships = this.relationships(docx);
    const picture: PictureReader = (drawing, sourceReference, indentMm) =>
      this.picture(docx, relationships, drawing, sourceReference, indentMm);

    let tableNumber = 0;
    for (const child of bodyChildren) {
      if ('w:p' in child) {
        paragraphNumber += 1;
        this.appendParagraph(
          child,
          paragraphNumber,
          blocks,
          warnings,
          styleSheet,
          picture,
        );
      } else if ('w:tbl' in child) {
        tableNumber += 1;
        blocks.push(
          this.table(
            child,
            tableNumber,
            () => (paragraphNumber += 1),
            warnings,
            styleSheet,
            picture,
          ),
        );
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

  /** A top-level Word table: grid, rows, cells of wrapped paragraphs. */
  private table(
    table: OrderedNode,
    tableNumber: number,
    nextParagraphNumber: () => number,
    warnings: CompilationWarning[],
    styleSheet: DocumentStyleSheet,
    picture: PictureReader,
  ): NormalizedTable {
    const sourceReference = `table:${tableNumber}`;
    const tableChildren = children(table, 'w:tbl');
    const properties = firstChild(tableChildren, 'w:tblPr');
    const propertyNodes =
      properties === null ? [] : children(properties, 'w:tblPr');
    const grid = firstChild(tableChildren, 'w:tblGrid');
    const columnsMm = (grid === null ? [] : children(grid, 'w:tblGrid'))
      .filter((node) => 'w:gridCol' in node)
      .map((node) => twipsToMm(attributes(node)['w:w'] ?? 0));
    const indent = firstChild(propertyNodes, 'w:tblInd');
    const indentType = indent === null ? null : attributes(indent)['w:type'];
    const indentMm =
      indent === null || (indentType !== undefined && indentType !== 'dxa')
        ? 0
        : Math.max(0, Number(attributes(indent)['w:w']) / 56.6929133858 || 0);
    const justification = firstChild(propertyNodes, 'w:jc');
    const jc =
      justification === null ? null : attributes(justification)['w:val'];
    const rows: NormalizedTableRow[] = [];
    let droppedObjects = 0;
    for (const row of tableChildren.filter((node) => 'w:tr' in node)) {
      const rowChildren = children(row, 'w:tr');
      const rowProperties = firstChild(rowChildren, 'w:trPr');
      const height =
        rowProperties === null
          ? null
          : firstChild(children(rowProperties, 'w:trPr'), 'w:trHeight');
      const cells: NormalizedTableCell[] = [];
      for (const cell of rowChildren.filter((node) => 'w:tc' in node)) {
        const cellChildren = children(cell, 'w:tc');
        const cellProperties = firstChild(cellChildren, 'w:tcPr');
        const cellPropertyNodes =
          cellProperties === null ? [] : children(cellProperties, 'w:tcPr');
        const span = firstChild(cellPropertyNodes, 'w:gridSpan');
        const merge = firstChild(cellPropertyNodes, 'w:vMerge');
        const vAlign = firstChild(cellPropertyNodes, 'w:vAlign');
        const vAlignValue =
          vAlign === null ? null : attributes(vAlign)['w:val'];
        const blocks: NormalizedBlock[] = [];
        for (const paragraph of cellChildren.filter((node) => 'w:p' in node)) {
          this.appendParagraph(
            paragraph,
            nextParagraphNumber(),
            blocks,
            warnings,
            styleSheet,
            picture,
          );
        }
        const paragraphs = blocks.filter(
          (block): block is NormalizedParagraph =>
            block.kind === 'paragraph' || block.kind === 'heading',
        );
        droppedObjects += blocks.length - paragraphs.length;
        cells.push({
          span: Math.max(
            1,
            Math.trunc(Number(span === null ? 1 : attributes(span)['w:val'])) ||
              1,
          ),
          mergedWithAbove:
            merge !== null && attributes(merge)['w:val'] !== 'restart',
          verticalAlign:
            vAlignValue === 'center'
              ? 'center'
              : vAlignValue === 'bottom'
                ? 'bottom'
                : 'top',
          paragraphs,
        });
      }
      rows.push({
        minHeightMm:
          height === null ? 0 : twipsToMm(attributes(height)['w:val'] ?? 0),
        cells,
      });
    }
    if (droppedObjects > 0) {
      warnings.push({
        code: 'UNDRAWABLE_OBJECTS_SKIPPED',
        severity: 'WARNING',
        sourceReference,
        parameters: { count: droppedObjects },
      });
    }
    const gridColumns = Math.max(
      0,
      ...rows.map((row) => row.cells.reduce((sum, cell) => sum + cell.span, 0)),
    );
    return {
      kind: 'table',
      sourceReference,
      // a table without a usable grid: equal columns, sized by the layout
      columnsMm:
        columnsMm.length >= gridColumns && columnsMm.every((width) => width > 0)
          ? columnsMm
          : Array.from({ length: gridColumns }, () => 0),
      indentMm,
      alignment:
        jc === 'center'
          ? 'center'
          : jc === 'right' || jc === 'end'
            ? 'right'
            : 'left',
      rows,
    };
  }

  private appendParagraph(
    paragraph: OrderedNode,
    paragraphNumber: number,
    blocks: NormalizedBlock[],
    warnings: CompilationWarning[],
    styleSheet: DocumentStyleSheet,
    picture: PictureReader,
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
    const resolvedIndent = styleSheet.resolveIndent(
      style.length > 0 ? style : null,
      indentFrom(propertyNodes),
    );
    const round = (value: number) => Math.round(value * 1000) / 1000;
    const indentMm = {
      leftMm: round(resolvedIndent.left ?? 0),
      firstLineMm: round(resolvedIndent.firstLine ?? 0),
    };
    const hasIndent = indentMm.leftMm !== 0 || indentMm.firstLineMm !== 0;
    const paragraphStyleId = style.length > 0 ? style : null;
    // The paragraph mark's own size sets the height of an empty paragraph.
    const paragraphMarkSize = styleSheet.resolveFontSizePt(
      paragraphStyleId,
      null,
      fontSizeFrom(childNodes(firstChild(propertyNodes, 'w:rPr'))),
    );
    const spacing = styleSheet.resolveSpacing(
      paragraphStyleId,
      spacingFrom(propertyNodes),
    );
    const alignmentValue = propertyValue(propertyNodes, 'w:jc');
    // Handwriting is never stretched: justified text is written from the left.
    const alignment: ParagraphAlignment | null =
      typeof alignmentValue !== 'string' ||
      ['left', 'start', 'both', 'distribute'].includes(alignmentValue)
        ? null
        : alignmentValue === 'center'
          ? 'center'
          : alignmentValue === 'right' || alignmentValue === 'end'
            ? 'right'
            : (() => {
                throw new CompilationError(
                  'UNSUPPORTED_PARAGRAPH_ALIGNMENT',
                  sourceReference,
                );
              })();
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
        ...(hasIndent ? { indentMm } : {}),
        ...(alignment === null ? {} : { alignment }),
        ...(paragraphMarkSize === null
          ? {}
          : { fontSizePt: paragraphMarkSize }),
        ...(spacing === null ? {} : { spacing }),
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
      const runStyle = propertyValue(runPropertyNodes, 'w:rStyle');
      const fontSizePt = styleSheet.resolveFontSizePt(
        paragraphStyleId,
        typeof runStyle === 'string' ? runStyle : null,
        fontSizeFrom(runPropertyNodes),
      );
      const runSize = fontSizePt === null ? {} : { fontSizePt };
      // powers and indices: Word's superscript and subscript
      const vertAlign = propertyValue(runPropertyNodes, 'w:vertAlign');
      const verticalAlign: ScriptAlign | null =
        vertAlign === 'superscript' || vertAlign === 'subscript'
          ? vertAlign
          : null;
      const runFormat =
        verticalAlign === null ? runSize : { ...runSize, verticalAlign };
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
      const pushText = () => {
        if (text.length === 0) return;
        currentRuns.push(
          ...withScripts({
            text: normalizedText(text, runReference),
            category: categoryFor(heading, bold, italic, underline, color),
            bold,
            italic,
            underline,
            color,
            sourceReference: runReference,
            ...runFormat,
          }),
        );
        text = '';
      };
      for (const child of runChildren) {
        if ('w:drawing' in child) {
          // A picture stands on its own lines: the text before it ends a
          // paragraph part, the text after it starts a new one.
          pushText();
          if (currentRuns.length > 0) flush();
          blocks.push(
            picture(child, runReference, hasIndent ? indentMm : undefined),
          );
          continue;
        }
        if ('w:t' in child) text += textOf(children(child, 'w:t'));
        if ('w:tab' in child) text += '    ';
        if ('w:cr' in child) text += '\n';
        if ('w:br' in child) {
          const type = attributes(child)['w:type'];
          if (type === 'page') {
            if (text.length > 0) {
              currentRuns.push(
                ...withScripts({
                  text: normalizedText(text, runReference),
                  category: categoryFor(
                    heading,
                    bold,
                    italic,
                    underline,
                    color,
                  ),
                  bold,
                  italic,
                  underline,
                  color,
                  sourceReference: runReference,
                  ...runFormat,
                }),
              );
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
        currentRuns.push(
          ...withScripts({
            text: normalizedText(text, runReference),
            category: categoryFor(heading, bold, italic, underline, color),
            bold,
            italic,
            underline,
            color,
            sourceReference: runReference,
            ...runFormat,
          }),
        );
      }
    }
    if (currentRuns.length > 0 || runNodes.length === 0) flush();
  }

  /** `rId` → part name of `word/_rels/document.xml.rels` (internal targets). */
  private relationships(docx: ValidatedDocx): Map<string, string> {
    const result = new Map<string, string>();
    const xml = docx.parts.get('word/_rels/document.xml.rels');
    if (xml === undefined) return result;
    const parsed = this.parser.parse(xml.toString('utf8')) as unknown;
    for (const node of findAll(parsed, 'Relationship')) {
      const { Id: id, Target: target, TargetMode: mode } = attributes(node);
      if (typeof id !== 'string' || typeof target !== 'string') continue;
      if (mode === 'External') continue;
      const part = target.startsWith('/')
        ? target.slice(1)
        : `word/${target}`.replace(/\/\.\//gu, '/');
      result.set(id, part);
    }
    return result;
  }

  /** An inline or anchored DOCX picture as pen lines at its Word size. */
  private picture(
    docx: ValidatedDocx,
    relationships: Map<string, string>,
    drawing: OrderedNode,
    sourceReference: string,
    indentMm: ParagraphIndentMm | undefined,
  ): NormalizedBlock {
    const blips = findAll(drawing, 'a:blip');
    const extents = findAll(drawing, 'wp:extent');
    // charts, shapes, SmartArt: no picture to draw
    if (blips.length !== 1 || extents.length !== 1) {
      throw new CompilationError('UNSUPPORTED_IMAGE', sourceReference);
    }
    const embed = attributes(blips[0]!)['r:embed'];
    const part =
      typeof embed === 'string' ? relationships.get(embed) : undefined;
    const bytes = part === undefined ? undefined : docx.parts.get(part);
    if (bytes === undefined) {
      throw new CompilationError('IMAGE_PART_MISSING', sourceReference);
    }
    const extent = attributes(extents[0]!);
    const widthMm = Number(extent.cx) / EMU_PER_MM;
    const heightMm = Number(extent.cy) / EMU_PER_MM;
    if (
      !Number.isFinite(widthMm) ||
      !Number.isFinite(heightMm) ||
      widthMm <= 0 ||
      heightMm <= 0
    ) {
      throw new CompilationError('INVALID_DOCX_MEASUREMENT', sourceReference);
    }
    return {
      kind: 'picture',
      sourceReference,
      widthMm: Math.round(widthMm * 1000) / 1000,
      heightMm: Math.round(heightMm * 1000) / 1000,
      lines: vectorizePicture(bytes, widthMm, heightMm, sourceReference),
      ...(indentMm === undefined ? {} : { indentMm }),
    };
  }
}
