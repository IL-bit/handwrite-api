import type {
  LayoutGlyph,
  LayoutPage,
  Point,
  Polyline,
} from '../compilation.types.js';
import {
  clearLineTails,
  inkDistance,
  LINE_CLEARANCE_X_HEIGHTS,
  shortenHead,
  shortenTail,
} from './line-clearance.js';

const p = (xMm: number, yMm: number): Point => ({ xMm, yMm });

function glyph(id: string, baselineYMm: number): LayoutGlyph {
  return {
    id,
    character: 'x',
    xMm: 0,
    baselineYMm,
    heightMm: 10,
    category: 'MAIN_TEXT',
    toolId: 'pen',
    dependencyKey: 'text',
    sourceReference: 'p1',
  };
}

function stroke(sourceId: string, points: Point[]): Polyline {
  return {
    sourceId,
    sourceReference: 'p1',
    category: 'MAIN_TEXT',
    pageNumber: 1,
    dependencyKey: 'text',
    toolId: 'pen',
    points,
    reversible: false,
    closed: false,
    written: true,
  };
}

// em 10 mm, x-height 4 mm, the writing line 3 mm over the bottom of the em
const body = { xHeightEm: 0.4, lineEm: 0.3 };

function page(glyphs: LayoutGlyph[]): LayoutPage {
  return {
    pageNumber: 1,
    sizeMm: { widthMm: 148, heightMm: 210 },
    printableBounds: { minX: 0, minY: 0, maxX: 148, maxY: 210 },
    glyphs,
  } as LayoutPage;
}

describe('line clearance', () => {
  it('pulls a tail or a tall letter towards its own line', () => {
    expect(shortenTail([p(0, 5), p(0, 9)], 5, 0.5)).toEqual([p(0, 5), p(0, 7)]);
    expect(shortenHead([p(0, 5), p(0, 1)], 5, 0.5)).toEqual([p(0, 5), p(0, 3)]);
  });

  it('measures crossing ink as touching', () => {
    expect(inkDistance([[p(0, 0), p(2, 2)]], [[p(0, 2), p(2, 0)]])).toBe(0);
    expect(inkDistance([[p(0, 0), p(2, 0)]], [[p(0, 1), p(2, 1)]])).toBeCloseTo(
      1,
    );
  });

  it('keeps a tail of one line and a tall letter of the next clear of each other', () => {
    // lines at y 17 and 27 (em bottoms 20 and 30): a tail down to y 24.5,
    // a tall letter of the next line up to y 22
    const tail = stroke('glyph:1:stroke:1', [p(5, 14), p(5, 17), p(5, 24.5)]);
    const tall = stroke('glyph:2:stroke:1', [p(5, 27), p(5, 23), p(5, 22)]);
    const other = stroke('glyph:3:stroke:1', [p(40, 27), p(40, 23)]);
    clearLineTails(
      page([glyph('glyph:1', 20), glyph('glyph:2', 30), glyph('glyph:3', 30)]),
      [tail, tall, other],
      body,
    );
    expect(inkDistance([tail.points], [tall.points])).toBeGreaterThanOrEqual(
      LINE_CLEARANCE_X_HEIGHTS * 4 - 1e-9,
    );
    // both stay on their lines, only shorter
    expect(tail.points[1]).toEqual(p(5, 17));
    expect(tail.points[2]!.yMm).toBeLessThan(24.5);
    expect(tall.points[0]).toEqual(p(5, 27));
    // a letter far from the other line is left alone
    expect(other.points).toEqual([p(40, 27), p(40, 23)]);
  });
});
