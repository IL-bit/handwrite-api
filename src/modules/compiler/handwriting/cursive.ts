import type {
  CursiveAnchors,
  CursiveForm,
  HandwritingAsset,
  HandwritingGlyph,
  HandwritingGlyphVariant,
  HandwritingPoint,
  HandwritingStroke,
  Point,
} from '../compilation.types.js';

/** Letters written joined in «пропись»: Russian and Kyrgyz Cyrillic only. */
export const CURSIVE_UPPERCASE = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯҢӨҮ';
export const CURSIVE_LOWERCASE = 'абвгдеёжзийклмнопрстуфхцчшщъыьэюяңөү';
export const CURSIVE_LETTERS: ReadonlySet<string> = new Set([
  ...CURSIVE_UPPERCASE,
  ...CURSIVE_LOWERCASE,
]);

/**
 * Capitals that end away from the baseline and are not joined to the next
 * letter in school «пропись» (the next letter starts with its own stroke).
 */
export const NON_CONNECTING_CAPITALS: ReadonlySet<string> = new Set([...'ГПТ']);

export function isCursiveLetter(character: string): boolean {
  return CURSIVE_LETTERS.has(character);
}

/** The joined-writing form of a glyph, if the asset has one. */
export function cursiveVariant(
  glyph: HandwritingGlyph,
):
  | (HandwritingGlyphVariant &
      Required<Pick<HandwritingGlyphVariant, 'cursive'>>)
  | undefined {
  return glyph.variants.find(
    (
      variant,
    ): variant is HandwritingGlyphVariant &
      Required<Pick<HandwritingGlyphVariant, 'cursive'>> =>
      variant.cursive !== undefined,
  );
}

/** Variants usable for print text (never the joined-writing forms). */
export function printVariants(
  glyph: HandwritingGlyph,
): HandwritingGlyphVariant[] {
  return glyph.variants.filter((variant) => variant.cursive === undefined);
}

/** True when every Russian/Kyrgyz letter of the asset has a cursive form. */
export function assetSupportsCursive(asset: HandwritingAsset): boolean {
  const glyphs = new Map(
    asset.glyphs.map((glyph) => [glyph.unicodeSequence, glyph]),
  );
  return [...CURSIVE_LETTERS].every((letter) => {
    const glyph = glyphs.get(letter);
    return glyph !== undefined && cursiveVariant(glyph) !== undefined;
  });
}

/** Whether `next` is joined to `previous` inside one word. */
export function connects(previous: string, next: string): boolean {
  return (
    isCursiveLetter(previous) &&
    isCursiveLetter(next) &&
    !NON_CONNECTING_CAPITALS.has(previous) &&
    // a capital always starts with its own stroke
    next === next.toLowerCase()
  );
}

/** Sag of a level join, share of its width (the curve sags ~3/4 of it). */
export const CONNECTOR_SAG = 0.16;

/** Below this gap the letters already touch: no connector is drawn. */
export const CONNECTOR_MIN_GAP_MM = 0.05;

/**
 * Smooth joining stroke from the exit of one letter to the entry of the
 * next: a cubic curve leaving along the letter's tail and entering along
 * the next letter's lead-in (horizontally when those are unknown).
 */
export function connectorPoints(
  from: Point,
  to: Point,
  steps = 8,
  directions?: { exit?: Point; entry?: Point; arriveLevel?: boolean },
): Point[] {
  // One movement of the hand, not a wave: the pen leaves the tail forward
  // along the line (or along the tail when it runs forward and not down),
  // and comes into the next letter along the way it was going — a rising
  // join arrives rising, a falling one falling. Both handles stay inside
  // the heights of the two anchors, so the join never sags under the line
  // or bulges above the letters.
  const dx = Math.max(to.xMm - from.xMm, 0.3);
  const dy = to.yMm - from.yMm;
  const chord = Math.hypot(dx, dy);
  const exit = directions?.exit;
  const forward =
    exit !== undefined && exit.xMm > 0.5 && exit.yMm <= 0.3 ? exit : undefined;
  const c1 =
    forward !== undefined
      ? {
          xMm: from.xMm + forward.xMm * chord * 0.35,
          yMm: from.yMm + forward.yMm * chord * 0.35,
        }
      : { xMm: from.xMm + dx * 0.4, yMm: from.yMm };
  // to the top of a loop («о») the pen comes level from the left, over the
  // loop's shoulder, and turns back into it
  const level = directions?.arriveLevel === true;
  const c2 = level
    ? { xMm: to.xMm - dx * 0.5, yMm: to.yMm }
    : { xMm: to.xMm - dx * 0.3, yMm: to.yMm - dy * 0.3 };
  const low = Math.max(from.yMm, to.yMm);
  const high = Math.min(from.yMm, to.yMm);
  // a level join is not ruled: it sags a little, as a pen's does
  const sag = CONNECTOR_SAG * dx * (1 - Math.abs(dy) / chord);
  for (const control of level ? [c1] : [c1, c2])
    control.yMm = Math.min(low, Math.max(high, control.yMm)) + sag;
  const points: Point[] = [];
  for (let index = 0; index <= steps; index += 1) {
    const t = index / steps;
    const u = 1 - t;
    points.push({
      xMm:
        u * u * u * from.xMm +
        3 * u * u * t * c1.xMm +
        3 * u * t * t * c2.xMm +
        t * t * t * to.xMm,
      yMm:
        u * u * u * from.yMm +
        3 * u * u * t * c1.yMm +
        3 * u * t * t * c2.yMm +
        t * t * t * to.yMm,
    });
  }
  return points;
}

type CursiveVariant = HandwritingGlyphVariant &
  Required<Pick<HandwritingGlyphVariant, 'cursive'>>;

/**
 * Joined form for a letter's place in a word. HW-SFF-6.0 handwriting has
 * three forms of a lowercase letter (start, middle, end of a word) and one
 * of a capital; older handwriting has one form for every place. HW-SFF-7.0-C
 * handwriting has samples of one free form: `pick` chooses among those of a
 * form, preferring samples that join where the word needs a join.
 */
export function cursiveFormVariant(
  glyph: HandwritingGlyph,
  joinPrevious: boolean,
  joinNext: boolean,
  pick = 0,
): CursiveVariant | undefined {
  const forms = glyph.variants.filter(
    (variant): variant is CursiveVariant => variant.cursive !== undefined,
  );
  if (forms.length === 0) return undefined;
  const formOf = (variant: CursiveVariant): CursiveForm =>
    variant.cursive.form ?? 'medial';
  const find = (form: CursiveForm) => {
    // a free form stands for every place in a word
    const samples = forms.filter(
      (variant) => formOf(variant) === form || formOf(variant) === 'free',
    );
    const joining = samples.filter(
      (variant) =>
        (!joinPrevious || variant.cursive.entry !== undefined) &&
        (!joinNext || variant.cursive.exit !== undefined),
    );
    const pool = joining.length > 0 ? joining : samples;
    return pool.length === 0
      ? undefined
      : pool[Math.abs(Math.trunc(pick)) % pool.length];
  };
  // a one-letter word is started like any word
  const wanted: CursiveForm = joinPrevious
    ? joinNext
      ? 'medial'
      : 'final'
    : 'initial';
  return (
    find(wanted) ??
    // «ъ», «ы», «ь» have no start form: a lone one is written as an end
    (wanted === 'initial' && !joinNext ? find('final') : undefined) ??
    find('medial') ??
    forms[0]
  );
}

/** The letter as it is written: its connections made short. */
export interface WrittenForm {
  strokes: HandwritingStroke[];
  /** Start of the connection from the previous letter, in font units. */
  entry?: { x: number; y: number };
  /** End of the connection to the next letter, in font units. */
  exit?: { x: number; y: number };
  /**
   * Where the pen starts the letter itself (top of its first leg or oval),
   * in font units: a join from a high tail comes here.
   */
  start?: { x: number; y: number };
}

/** Widest written connection into a letter (em). */
export const LEAD_IN_MAX_EM = 0.06;
/** Widest written tail out of a letter (em). */
export const TAIL_MAX_EM = 0.04;
/** Horizontal distance between a tail and the next letter's entry (em). */
export const JOIN_GAP_EM = 0.02;
/**
 * Extra horizontal room per unit of height difference between an exit and
 * the next entry, so the joining stroke slants instead of standing upright.
 */
export const JOIN_SLOPE_RATIO = 0.6;
/** Column step when looking for where the connection meets the letter (em). */
const COLUMN_STEP_EM = 0.005;

const writtenCache = new WeakMap<HandwritingGlyphVariant, WrittenForm>();

type FontPoint = { x: number; y: number };

/** How many stroke segments cross the vertical line at `x`. */
function crossings(strokes: readonly HandwritingStroke[], x: number): number {
  let count = 0;
  for (const stroke of strokes) {
    const points = stroke.closed
      ? [...stroke.points, stroke.points[0]!]
      : stroke.points;
    for (let index = 1; index < points.length; index += 1) {
      const a = points[index - 1]!.x;
      const b = points[index]!.x;
      if (a === b ? x === a : Math.min(a, b) <= x && x < Math.max(a, b))
        count += 1;
    }
  }
  return count;
}

/** Heights where the strokes cross the vertical line at `x`. */
function heightsAt(strokes: readonly HandwritingStroke[], x: number): number[] {
  const heights: number[] = [];
  for (const stroke of strokes) {
    const points = stroke.closed
      ? [...stroke.points, stroke.points[0]!]
      : stroke.points;
    for (let index = 1; index < points.length; index += 1) {
      const a = points[index - 1]!;
      const b = points[index]!;
      if (a.x !== b.x && Math.min(a.x, b.x) <= x && x <= Math.max(a.x, b.x))
        heights.push(a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y));
    }
  }
  return heights;
}

/**
 * Vertical extent of a connection between the anchor and the column where
 * it meets the letter body (`inner`): its ink and where it reaches the body.
 */
function connectionHeight(
  strokes: readonly HandwritingStroke[],
  anchor: FontPoint,
  inner: number,
): number {
  const low = Math.min(anchor.x, inner);
  const high = Math.max(anchor.x, inner);
  const ys = [anchor.y];
  for (const stroke of strokes)
    for (const point of stroke.points)
      if (point.x > low && point.x < high) ys.push(point.y);
  // just inside the connection, next to the body
  const near = inner + (anchor.x < inner ? -1e-6 : 1e-6);
  const crossing = heightsAt(strokes, near);
  if (crossing.length === 1) ys.push(crossing[0]!);
  return Math.max(...ys) - Math.min(...ys);
}

/**
 * A squeezed connection is never steeper than this (width / height): the
 * leg of «л» that starts at the entry must stay a slanted leg.
 */
const MIN_SLOPE_RATIO = 0.5;

/**
 * Template letters carry connections as long as the client drew them to the
 * marks of the cell; written one after another they leave wide gaps inside
 * words. The connection is the part of the letter where a single line runs
 * from the anchor to the letter body: it is squeezed horizontally to a
 * short school-style join. Its height is kept — the leg of «л» that starts
 * at the entry stays a leg, only steeper — nothing is cut away.
 */
export function writtenForm(
  variant: CursiveVariant,
  unitsPerEm: number,
  body?: LetterBody,
  /**
   * false: a pen hand. The client wrote the letter as in a word, with the
   * lead-in and tail of their own hand: nothing is squeezed (the room
   * between letters is fitted to their written words instead).
   */
  squeeze = true,
): WrittenForm {
  const cached = writtenCache.get(variant);
  if (cached !== undefined) return cached;
  const { entry, exit } = variant.cursive;
  if (!squeeze) {
    const form = withInkAnchors(
      {
        strokes: variant.strokes,
        ...(entry === undefined ? {} : { entry }),
        ...(exit === undefined ? {} : { exit }),
      },
      body,
    );
    writtenCache.set(variant, form);
    return form;
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (const stroke of variant.strokes)
    for (const point of stroke.points) {
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
    }
  const step = COLUMN_STEP_EM * unitsPerEm;
  // where a single line stops: the connection meets the letter body there
  let entryEnd = minX;
  if (entry !== undefined) {
    entryEnd = entry.x + step;
    while (entryEnd < maxX && crossings(variant.strokes, entryEnd) <= 1)
      entryEnd += step;
  }
  let exitStart = maxX;
  if (exit !== undefined) {
    exitStart = exit.x - step;
    while (exitStart > minX && crossings(variant.strokes, exitStart) <= 1)
      exitStart -= step;
  }

  // x-ranges [from, to] of the connections and their squeezed widths
  const ranges: {
    kind: 'entry' | 'exit';
    from: number;
    to: number;
    width: number;
  }[] = [];
  // A letter drawn as one line from end to end (no part where strokes
  // overlap) has no separate connection: it is written as it is.
  const singleLine =
    entryEnd >= maxX || exitStart <= minX || entryEnd >= exitStart;
  if (!singleLine && entry !== undefined) {
    const width = Math.max(
      LEAD_IN_MAX_EM * unitsPerEm,
      MIN_SLOPE_RATIO * connectionHeight(variant.strokes, entry, entryEnd),
    );
    if (entryEnd - entry.x > width)
      ranges.push({
        kind: 'entry',
        from: entry.x,
        to: entryEnd,
        width,
      });
  }
  if (!singleLine && exit !== undefined) {
    const width = Math.max(
      TAIL_MAX_EM * unitsPerEm,
      MIN_SLOPE_RATIO * connectionHeight(variant.strokes, exit, exitStart),
    );
    if (exit.x - exitStart > width)
      ranges.push({
        kind: 'exit',
        from: exitStart,
        to: exit.x,
        width,
      });
  }
  if (ranges.length === 0) {
    const form = withInkAnchors(
      {
        strokes: variant.strokes,
        ...(entry === undefined ? {} : { entry }),
        ...(exit === undefined ? {} : { exit }),
      },
      body,
    );
    writtenCache.set(variant, form);
    return form;
  }

  // Monotone x map: each connection range shrinks to its width; the rest of
  // the letter keeps its shape. The body stays where it is; ink left of a
  // squeezed entry moves right, ink right of a squeezed tail moves left.
  const map = (x: number): number => {
    let mapped = x;
    for (const range of ranges) {
      const scale = range.width / (range.to - range.from);
      if (range.kind === 'entry') {
        if (x <= range.from) mapped += range.to - range.width - range.from;
        else if (x < range.to) mapped = range.to - (range.to - x) * scale;
      } else if (x >= range.to) {
        mapped -= range.to - range.from - range.width;
      } else if (x > range.from) {
        mapped = range.from + (x - range.from) * scale;
      }
    }
    return mapped;
  };
  const move = (point: FontPoint): FontPoint => ({
    x: map(point.x),
    y: point.y,
  });
  const form = withInkAnchors(
    {
      strokes: variant.strokes.map((stroke) => ({
        ...stroke,
        points: stroke.points.map(move),
      })),
      ...(entry === undefined ? {} : { entry: move(entry) }),
      ...(exit === undefined ? {} : { exit: move(exit) }),
    },
    body,
  );
  writtenCache.set(variant, form);
  return form;
}

/**
 * A hand does not write a lead-in before «а», «о», «с», «д» (the pen goes
 * straight to the oval) nor a tail after «о», «в», «б» (it leaves from the
 * top), so the template often has no anchor there. Such a letter is still
 * joined: the joining stroke comes to where its pen starts (the highest ink
 * in the left part of the letter body) and leaves from its rightmost ink —
 * between the top of the lowercase letters and the baseline, not on the
 * flag of «б» or the loop of «д». Added after
 * the squeeze: the first leg of «и» must not be taken for a lead-in and
 * pressed together.
 */
function withInkAnchors(form: WrittenForm, body?: LetterBody): WrittenForm {
  const margin =
    body === undefined ? 0 : (body.baseline - body.top) * BODY_MARGIN_SHARE;
  const inBody = (point: FontPoint) =>
    body === undefined ||
    (point.y >= body.top - margin && point.y <= body.baseline + margin);
  const points = form.strokes.flatMap((stroke) => stroke.points);
  const candidates = points.some(inBody) ? points.filter(inBody) : points;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (const point of candidates) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
  }
  // The hand comes into a letter where its pen starts: the top of the oval
  // of «а», «о», «д», the top of the first leg of «и», «ш», «у» — the
  // highest ink in the left part of the letter.
  const startReach = minX + (maxX - minX) * ENTRY_START_SHARE;
  let left: FontPoint | undefined;
  let right: FontPoint | undefined;
  for (const point of candidates) {
    if (
      point.x <= startReach &&
      (left === undefined ||
        point.y < left.y ||
        (point.y === left.y && point.x < left.x))
    )
      left = point;
    if (
      right === undefined ||
      point.x > right.x ||
      (point.x === right.x && point.y > right.y)
    )
      right = point;
  }
  if (left === undefined || right === undefined) return form;
  return {
    ...form,
    entry: form.entry ?? { x: left.x, y: left.y },
    exit: form.exit ?? { x: right.x, y: right.y },
    start: { x: left.x, y: left.y },
  };
}

/** A tail this much higher than the next entry (share of the letter body). */
export const HIGH_EXIT_SHARE = 0.35;

/**
 * Whether a join comes from a tail high above the next letter's entry
 * (after «о», «в», «Э»): a hand does not drop to the baseline there and
 * climb again, it goes on to where the next letter's pen starts.
 */
export function joinsFromAbove(
  exitY: number,
  entryY: number,
  body: LetterBody | undefined,
): boolean {
  return (
    body !== undefined &&
    entryY - exitY > HIGH_EXIT_SHARE * (body.baseline - body.top)
  );
}

/** Height band of the lowercase letters in font units (y grows down). */
export interface LetterBody {
  /** Top of the lowercase letters. */
  top: number;
  /** The line they stand on. */
  baseline: number;
}

/** Left part of a letter where its pen start is looked for (share of width). */
const ENTRY_START_SHARE = 0.6;
/** How far outside the band a fallback anchor may lie (share of its height). */
const BODY_MARGIN_SHARE = 0.15;
/** Lowercase letters without ascenders or descenders. */
const BODY_LETTERS = [...'аимнопсш'];

/**
 * The template is traced from a scan, and the client wrote each letter
 * there a little taller or shorter: «и» or «ы» stand up to a third over
 * «а» and «е». In a word that reads as letters jumping. In the client's
 * own words their lowercase letters keep one height, so a letter without
 * an ascender is brought this share of the way to the common height.
 */
export const EVEN_BODY_SHARE = 0.85;
/** A letter reaching this many x-heights over the body has an ascender. */
const ASCENDER_X_HEIGHTS = 0.45;

/**
 * A joined letter grown or shrunk about the foot of its middle so that its
 * body comes near the common x-height. Its shape and lean stay: x and y
 * scale alike. Marks over the body (the dots of «ё», the breve of «й») do
 * not count to its height. A letter with an ascender stays as it is.
 */
export function evenLetter<
  V extends { strokes: HandwritingStroke[]; cursive?: CursiveAnchors },
>(variant: V, body: LetterBody): V {
  const height = body.baseline - body.top;
  if (height <= 0) return variant;
  let top = Number.POSITIVE_INFINITY;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (const stroke of variant.strokes) {
    // a mark lies wholly over the body
    if (stroke.points.every((point) => point.y < body.top)) continue;
    for (const point of stroke.points) {
      top = Math.min(top, point.y);
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
    }
  }
  const own = body.baseline - top;
  if (
    !Number.isFinite(top) ||
    own < height / 2 ||
    top < body.top - ASCENDER_X_HEIGHTS * height
  )
    return variant;
  const k = 1 + EVEN_BODY_SHARE * (height / own - 1);
  const middle = (minX + maxX) / 2;
  const map = (point: HandwritingPoint): HandwritingPoint => ({
    x: middle + (point.x - middle) * k,
    y: body.baseline + (point.y - body.baseline) * k,
  });
  const cursive = variant.cursive;
  return {
    ...variant,
    strokes: variant.strokes.map((stroke) => ({
      ...stroke,
      points: stroke.points.map(map),
    })),
    ...(cursive === undefined
      ? {}
      : {
          cursive: {
            ...cursive,
            ...(cursive.entry === undefined
              ? {}
              : { entry: map(cursive.entry) }),
            ...(cursive.exit === undefined ? {} : { exit: map(cursive.exit) }),
          },
        }),
  };
}

const bodyCache = new WeakMap<HandwritingAsset, LetterBody | null>();

/**
 * Where the lowercase letters of a hand stand: the median top and bottom of
 * the joined forms of letters without ascenders or descenders.
 */
export function letterBody(asset: HandwritingAsset): LetterBody | undefined {
  const cached = bodyCache.get(asset);
  if (cached !== undefined) return cached ?? undefined;
  const tops: number[] = [];
  const bottoms: number[] = [];
  for (const glyph of asset.glyphs) {
    if (!BODY_LETTERS.includes(glyph.unicodeSequence)) continue;
    for (const variant of glyph.variants) {
      if (variant.cursive === undefined) continue;
      const ys = variant.strokes.flatMap((stroke) =>
        stroke.points.map((point) => point.y),
      );
      if (ys.length === 0) continue;
      tops.push(Math.min(...ys));
      bottoms.push(Math.max(...ys));
    }
  }
  const median = (values: number[]) =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  const body =
    tops.length === 0 ? null : { top: median(tops), baseline: median(bottoms) };
  bodyCache.set(asset, body);
  return body ?? undefined;
}
