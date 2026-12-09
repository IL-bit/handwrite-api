import type { ValidatedDocx } from '../document-processing/docx-validator.service.js';
import type {
  CompilationInput,
  HandwritingAsset,
  LayoutGlyph,
  Point,
  Polyline,
  StrokeGroup,
} from './compilation.types.js';
import { DEFAULT_COMPILER_CONFIGURATION } from './compiler-configuration.js';
import { DocumentNormalizer } from './document/document-normalizer.js';
import { CURSIVE_LETTERS } from './handwriting/cursive.js';
import {
  endsGoingBack,
  enterFromBody,
  enterLoop,
  handMinWordGapEm,
  HandwritingEngine,
  inkOverlapMm,
  isPenHand,
  leaveLoop,
  lineDirection,
  loopClearMm,
  markStrokes,
  outsideJoinBand,
  parseHandwritingAsset,
  restartPoint,
  retraceToRight,
  risesOverBand,
  skipLowLeadIn,
  trimUnderLoop,
  writeStemLetter,
} from './handwriting/handwriting-engine.js';
import { createPrototypeHandwritingAsset } from './handwriting/prototype-handwriting.asset.js';
import { PageLayoutEngine } from './layout/page-layout.engine.js';
import { PathOptimizer } from './toolpath/path-optimizer.js';
import { ToolpathGenerator } from './toolpath/toolpath-generator.js';

const BASELINE = 714;
const TOP = 450;

/**
 * A hand filled in on a tablet: every Russian letter is one pen stroke from
 * the baseline at the left, over a hump, to a tail at the right; «й» has
 * its breve as a second stroke above the letter.
 */
function penAsset(
  words?: { text: string; widthEm: number; gapAfterEm?: number }[],
) {
  const asset = createPrototypeHandwritingAsset();
  const result: HandwritingAsset = {
    ...asset,
    glyphs: asset.glyphs.map((glyph) =>
      CURSIVE_LETTERS.has(glyph.unicodeSequence)
        ? {
            ...glyph,
            variants: [
              ...glyph.variants,
              {
                id: 'cursive',
                strokes: [
                  {
                    closed: false,
                    points: [
                      { x: 0, y: BASELINE },
                      { x: 120, y: TOP },
                      { x: 260, y: BASELINE },
                      { x: 400, y: BASELINE - 40 },
                    ],
                  },
                  ...(glyph.unicodeSequence === 'й'
                    ? [
                        {
                          closed: false,
                          points: [
                            { x: 100, y: TOP - 120 },
                            { x: 200, y: TOP - 80 },
                            { x: 300, y: TOP - 120 },
                          ],
                        },
                      ]
                    : []),
                ],
                cursive: {
                  entry: { x: 0, y: BASELINE },
                  exit: { x: 400, y: BASELINE - 40 },
                  form: 'free' as const,
                },
              },
            ],
          }
        : glyph,
    ),
    hand: { source: 'pen', ...(words === undefined ? {} : { words }) },
  };
  return parseHandwritingAsset(result);
}

function docx(text: string): ValidatedDocx {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1134" w:right="567" w:bottom="1134" w:left="1701"/>
    </w:sectPr>
  </w:body>
</w:document>`;
  return {
    parts: new Map([['word/document.xml', Buffer.from(xml)]]),
    entryCount: 3,
    uncompressedBytes: xml.length,
  };
}

function input(): CompilationInput {
  return {
    schemaVersion: 1,
    compilationId: 'compilation-1',
    orderId: 'order-1',
    orderVersion: 1,
    sourceFileId: 'source-1',
    sourceSha256: 'a'.repeat(64),
    documentAnalysisId: 'analysis-1',
    documentAnalysisVersion: 1,
    parserVersion: 'docx-normalizer-v2',
    renderer: { name: 'test', version: '1' },
    pageCount: 1,
    paperSizes: [],
    contentCategories: ['MAIN_TEXT'],
    handwritingProfileId: 'profile-1',
    handwritingAsset: { id: 'asset-1', version: 1, sha256: 'b'.repeat(64) },
    toolsByCategory: { MAIN_TEXT: 'tool-main' },
    density: { glyphHeightMm: 5, letterSpacingMm: 0.6 },
    compilerConfiguration: { id: 'config-2', version: 2, checksum: 'c' },
    writingStyle: 'CURSIVE',
    createdAt: '2026-12-08T00:00:00.000Z',
  };
}

function compile(
  text: string,
  asset: HandwritingAsset,
  naturalVariation = false,
): { glyphs: LayoutGlyph[]; groups: StrokeGroup[] } {
  const normalized = new DocumentNormalizer().normalize(
    docx(text),
    'a'.repeat(64),
  );
  const layout = new PageLayoutEngine().layout(
    normalized,
    asset,
    DEFAULT_COMPILER_CONFIGURATION,
    input(),
    false,
  );
  return {
    glyphs: layout.pages.flatMap((page) => page.glyphs),
    groups: new HandwritingEngine().vectorize(layout, asset, 'seed', {
      naturalVariation,
    }),
  };
}

function penDowns(groups: StrokeGroup[]): number {
  const optimized = new PathOptimizer().optimize(
    groups,
    DEFAULT_COMPILER_CONFIGURATION.optimizer.operationBudget,
  );
  return new ToolpathGenerator()
    .generate(
      optimized.groups,
      1,
      optimized.idleBeforeMm,
      optimized.operations,
      DEFAULT_COMPILER_CONFIGURATION,
    )
    .commands.filter(({ kind }) => kind === 'PEN_DOWN').length;
}

function line(
  sourceId: string,
  points: [number, number][],
  extra: Partial<Polyline> = {},
): Polyline {
  return {
    sourceId,
    sourceReference: 'ref',
    category: 'MAIN_TEXT',
    pageNumber: 1,
    dependencyKey: 'block:1',
    toolId: 'pen',
    points: points.map(([xMm, yMm]) => ({ xMm, yMm })),
    reversible: true,
    closed: false,
    ...extra,
  };
}

describe('pen hands: a blank filled in on a tablet', () => {
  it('accepts the pen profile with written words and rejects a broken one', () => {
    const asset = penAsset([{ text: 'мама', widthEm: 1.4 }]);
    expect(isPenHand(asset)).toBe(true);
    const bad = (hand: unknown) => () =>
      parseHandwritingAsset({ ...createPrototypeHandwritingAsset(), hand });
    expect(bad({ source: 'pencil' })).toThrow();
    expect(bad({ source: 'pen', words: [{ text: '', widthEm: 1 }] })).toThrow();
    expect(
      bad({ source: 'pen', words: [{ text: 'а', widthEm: -1 }] }),
    ).toThrow();
    expect(bad({ source: 'pen', extra: 1 })).toThrow();
    expect(isPenHand(createPrototypeHandwritingAsset())).toBe(false);
  });

  it('writes a joined word in one movement and puts the breve on after it', () => {
    const { groups } = compile('мой', penAsset());
    const strokes = groups.flatMap((group) => group.strokes);
    // the breve of «й» is the last stroke of the word
    expect(strokes.at(-1)!.sourceId).toBe('glyph:3:stroke:2');
    // one pen-down for the word, one for the breve
    expect(penDowns(groups)).toBe(2);
  });

  it('joins from where the pen stopped to where the next letter starts', () => {
    const { groups } = compile('мама', penAsset());
    const strokes = groups.flatMap((group) => group.strokes);
    for (const [index, stroke] of strokes.entries()) {
      if (!stroke.sourceId.endsWith(':connector')) continue;
      const before = strokes[index - 1]!.points.at(-1)!;
      const after = strokes[index + 1]!.points[0]!;
      expect(stroke.points[0]).toEqual(before);
      expect(stroke.points.at(-1)).toEqual(after);
      expect(stroke.reversible).toBe(false);
    }
    expect(
      strokes.some((stroke) => stroke.sourceId.endsWith(':connector')),
    ).toBe(true);
  });

  it('spreads the letters as wide as the client wrote the word', () => {
    const width = (asset: HandwritingAsset) => {
      const { groups } = compile('мама', asset);
      const xs = groups
        .flatMap((group) => group.strokes)
        .filter((stroke) => !stroke.sourceId.endsWith(':connector'))
        .flatMap((stroke) => stroke.points.map((point) => point.xMm));
      return Math.max(...xs) - Math.min(...xs);
    };
    const natural = width(penAsset());
    const em = compile('м', penAsset()).glyphs[0]!.heightMm;
    const written = (natural + 0.4 * em) / em;
    const fitted = width(penAsset([{ text: 'мама', widthEm: written }]));
    expect(fitted).toBeGreaterThan(natural + 0.3 * em);
    expect(fitted).toBeLessThan(natural + 0.5 * em);
  });

  it('keeps varied letters of a word from running into each other', () => {
    const { groups } = compile('мамамама мама', penAsset(), true);
    const byLetter = new Map<string, Point[][]>();
    for (const stroke of groups.flatMap((group) => group.strokes)) {
      if (!stroke.sourceId.includes(':stroke:')) continue;
      const id = stroke.sourceId.split(':stroke:')[0]!;
      byLetter.set(id, [...(byLetter.get(id) ?? []), stroke.points]);
    }
    const letters = [...byLetter.values()];
    for (let index = 1; index < letters.length; index += 1)
      expect(inkOverlapMm(letters[index - 1]!, letters[index]!, 0.25, 0)).toBe(
        0,
      );
  });
});

describe('least gap between words of a hand', () => {
  it('is the narrow end of the measured gaps, or none for few samples', () => {
    const word = (gapAfterEm: number) => ({
      text: 'дом',
      widthEm: 1,
      gapAfterEm,
    });
    const gaps = [0.2, 0.12, 0.3, 0.15, 0.18, 0.25, 0.14, 0.16, 0.22, 0.19];
    expect(handMinWordGapEm(penAsset(gaps.map(word)))).toBe(0.14);
    expect(handMinWordGapEm(penAsset(gaps.slice(0, 5).map(word)))).toBeNull();
    expect(handMinWordGapEm(createPrototypeHandwritingAsset())).toBeNull();
  });
});

describe('ink overlap of neighbouring letters', () => {
  const p = (xMm: number, yMm: number) => ({ xMm, yMm });

  it('measures how far the next letter must move in the bands they share', () => {
    const previous = [[p(0, 0), p(5, 10)]];
    // the leaning stroke before reaches x 5 at the bottom, where this one is at 3
    const current = [[p(3, 0), p(3, 10)]];
    expect(inkOverlapMm(previous, current, 1, 0.5)).toBeCloseTo(2.5, 6);
    expect(
      inkOverlapMm([[p(0, 0), p(1, 0)]], [[p(5, 0), p(6, 0)]], 1, 0.5),
    ).toBe(0);
  });

  it('lets a letter reach over the foot of the next one in other bands', () => {
    // a long tail at the bottom; the next letter is high above it
    const previous = [[p(0, 10), p(8, 10)]];
    const current = [[p(4, 0), p(4, 5)]];
    expect(inkOverlapMm(previous, current, 1, 0.2)).toBe(0);
  });
});

describe('marks and directions of pen strokes', () => {
  it('finds the dots and the breve above the letters', () => {
    const asset = penAsset();
    const strokes = [
      {
        closed: false,
        points: [
          { x: 0, y: BASELINE },
          { x: 300, y: TOP },
        ],
      },
      {
        closed: false,
        points: [
          { x: 100, y: 300 },
          { x: 200, y: 300 },
        ],
      },
      {
        closed: false,
        points: [
          { x: 0, y: BASELINE },
          { x: 300, y: 300 },
        ],
      },
    ];
    expect([...markStrokes(strokes, asset, true)]).toEqual([1]);
  });

  it('gives the way a line leaves its start and its end', () => {
    const points = [
      { xMm: 0, yMm: 0 },
      { xMm: 1, yMm: 0 },
      { xMm: 2, yMm: 0 },
    ];
    expect(lineDirection(points, 'end')).toEqual({ xMm: 1, yMm: 0 });
    expect(lineDirection(points, 'start')).toEqual({ xMm: 1, yMm: 0 });
    expect(lineDirection(points.slice(0, 1), 'end')).toBeUndefined();
  });
});

describe('writing order of the plotter', () => {
  it('keeps handwriting in the order it is written, pictures in the shortest', () => {
    const groups: StrokeGroup[] = [
      {
        pageNumber: 1,
        dependencyKey: 'block:1',
        toolId: 'pen',
        strokes: [
          line(
            'a',
            [
              [0, 0],
              [1, 0],
            ],
            { written: true },
          ),
          // far away: a nearest-next route would write «c» first
          line(
            'b',
            [
              [50, 0],
              [51, 0],
            ],
            { written: true, reversible: false },
          ),
          line(
            'c',
            [
              [2, 0],
              [3, 0],
            ],
            { written: true },
          ),
          line('picture-1', [
            [100, 0],
            [101, 0],
          ]),
          line('picture-2', [
            [60, 0],
            [61, 0],
          ]),
        ],
      },
    ];
    const optimized = new PathOptimizer().optimize(groups, 100_000);
    expect(
      optimized.groups[0]!.strokes.map((stroke) => stroke.sourceId),
    ).toEqual(['a', 'b', 'c', 'picture-2', 'picture-1']);
  });

  it('keeps the pen down where one written stroke goes on from the last', () => {
    const groups: StrokeGroup[] = [
      {
        pageNumber: 1,
        dependencyKey: 'block:1',
        toolId: 'pen',
        strokes: [
          line(
            'a',
            [
              [0, 0],
              [1, 0],
            ],
            { written: true },
          ),
          line(
            'b',
            [
              [1.1, 0],
              [2, 0],
            ],
            { written: true },
          ),
          line(
            'c',
            [
              [9, 0],
              [10, 0],
            ],
            { written: true },
          ),
        ],
      },
    ];
    const { commands, statistics } = new ToolpathGenerator().generate(
      groups,
      1,
      0,
      0,
      DEFAULT_COMPILER_CONFIGURATION,
    );
    expect(commands.filter(({ kind }) => kind === 'PEN_DOWN')).toHaveLength(2);
    expect(statistics.penDownCount).toBe(2);
    expect(statistics.drawDistanceMm).toBeCloseTo(3, 6);
  });

  it('enters a joined loop at its top, in the same direction', () => {
    // an «о» written from its top right, counter-clockwise
    const loop: Point[] = [
      { xMm: 3, yMm: 1 },
      { xMm: 2, yMm: 0 },
      { xMm: 1, yMm: 1 },
      { xMm: 0, yMm: 2 },
      { xMm: 1, yMm: 3 },
      { xMm: 2, yMm: 4 },
      { xMm: 3, yMm: 3 },
      { xMm: 3, yMm: 1 },
    ];
    const entered = enterLoop(loop, { xMm: -2, yMm: 4 });
    expect(entered.loop).toBe(true);
    expect(entered.points[0]).toEqual({ xMm: 2, yMm: 0 });
    expect(entered.points.at(-1)).toEqual({ xMm: 2, yMm: 0 });
    expect(entered.points.slice(0, 3)).toEqual(loop.slice(1, 4));
    expect(entered.points).toHaveLength(loop.length);
  });

  it('leaves open lines and loops met from the right as they are', () => {
    const stem: Point[] = [
      { xMm: 0, yMm: 0 },
      { xMm: 0, yMm: 1 },
      { xMm: 0, yMm: 2 },
      { xMm: 0, yMm: 3 },
    ];
    expect(enterLoop(stem, { xMm: -2, yMm: 3 })).toEqual({
      points: stem,
      loop: false,
    });
    const loop: Point[] = [
      { xMm: 1, yMm: 1 },
      { xMm: 0, yMm: 0 },
      { xMm: -1, yMm: 1 },
      { xMm: 0, yMm: 2 },
      { xMm: 1, yMm: 1 },
    ];
    expect(enterLoop(loop, { xMm: 5, yMm: 0 }).loop).toBe(false);
  });

  // an «о» entered at its top, written counter-clockwise: down the left,
  // along the bottom, up the right side, back to the top
  const roundO: Point[] = [
    { xMm: 2, yMm: 0 },
    { xMm: 0.6, yMm: 0.6 },
    { xMm: 0, yMm: 2 },
    { xMm: 0.6, yMm: 3.4 },
    { xMm: 2, yMm: 4 },
    { xMm: 3.4, yMm: 3.4 },
    { xMm: 4, yMm: 2 },
    { xMm: 3.4, yMm: 0.6 },
    { xMm: 2, yMm: 0 },
  ];

  it('leaves a loop down its right side for a letter that starts low', () => {
    const back = leaveLoop(roundO, { xMm: 6, yMm: 4 });
    expect(back[0]).toEqual({ xMm: 2, yMm: 0 });
    expect(back.at(-1)).toEqual({ xMm: 2, yMm: 4 });
    expect(back.slice(1, -1).every((point) => point.xMm > 2)).toBe(true);
  });

  it('leaves a loop from its lower right for a letter that starts high', () => {
    // «ос», «ок»: the client goes down the right of «о» and up from there
    const back = leaveLoop(roundO, { xMm: 6, yMm: 0.5 });
    expect(back.length).toBeGreaterThan(1);
    expect(back.at(-1)!.yMm).toBeGreaterThan(back[0]!.yMm);
    // «об»: so is a letter that starts over the loop
    expect(leaveLoop(roundO, { xMm: 6, yMm: -3 }).length).toBeGreaterThan(1);
    const stem: Point[] = [
      { xMm: 0, yMm: 0 },
      { xMm: 0, yMm: 4 },
      { xMm: 0, yMm: 0 },
      { xMm: 1, yMm: 4 },
    ];
    expect(leaveLoop(stem, { xMm: 6, yMm: 4 })).toEqual([]);
  });

  it('keeps the next letter clear of a loop at its height', () => {
    const next = [
      [
        { xMm: 3, yMm: 5 },
        { xMm: 4.2, yMm: 1 },
      ],
    ];
    expect(loopClearMm(roundO, next, 1)).toBeCloseTo(0.8, 6);
    expect(loopClearMm(roundO, [[{ xMm: 6, yMm: 2 }]], 1)).toBe(0);
  });

  it('joins a letter that starts high close to the top of a loop', () => {
    // «с» after «о»: set a loop gap apart, its top reads as a bar («оч»)
    const c = [
      [
        { xMm: 3.5, yMm: 0.5 },
        { xMm: 3, yMm: 2 },
        { xMm: 4, yMm: 4 },
      ],
    ];
    expect(loopClearMm(roundO, c, 1)).toBe(0);
  });

  it('lifts the pen from a line that ends above the x-height or under the line', () => {
    // line at y 10, x-height 4: the band runs from y 4.6 to 11.4
    expect(outsideJoinBand({ xMm: 0, yMm: 10 }, 10, 4)).toBe(false);
    expect(outsideJoinBand({ xMm: 0, yMm: 6 }, 10, 4)).toBe(false);
    // the flag of «б»
    expect(outsideJoinBand({ xMm: 0, yMm: 2 }, 10, 4)).toBe(true);
    // the foot of the stem of «ф»
    expect(outsideJoinBand({ xMm: 0, yMm: 13 }, 10, 4)).toBe(true);
  });

  it('comes down again at the lower right of a letter that ends at its flag', () => {
    // «б» written from its bowl up to the flag; line at y 10, x-height 4
    const b: Point[] = [
      { xMm: 2, yMm: 7 },
      { xMm: 1, yMm: 9 },
      { xMm: 2, yMm: 10 },
      { xMm: 3, yMm: 9.8 },
      { xMm: 3.5, yMm: 8 },
      { xMm: 2.5, yMm: 6.5 },
      { xMm: 3, yMm: 3 },
      { xMm: 4, yMm: 1.5 },
    ];
    // the join starts on the bottom of the bowl, at its right, not at the flag
    expect(restartPoint(b, 10, 4)).toEqual({ xMm: 3, yMm: 9.8 });
    // a line that never comes down to the line has nowhere to start from
    expect(
      restartPoint(
        [
          { xMm: 0, yMm: 3 },
          { xMm: 2, yMm: 2 },
        ],
        10,
        4,
      ),
    ).toBeUndefined();
  });

  it('lifts the pen from a line that ends low at its own left', () => {
    // «ф»: the left bowl ends low on the left of a wide letter
    const f: Point[] = [
      { xMm: 2, yMm: 13 },
      { xMm: 2, yMm: 5 },
      { xMm: 4, yMm: 8 },
      { xMm: 2, yMm: 6 },
      { xMm: 0, yMm: 8 },
      { xMm: 0.5, yMm: 10 },
    ];
    expect(endsGoingBack(f, 10, 4)).toBe(true);
    // «а» ends low at its right, on into the next letter
    const a: Point[] = [
      { xMm: 2, yMm: 6 },
      { xMm: 0, yMm: 8 },
      { xMm: 2, yMm: 10 },
      { xMm: 3, yMm: 10 },
    ];
    expect(endsGoingBack(a, 10, 4)).toBe(false);
    // a narrow line has no room to go back under
    expect(
      endsGoingBack(
        [
          { xMm: 1, yMm: 6 },
          { xMm: 0, yMm: 10 },
        ],
        10,
        4,
      ),
    ).toBe(false);
  });

  it('leaves «в» from the right of its bowl, back over its own line', () => {
    // up the stem, down, round the bowl to the right, back to the stem
    const v: Point[] = [
      { xMm: 0.5, yMm: 8 },
      { xMm: 2, yMm: 2 },
      { xMm: 0, yMm: 10 },
      { xMm: 2, yMm: 10 },
      { xMm: 3, yMm: 8.5 },
      { xMm: 2, yMm: 7 },
      { xMm: 0.6, yMm: 7.5 },
    ];
    expect(retraceToRight(v)).toEqual([
      { xMm: 0.6, yMm: 7.5 },
      { xMm: 2, yMm: 7 },
      { xMm: 3, yMm: 8.5 },
    ]);
    // a line that ends on its right («а») leaves from there
    expect(retraceToRight([...v, { xMm: 3.5, yMm: 10 }])).toEqual([]);
  });

  it('tells a tall closed letter from a loop on the line', () => {
    // «в» climbs above the x-height; «о» stays within it
    const v: Point[] = [
      { xMm: 0.5, yMm: 8 },
      { xMm: 3, yMm: 1 },
      { xMm: 0, yMm: 10 },
      { xMm: 2, yMm: 8 },
      { xMm: 0.5, yMm: 8.2 },
    ];
    expect(risesOverBand(v, 10, 4)).toBe(true);
    expect(
      risesOverBand(
        roundO.map((point) => ({ xMm: point.xMm, yMm: point.yMm + 6 })),
        10,
        4,
      ),
    ).toBe(false);
  });

  it('writes «ф» left bowl first and leaves it low from its right bowl', () => {
    // as in the template: up the stem from under the line, round the
    // right bowl, up the stem again, round the left bowl
    const f: Point[] = [
      { xMm: 1.5, yMm: 13 },
      { xMm: 1.6, yMm: 11 },
      { xMm: 1.8, yMm: 8 },
      { xMm: 2, yMm: 6 },
      { xMm: 2.5, yMm: 5 },
      { xMm: 3, yMm: 4.8 },
      { xMm: 4, yMm: 5.5 },
      { xMm: 4.5, yMm: 7 },
      { xMm: 4, yMm: 8.8 },
      { xMm: 3, yMm: 9.5 },
      { xMm: 2.2, yMm: 9.6 },
      { xMm: 2.1, yMm: 8 },
      { xMm: 2, yMm: 6 },
      { xMm: 1.9, yMm: 4.9 },
      { xMm: 1, yMm: 5 },
      { xMm: 0, yMm: 6.5 },
      { xMm: 0, yMm: 8.5 },
      { xMm: 0.8, yMm: 9.6 },
      { xMm: 1.5, yMm: 9.4 },
    ];
    const written = writeStemLetter(f, 10, 4)!;
    // in at the foot of the left bowl, out at the lower right of the
    // right one, along the line
    expect(written[0]).toEqual({ xMm: 1.5, yMm: 9.4 });
    expect(written.at(-1)).toEqual({ xMm: 4, yMm: 8.8 });
    // nothing of the letter is left out
    for (const point of f) expect(written).toContainEqual(point);
    // a letter of any other shape is left as it is
    expect(
      writeStemLetter(
        [
          { xMm: 0, yMm: 10 },
          { xMm: 1, yMm: 6 },
          { xMm: 2, yMm: 10 },
        ],
        10,
        4,
      ),
    ).toBeUndefined();
  });

  it('enters a letter written from the foot of its stem from its body', () => {
    // «ф»: up the stem from under the line, round to the left bowl
    const f: Point[] = [
      { xMm: 2, yMm: 13 },
      { xMm: 2, yMm: 5 },
      { xMm: 0, yMm: 8 },
      { xMm: 1.5, yMm: 10 },
    ];
    expect(enterFromBody(f, 10, 4)).toEqual([...f].reverse());
    // a lead-in from the line stays as it is
    const m: Point[] = [
      { xMm: 0, yMm: 10 },
      { xMm: 1, yMm: 6 },
      { xMm: 2, yMm: 10 },
    ];
    expect(enterFromBody(m, 10, 4)).toEqual(m);
    // a line that starts and ends under the line stays too
    expect(enterFromBody([f[0]!, { xMm: 3, yMm: 14 }], 10, 4)).toHaveLength(2);
  });

  it('does not start a lead-in underneath the loop before it', () => {
    const leadIn: Point[] = [
      { xMm: 3, yMm: 4 },
      { xMm: 4.5, yMm: 4 },
      { xMm: 6, yMm: 4 },
      { xMm: 7, yMm: 1 },
    ];
    expect(trimUnderLoop(roundO, leadIn, 1)).toEqual(leadIn.slice(2));
    expect(trimUnderLoop(roundO, leadIn.slice(2), 1)).toEqual(leadIn.slice(2));
  });

  it('goes from the foot of a loop straight into the next upstroke', () => {
    const foot = { xMm: 4, yMm: 3.6 };
    // «м»: a lead-in along the line, then up
    const leadIn: Point[] = [
      { xMm: 5, yMm: 4 },
      { xMm: 6, yMm: 4 },
      { xMm: 7, yMm: 3.5 },
      { xMm: 7.5, yMm: 1 },
    ];
    expect(skipLowLeadIn(leadIn, foot, 3)).toEqual(leadIn.slice(2));
    // a lead-in that does not come up within reach stays whole
    expect(skipLowLeadIn(leadIn, foot, 0.5)).toEqual(leadIn);
  });
});
