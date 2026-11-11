import { createHash } from 'node:crypto';
import {
  ArtifactValidator,
  type ProfileConfiguration,
} from '../src/artifacts/validator.js';

const profile: ProfileConfiguration = {
  schemaVersion: 1,
  units: 'MM',
  positioningMode: 'ABSOLUTE',
  workspace: {
    minXmm: 0,
    maxXmm: 100,
    minYmm: 0,
    maxYmm: 100,
    minZmm: 0,
    maxZmm: 10,
  },
  forbiddenZones: [],
  penControl: { upPositionMm: 5, downPositionMm: 1, feedMmPerMinute: 100 },
  feeds: { drawMmPerMinute: 200 },
  axisLimits: { maxZFeedMmPerMinute: 150 },
  gcode: {
    decimalPlaces: 3,
    allowedCommands: ['G0', 'G1', 'G21', 'G90'],
  },
};

describe('ArtifactValidator', () => {
  const validator = new ArtifactValidator();

  it('independently validates the supported NC subset', () => {
    const body = Buffer.from(
      'G21\nG90\nG0 X1 Y1\nG1 Z1 F100\nG1 X2 Y2 F200\nG1 Z5 F100\n',
    );
    expect(() =>
      validator.validateNc(
        body,
        {
          kind: 'NC',
          pageNumber: 1,
          toolId: 'tool-1',
          sha256: createHash('sha256').update(body).digest('hex'),
          sizeBytes: body.length,
          lineCount: 6,
        },
        profile,
        { clampForbiddenZones: [] },
      ),
    ).not.toThrow();
  });

  it('rejects unsupported commands and out-of-bounds coordinates', () => {
    const unsupported = Buffer.from('G21\nG90\nM3\n');
    expect(() =>
      validator.validateNc(
        unsupported,
        {
          kind: 'NC',
          pageNumber: 1,
          toolId: 'tool-1',
          sha256: createHash('sha256').update(unsupported).digest('hex'),
          sizeBytes: unsupported.length,
          lineCount: 3,
        },
        profile,
        { clampForbiddenZones: [] },
      ),
    ).toThrow('UNSUPPORTED_GCODE_COMMAND');
  });

  it('rejects paths crossing a clamp forbidden zone', () => {
    const body = Buffer.from('G21\nG90\nG0 X1 Y1\nG0 X9 Y9\n');
    expect(() =>
      validator.validateNc(
        body,
        {
          kind: 'NC',
          pageNumber: 1,
          toolId: 'tool-1',
          sha256: createHash('sha256').update(body).digest('hex'),
          sizeBytes: body.length,
          lineCount: 4,
        },
        profile,
        {
          clampForbiddenZones: [{ minXmm: 4, maxXmm: 6, minYmm: 4, maxYmm: 6 }],
        },
      ),
    ).toThrow('FORBIDDEN_ZONE_INTERSECTION');
  });
});
