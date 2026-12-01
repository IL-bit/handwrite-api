/**
 * Word lists (`w:numPr` + `word/numbering.xml`): the number or bullet Word
 * shows before a list paragraph, and the indent of its level.
 *
 * The handwriting writes the label as text before the paragraph, followed
 * by a space (Word's tab after the number is not a tab stop on paper).
 * Bullets of any font (Symbol «», Wingdings «», «•», «o»…) are written as
 * a dash «—», the way lists are written by hand.
 */

export interface NumberingLevelIndent {
  left?: number;
  firstLine?: number;
}

interface Level {
  start: number;
  format: string;
  text: string;
  suffix: 'tab' | 'space' | 'nothing';
  indent: NumberingLevelIndent;
}

/** Minimal ordered-XML helpers (fast-xml-parser `preserveOrder` form). */
type OrderedNode = Record<string, unknown>;

function record(value: unknown): OrderedNode | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as OrderedNode)
    : null;
}

function attributes(node: OrderedNode): OrderedNode {
  return record(node[':@']) ?? {};
}

function childNodes(node: OrderedNode | null | undefined): OrderedNode[] {
  if (node === null || node === undefined) return [];
  return Object.entries(node).flatMap(([key, value]) =>
    key !== ':@' && Array.isArray(value)
      ? value.map(record).filter((item): item is OrderedNode => item !== null)
      : [],
  );
}

function find(nodes: OrderedNode[], name: string): OrderedNode | undefined {
  return nodes.find((node) => name in node);
}

function value(nodes: OrderedNode[], name: string): string | undefined {
  const node = find(nodes, name);
  const result = node === undefined ? undefined : attributes(node)['w:val'];
  return typeof result === 'string' ? result : undefined;
}

function findAll(root: unknown, name: string, result: OrderedNode[] = []) {
  if (Array.isArray(root)) {
    for (const item of root) findAll(item, name, result);
    return result;
  }
  const node = record(root);
  if (node === null) return result;
  if (name in node) result.push(node);
  for (const [key, child] of Object.entries(node)) {
    if (key !== ':@') findAll(child, name, result);
  }
  return result;
}

const TWIPS_PER_MM = 56.6929133858;

function twipsMm(raw: unknown): number | undefined {
  if (raw === undefined) return undefined;
  const twips = Number(raw);
  return Number.isFinite(twips) ? twips / TWIPS_PER_MM : undefined;
}

function levelIndent(pPr: OrderedNode[]): NumberingLevelIndent {
  const ind = find(pPr, 'w:ind');
  if (ind === undefined) return {};
  const values = attributes(ind);
  const result: NumberingLevelIndent = {};
  const left = twipsMm(values['w:left'] ?? values['w:start']);
  if (left !== undefined) result.left = left;
  const hanging = twipsMm(values['w:hanging']);
  const firstLine = twipsMm(values['w:firstLine']);
  if (hanging !== undefined) result.firstLine = -hanging;
  else if (firstLine !== undefined) result.firstLine = firstLine;
  return result;
}

const RUSSIAN_LETTERS = [...'абвгдежзиклмнопрстуфхцчшщэюя'];

function letters(n: number, alphabet: readonly string[]): string {
  // Word: a … z, aa … zz, aaa …
  const index = (n - 1) % alphabet.length;
  const repeat = Math.floor((n - 1) / alphabet.length) + 1;
  return alphabet[index]!.repeat(repeat);
}

function roman(n: number): string {
  const numerals: Array<[number, string]> = [
    [1000, 'm'],
    [900, 'cm'],
    [500, 'd'],
    [400, 'cd'],
    [100, 'c'],
    [90, 'xc'],
    [50, 'l'],
    [40, 'xl'],
    [10, 'x'],
    [9, 'ix'],
    [5, 'v'],
    [4, 'iv'],
    [1, 'i'],
  ];
  let rest = n;
  let result = '';
  for (const [amount, numeral] of numerals) {
    while (rest >= amount) {
      result += numeral;
      rest -= amount;
    }
  }
  return result;
}

const LATIN_LETTERS = [...'abcdefghijklmnopqrstuvwxyz'];

/** A counter in a Word number format; unknown formats are decimal. */
export function formatNumber(n: number, format: string): string {
  if (n <= 0) return String(n);
  switch (format) {
    case 'decimalZero':
      return n < 10 ? `0${n}` : String(n);
    case 'lowerLetter':
      return letters(n, LATIN_LETTERS);
    case 'upperLetter':
      return letters(n, LATIN_LETTERS).toUpperCase();
    case 'lowerRoman':
      return roman(n);
    case 'upperRoman':
      return roman(n).toUpperCase();
    case 'russianLower':
      return letters(n, RUSSIAN_LETTERS);
    case 'russianUpper':
      return letters(n, RUSSIAN_LETTERS).toUpperCase();
    default:
      return String(n);
  }
}

/** Written in place of every bullet character. */
export const BULLET_LABEL = '—';

export interface NumberingLabel {
  /** Text written before the paragraph (number/bullet + separator). */
  text: string;
  indent: NumberingLevelIndent;
}

export class DocumentNumbering {
  private readonly abstractLevels = new Map<string, Map<number, Level>>();
  private readonly instances = new Map<
    string,
    { abstractId: string; startOverrides: Map<number, number> }
  >();
  /** Current counters of each list (`numId`), per level. */
  private readonly counters = new Map<string, number[]>();

  constructor(parsed: unknown) {
    if (parsed === null) return;
    for (const abstract of findAll(parsed, 'w:abstractNum')) {
      const id = attributes(abstract)['w:abstractNumId'];
      if (typeof id !== 'string') continue;
      const levels = new Map<number, Level>();
      for (const level of childNodes(abstract).filter(
        (node) => 'w:lvl' in node,
      )) {
        const ilvl = Number(attributes(level)['w:ilvl']);
        if (!Number.isInteger(ilvl) || ilvl < 0 || ilvl > 8) continue;
        const nodes = childNodes(level);
        const start = Number(value(nodes, 'w:start') ?? 1);
        const suffix = value(nodes, 'w:suff');
        levels.set(ilvl, {
          start: Number.isFinite(start) ? start : 1,
          format: value(nodes, 'w:numFmt') ?? 'decimal',
          text: value(nodes, 'w:lvlText') ?? '',
          suffix: suffix === 'space' || suffix === 'nothing' ? suffix : 'tab',
          indent: levelIndent(childNodes(find(nodes, 'w:pPr'))),
        });
      }
      this.abstractLevels.set(id, levels);
    }
    for (const num of findAll(parsed, 'w:num')) {
      const id = attributes(num)['w:numId'];
      const nodes = childNodes(num);
      const abstractId = value(nodes, 'w:abstractNumId');
      if (typeof id !== 'string' || abstractId === undefined) continue;
      const startOverrides = new Map<number, number>();
      for (const override of nodes.filter((node) => 'w:lvlOverride' in node)) {
        const ilvl = Number(attributes(override)['w:ilvl']);
        const start = Number(value(childNodes(override), 'w:startOverride'));
        if (Number.isInteger(ilvl) && Number.isFinite(start)) {
          startOverrides.set(ilvl, start);
        }
      }
      this.instances.set(id, { abstractId, startOverrides });
    }
  }

  private level(numId: string, ilvl: number): Level | undefined {
    const instance = this.instances.get(numId);
    if (instance === undefined) return undefined;
    return this.abstractLevels.get(instance.abstractId)?.get(ilvl);
  }

  /**
   * Label of the next paragraph of list `numId` at level `ilvl`; advances
   * the list's counters. Null for `numId` 0 or an unknown list / level.
   */
  next(numId: string, ilvl: number): NumberingLabel | null {
    if (numId === '0') return null;
    const instance = this.instances.get(numId);
    const level = this.level(numId, ilvl);
    if (instance === undefined || level === undefined) return null;
    const counters = this.counters.get(numId) ?? [];
    const startOf = (index: number) =>
      instance.startOverrides.get(index) ??
      this.level(numId, index)?.start ??
      1;
    // deeper levels start again under a new item of this level
    counters.length = Math.min(counters.length, ilvl + 1);
    for (let index = 0; index < ilvl; index += 1) {
      counters[index] ??= startOf(index);
    }
    counters[ilvl] =
      counters[ilvl] === undefined ? startOf(ilvl) : counters[ilvl] + 1;
    this.counters.set(numId, counters);
    if (level.format === 'none') return { text: '', indent: level.indent };
    const label =
      level.format === 'bullet'
        ? BULLET_LABEL
        : level.text.replace(/%([1-9])/gu, (_match, digit: string) => {
            const index = Number(digit) - 1;
            const format = this.level(numId, index)?.format ?? 'decimal';
            return formatNumber(counters[index] ?? startOf(index), format);
          });
    const separator = level.suffix === 'nothing' ? '' : ' ';
    return {
      text: label.length === 0 ? '' : `${label}${separator}`,
      indent: level.indent,
    };
  }
}
