import type { PlotterProfileConfiguration } from '../../src/modules/production/production.types.js';

/**
 * Profile of a plotter that only travels X+ / Y− from machine zero
 * (workspace X[0..300], Y[−420..0]); A4 sheet top-left corner at (5, 0).
 */
export function createNegativeYPlotterProfile(): PlotterProfileConfiguration {
  const profile = createTestPlotterProfile();
  profile.workspace = {
    minXmm: 0,
    maxXmm: 300,
    minYmm: -420,
    maxYmm: 0,
    minZmm: 0,
    maxZmm: 10,
  };
  profile.axisDirections = { x: 1, y: -1, z: 1 };
  profile.originDescription = 'Top-left bed corner; travel X+ / Y−';
  profile.travelLimitsSnapshot = { x: 300, y: 420, z: 10 };
  profile.supportedMediaPlacements = [
    {
      ...profile.supportedMediaPlacements[0]!,
      originXmm: 5,
      originYmm: 0,
    },
  ];
  return profile;
}

/**
 * X+ / Y− plotter whose clamps and travel cut a strip off the A4 sheet:
 * reachable field X[0..195] Y[−278..0]; machine zero sits 15 mm right of and
 * 22 mm below the sheet top-left corner, so the sheet origin is (−15, 22).
 * Pen up Z0, pen down Z−2.
 */
export function createClippedSheetPlotterProfile(): PlotterProfileConfiguration {
  const profile = createNegativeYPlotterProfile();
  profile.workspace = {
    minXmm: 0,
    maxXmm: 195,
    minYmm: -278,
    maxYmm: 0,
    minZmm: -2,
    maxZmm: 0,
  };
  profile.penControl = {
    mode: 'Z_AXIS',
    upPositionMm: 0,
    downPositionMm: -2,
    feedMmPerMinute: 120,
  };
  profile.travelLimitsSnapshot = { x: 210, y: 300, z: 10 };
  profile.supportedMediaPlacements = [
    {
      ...profile.supportedMediaPlacements[0]!,
      originXmm: -15,
      originYmm: 22,
    },
  ];
  return profile;
}

export function createTestPlotterProfile(): PlotterProfileConfiguration {
  return {
    schemaVersion: 1,
    units: 'MM',
    positioningMode: 'ABSOLUTE',
    workspace: {
      minXmm: 0,
      maxXmm: 300,
      minYmm: 0,
      maxYmm: 300,
      minZmm: 0,
      maxZmm: 10,
    },
    axisDirections: { x: 1, y: 1, z: 1 },
    originDescription: 'Lower-left measured fixture origin',
    homingPolicy: 'MANUAL',
    softLimitsEnabled: true,
    forbiddenZones: [],
    penControl: {
      mode: 'Z_AXIS',
      upPositionMm: 5,
      downPositionMm: 1,
      feedMmPerMinute: 120,
    },
    feeds: { rapidMmPerMinute: 1_200, drawMmPerMinute: 600 },
    axisLimits: {
      maxXFeedMmPerMinute: 1_500,
      maxYFeedMmPerMinute: 1_500,
      maxZFeedMmPerMinute: 300,
    },
    accelerationSnapshot: { x: 50, y: 50, z: 20 },
    stepsPerMmSnapshot: { x: 80, y: 80, z: 400 },
    travelLimitsSnapshot: { x: 300, y: 300, z: 10 },
    calibration: {
      measuredAt: '2026-11-10T00:00:00.000Z',
      penTransitionSeconds: 0.5,
      toolChangeSeconds: 10,
      pageChangeSeconds: 15,
      safetyOverheadPercent: 10,
    },
    gcode: {
      dialect: 'GRBL_1_1',
      decimalPlaces: 3,
      allowedCommands: ['G0', 'G1', 'G21', 'G90'],
      startupSequence: ['G21', 'G90'],
      shutdownSequence: [],
    },
    supportedMediaPlacements: [
      {
        mediaTypeCode: 'A4',
        paperWidthMm: 210,
        paperHeightMm: 297,
        orientation: 'PORTRAIT',
        originXmm: 0,
        originYmm: 0,
        rotationDegrees: 0,
        printableMarginMm: 5,
        clampForbiddenZones: [],
        isVerified: true,
      },
    ],
  };
}
