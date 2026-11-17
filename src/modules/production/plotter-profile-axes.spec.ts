import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  PlotterProfileValidationError,
  parsePlotterProfileConfiguration,
} from './plotter-profile.validation.js';
import type { PlotterProfileConfiguration } from './production.types.js';
import {
  createNegativeYPlotterProfile,
  createTestPlotterProfile,
} from '../../../test/fixtures/plotter-profile.js';

type Mutable = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function fieldOf(profile: unknown): string | null {
  try {
    parsePlotterProfileConfiguration(profile);
    return null;
  } catch (error) {
    expect(error).toBeInstanceOf(PlotterProfileValidationError);
    return (error as PlotterProfileValidationError).field;
  }
}

describe('plotter profile validation for X+ / Y− plotters', () => {
  const example = JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL(
          '../../../docs/operations/plotter-profile.example.json',
          import.meta.url,
        ),
      ),
      'utf8',
    ),
  ) as { configuration: PlotterProfileConfiguration };

  it('accepts the repository example with measured values filled in', () => {
    const measured = structuredClone(example.configuration);
    measured.calibration.measuredAt = '2026-11-15T00:00:00.000Z';
    measured.supportedMediaPlacements[0]!.isVerified = true;
    expect(parsePlotterProfileConfiguration(measured)).toEqual(measured);
    expect(measured.workspace.minYmm).toBeLessThan(0);
    expect(measured.axisDirections).toEqual({ x: 1, y: -1, z: 1 });
  });

  it('parses the template itself as a draft (placeholders block verification)', () => {
    expect(fieldOf(example.configuration)).toBeNull();
  });

  it('accepts a negative-Y workspace and rejects a sheet above it with y = +1', () => {
    const profile = createNegativeYPlotterProfile();
    expect(fieldOf(profile)).toBeNull();
    profile.axisDirections.y = 1;
    expect(fieldOf(profile)).toBe('supportedMediaPlacements[0].originYmm');
  });

  it('reports the path of the first invalid field', () => {
    const cases: Array<[(profile: Mutable) => void, string]> = [
      [(p) => (p.feeds.drawMmPerMinute = 2_000), 'feeds.drawMmPerMinute'],
      [(p) => (p.axisDirections.y = 0), 'axisDirections.y'],
      [(p) => (p.unexpected = true), 'unexpected'],
      [(p) => delete p.calibration.measuredAt, 'calibration.measuredAt'],
      [
        (p) => (p.supportedMediaPlacements[0].paperWidthMm = 0),
        'supportedMediaPlacements[0].paperWidthMm',
      ],
      [
        (p) => {
          p.gcode.allowedCommands.push('M3');
        },
        'gcode.allowedCommands',
      ],
    ];
    for (const [mutate, field] of cases) {
      const profile = createTestPlotterProfile() as unknown as Mutable;
      mutate(profile);
      expect(fieldOf(profile)).toBe(field);
    }
  });

  it('keeps the stable error code in the message', () => {
    const profile = createTestPlotterProfile() as unknown as Mutable;
    profile.units = 'INCH';
    expect(() => parsePlotterProfileConfiguration(profile)).toThrow(
      'INVALID_PLOTTER_PROFILE',
    );
  });
});
