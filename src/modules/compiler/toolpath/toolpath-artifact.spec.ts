import type {
  CompilationEstimate,
  CompilationStatistics,
  ToolpathCommand,
} from '../compilation.types.js';
import { stableJson } from '../compiler-configuration.js';
import { simplifyPoints } from '../handwriting/simplify-points.js';
import {
  decodeToolpathArtifact,
  encodeToolpathArtifact,
} from './toolpath-artifact.js';

const statistics = { strokeCount: 2 } as CompilationStatistics;
const estimate = { estimatedSeconds: 1 } as CompilationEstimate;

const COMMANDS: ToolpathCommand[] = [
  { kind: 'PAGE_BOUNDARY', pageNumber: 1 },
  { kind: 'PAUSE_FOR_TOOL_CHANGE', toolId: 'pen-a' },
  {
    kind: 'MOVE_RAPID',
    point: { xMm: 1, yMm: 2 },
    pageNumber: 1,
    toolId: 'pen-a',
  },
  { kind: 'PEN_DOWN', pageNumber: 1, toolId: 'pen-a' },
  ...[3, 4, 5].map((x): ToolpathCommand => ({
    kind: 'MOVE_DRAW',
    point: { xMm: x, yMm: 2 },
    pageNumber: 1,
    toolId: 'pen-a',
    sourceId: 'glyph:1:stroke:1',
  })),
  {
    kind: 'MOVE_DRAW',
    point: { xMm: 5, yMm: 3 },
    pageNumber: 1,
    toolId: 'pen-a',
    sourceId: 'glyph:1:connector',
  },
  { kind: 'PEN_UP', pageNumber: 1, toolId: 'pen-a' },
  { kind: 'PAGE_BOUNDARY', pageNumber: 2 },
  { kind: 'PAUSE_FOR_TOOL_CHANGE', toolId: 'pen-b' },
  {
    kind: 'MOVE_RAPID',
    point: { xMm: 0.5, yMm: 0.5 },
    pageNumber: 2,
    toolId: 'pen-b',
  },
  { kind: 'PEN_DOWN', pageNumber: 2, toolId: 'pen-b' },
  {
    kind: 'MOVE_DRAW',
    point: { xMm: 1.5, yMm: 0.5 },
    pageNumber: 2,
    toolId: 'pen-b',
    sourceId: 'glyph:2:stroke:1',
  },
  { kind: 'PEN_UP', pageNumber: 2, toolId: 'pen-b' },
];

describe('toolpath artifact (schema 2)', () => {
  it('decodes back to the same commands', () => {
    const artifact = encodeToolpathArtifact({
      commands: COMMANDS,
      statistics,
      estimate,
    });
    expect(artifact.tools).toEqual(['pen-a', 'pen-b']);
    // the three draws of one stroke are one entry
    expect(artifact.commands.filter(([kind]) => kind === 'M')).toHaveLength(3);
    expect(
      decodeToolpathArtifact(JSON.parse(stableJson(artifact)) as unknown),
    ).toEqual(COMMANDS);
  });

  it('rounds coordinates to a micrometre', () => {
    const artifact = encodeToolpathArtifact({
      commands: [
        {
          kind: 'MOVE_RAPID',
          point: { xMm: 8.022779860518874, yMm: 9.25312988367915 },
          pageNumber: 1,
          toolId: 'pen',
        },
      ],
      statistics,
      estimate,
    });
    expect(artifact.commands[0]).toEqual(['R', 1, 0, 8.023, 9.253]);
  });

  it.each([
    ['unknown entry', [['X', 1]]],
    ['tool out of range', [['T', 5]]],
    ['odd coordinate count', [['M', 1, 0, 0, 1, 2, 3]]],
    ['non-finite coordinate', [['R', 1, 0, 'a', 2]]],
  ])('rejects %s', (_name, commands) => {
    expect(() =>
      decodeToolpathArtifact({
        schemaVersion: 2,
        tools: ['pen'],
        sources: ['glyph:1'],
        commands,
      }),
    ).toThrow('INVALID_TOOLPATH_ARTIFACT');
  });
});

describe('glyph stroke simplification', () => {
  it('drops points on a straight run and keeps corners and ends', () => {
    const points = [0, 0.2, 0.4, 0.6, 0.8, 1]
      .map((x) => ({ xMm: x, yMm: 0 }))
      .concat([{ xMm: 1, yMm: 1 }]);
    expect(simplifyPoints(points, 0.01)).toEqual([
      { xMm: 0, yMm: 0 },
      { xMm: 1, yMm: 0 },
      { xMm: 1, yMm: 1 },
    ]);
  });

  it('keeps a curve within the tolerance', () => {
    const arc = Array.from({ length: 50 }, (_, index) => {
      const angle = (index / 49) * Math.PI;
      return { xMm: 2 * Math.cos(angle), yMm: 2 * Math.sin(angle) };
    });
    const simplified = simplifyPoints(arc, 0.01);
    expect(simplified.length).toBeLessThan(arc.length);
    expect(simplified[0]).toEqual(arc[0]);
    expect(simplified.at(-1)).toEqual(arc.at(-1));
    for (const point of arc) {
      const nearest = Math.min(
        ...simplified.slice(1).map((b, index) => {
          const a = simplified[index]!;
          const dx = b.xMm - a.xMm;
          const dy = b.yMm - a.yMm;
          const t = Math.max(
            0,
            Math.min(
              1,
              ((point.xMm - a.xMm) * dx + (point.yMm - a.yMm) * dy) /
                (dx * dx + dy * dy),
            ),
          );
          return Math.hypot(
            point.xMm - (a.xMm + t * dx),
            point.yMm - (a.yMm + t * dy),
          );
        }),
      );
      expect(nearest).toBeLessThanOrEqual(0.01 + 1e-9);
    }
  });
});
