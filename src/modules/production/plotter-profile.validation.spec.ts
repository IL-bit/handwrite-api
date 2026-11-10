import {
  parsePlotterProfileConfiguration,
  plotterProfileChecksum,
} from './plotter-profile.validation.js';
import { createTestPlotterProfile } from '../../../test/fixtures/plotter-profile.js';

describe('plotter profile validation', () => {
  it('accepts a complete measured profile and produces a stable checksum', () => {
    const profile = createTestPlotterProfile();
    expect(parsePlotterProfileConfiguration(profile)).toEqual(profile);
    expect(plotterProfileChecksum(profile)).toMatch(/^[a-f0-9]{64}$/);
    expect(plotterProfileChecksum(profile)).toBe(
      plotterProfileChecksum(createTestPlotterProfile()),
    );
  });

  it('rejects unsafe feeds and non-allowlisted commands', () => {
    const unsafeFeed = createTestPlotterProfile();
    unsafeFeed.feeds.drawMmPerMinute = 2_000;
    expect(() => parsePlotterProfileConfiguration(unsafeFeed)).toThrow(
      'INVALID_PLOTTER_PROFILE',
    );
    const unsafeCommand = createTestPlotterProfile();
    unsafeCommand.gcode.allowedCommands.push('M3' as never);
    expect(() => parsePlotterProfileConfiguration(unsafeCommand)).toThrow(
      'INVALID_PLOTTER_PROFILE',
    );
  });

  it('rejects unknown fields instead of silently accepting configuration', () => {
    const profile = createTestPlotterProfile() as unknown as Record<
      string,
      unknown
    >;
    profile.unreviewedOverride = true;
    expect(() => parsePlotterProfileConfiguration(profile)).toThrow(
      'INVALID_PLOTTER_PROFILE',
    );
  });
});
