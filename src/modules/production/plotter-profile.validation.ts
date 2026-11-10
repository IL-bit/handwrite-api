import { sha256, stableJson } from '../compiler/compiler-configuration.js';
import type {
  MediaPlacement,
  PlotterProfileConfiguration,
  RectangleMm,
} from './production.types.js';

const SAFE_COMMANDS = new Set(['G0', 'G1', 'G21', 'G90']);

function exactKeys(value: object, expected: string[]): boolean {
  return Object.keys(value).sort().join('|') === [...expected].sort().join('|');
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function positive(value: unknown): value is number {
  return finite(value) && value > 0;
}

function validRectangle(
  value: unknown,
  includeZ = false,
): value is RectangleMm {
  if (typeof value !== 'object' || value === null) return false;
  const rectangle = value as Partial<RectangleMm>;
  return (
    exactKeys(
      value,
      includeZ
        ? ['minXmm', 'maxXmm', 'minYmm', 'maxYmm', 'minZmm', 'maxZmm']
        : ['minXmm', 'maxXmm', 'minYmm', 'maxYmm'],
    ) &&
    finite(rectangle.minXmm) &&
    finite(rectangle.maxXmm) &&
    finite(rectangle.minYmm) &&
    finite(rectangle.maxYmm) &&
    rectangle.minXmm < rectangle.maxXmm &&
    rectangle.minYmm < rectangle.maxYmm
  );
}

function validPlacement(value: unknown): value is MediaPlacement {
  if (typeof value !== 'object' || value === null) return false;
  const placement = value as Partial<MediaPlacement>;
  return (
    exactKeys(value, [
      'mediaTypeCode',
      'paperWidthMm',
      'paperHeightMm',
      'orientation',
      'originXmm',
      'originYmm',
      'rotationDegrees',
      'printableMarginMm',
      'clampForbiddenZones',
      'isVerified',
    ]) &&
    typeof placement.mediaTypeCode === 'string' &&
    /^[A-Z0-9_]{1,64}$/.test(placement.mediaTypeCode) &&
    positive(placement.paperWidthMm) &&
    positive(placement.paperHeightMm) &&
    (placement.orientation === 'PORTRAIT' ||
      placement.orientation === 'LANDSCAPE') &&
    finite(placement.originXmm) &&
    finite(placement.originYmm) &&
    [0, 90, 180, 270].includes(placement.rotationDegrees ?? -1) &&
    finite(placement.printableMarginMm) &&
    placement.printableMarginMm >= 0 &&
    Array.isArray(placement.clampForbiddenZones) &&
    placement.clampForbiddenZones.every((zone) => validRectangle(zone)) &&
    typeof placement.isVerified === 'boolean'
  );
}

export function parsePlotterProfileConfiguration(
  value: unknown,
): PlotterProfileConfiguration {
  if (typeof value !== 'object' || value === null) {
    throw new Error('INVALID_PLOTTER_PROFILE');
  }
  const profile = value as Partial<PlotterProfileConfiguration>;
  const workspace = profile.workspace;
  const pen = profile.penControl;
  const feeds = profile.feeds;
  const limits = profile.axisLimits;
  const gcode = profile.gcode;
  if (
    !exactKeys(value, [
      'schemaVersion',
      'units',
      'positioningMode',
      'workspace',
      'axisDirections',
      'originDescription',
      'homingPolicy',
      'softLimitsEnabled',
      'forbiddenZones',
      'penControl',
      'feeds',
      'axisLimits',
      'accelerationSnapshot',
      'stepsPerMmSnapshot',
      'travelLimitsSnapshot',
      'calibration',
      'gcode',
      'supportedMediaPlacements',
    ]) ||
    profile.schemaVersion !== 1 ||
    profile.units !== 'MM' ||
    profile.positioningMode !== 'ABSOLUTE' ||
    workspace === undefined ||
    !validRectangle(workspace, true) ||
    !finite(workspace.minZmm) ||
    !finite(workspace.maxZmm) ||
    workspace.minZmm >= workspace.maxZmm ||
    profile.axisDirections === undefined ||
    !exactKeys(profile.axisDirections, ['x', 'y', 'z']) ||
    ![1, -1].includes(profile.axisDirections.x) ||
    ![1, -1].includes(profile.axisDirections.y) ||
    ![1, -1].includes(profile.axisDirections.z) ||
    typeof profile.originDescription !== 'string' ||
    profile.originDescription.trim().length === 0 ||
    profile.originDescription.length > 500 ||
    (profile.homingPolicy !== 'MANUAL' &&
      profile.homingPolicy !== 'BEFORE_RUN') ||
    typeof profile.softLimitsEnabled !== 'boolean' ||
    !Array.isArray(profile.forbiddenZones) ||
    !profile.forbiddenZones.every((zone) => validRectangle(zone)) ||
    pen === undefined ||
    !exactKeys(pen, [
      'mode',
      'upPositionMm',
      'downPositionMm',
      'feedMmPerMinute',
    ]) ||
    pen.mode !== 'Z_AXIS' ||
    !finite(pen.upPositionMm) ||
    !finite(pen.downPositionMm) ||
    pen.upPositionMm < workspace.minZmm ||
    pen.upPositionMm > workspace.maxZmm ||
    pen.downPositionMm < workspace.minZmm ||
    pen.downPositionMm > workspace.maxZmm ||
    pen.upPositionMm === pen.downPositionMm ||
    !positive(pen.feedMmPerMinute) ||
    feeds === undefined ||
    !exactKeys(feeds, ['rapidMmPerMinute', 'drawMmPerMinute']) ||
    !positive(feeds.rapidMmPerMinute) ||
    !positive(feeds.drawMmPerMinute) ||
    limits === undefined ||
    !exactKeys(limits, [
      'maxXFeedMmPerMinute',
      'maxYFeedMmPerMinute',
      'maxZFeedMmPerMinute',
    ]) ||
    !positive(limits.maxXFeedMmPerMinute) ||
    !positive(limits.maxYFeedMmPerMinute) ||
    !positive(limits.maxZFeedMmPerMinute) ||
    feeds.rapidMmPerMinute >
      Math.min(limits.maxXFeedMmPerMinute, limits.maxYFeedMmPerMinute) ||
    feeds.drawMmPerMinute >
      Math.min(limits.maxXFeedMmPerMinute, limits.maxYFeedMmPerMinute) ||
    pen.feedMmPerMinute > limits.maxZFeedMmPerMinute ||
    profile.accelerationSnapshot === undefined ||
    !exactKeys(profile.accelerationSnapshot, ['x', 'y', 'z']) ||
    !positive(profile.accelerationSnapshot.x) ||
    !positive(profile.accelerationSnapshot.y) ||
    !positive(profile.accelerationSnapshot.z) ||
    profile.stepsPerMmSnapshot === undefined ||
    !exactKeys(profile.stepsPerMmSnapshot, ['x', 'y', 'z']) ||
    !positive(profile.stepsPerMmSnapshot.x) ||
    !positive(profile.stepsPerMmSnapshot.y) ||
    !positive(profile.stepsPerMmSnapshot.z) ||
    profile.travelLimitsSnapshot === undefined ||
    !exactKeys(profile.travelLimitsSnapshot, ['x', 'y', 'z']) ||
    !positive(profile.travelLimitsSnapshot.x) ||
    !positive(profile.travelLimitsSnapshot.y) ||
    !positive(profile.travelLimitsSnapshot.z) ||
    workspace.maxXmm - workspace.minXmm > profile.travelLimitsSnapshot.x ||
    workspace.maxYmm - workspace.minYmm > profile.travelLimitsSnapshot.y ||
    workspace.maxZmm - workspace.minZmm > profile.travelLimitsSnapshot.z ||
    profile.calibration === undefined ||
    !exactKeys(profile.calibration, [
      'measuredAt',
      'penTransitionSeconds',
      'toolChangeSeconds',
      'pageChangeSeconds',
      'safetyOverheadPercent',
    ]) ||
    !Number.isFinite(Date.parse(profile.calibration.measuredAt)) ||
    !positive(profile.calibration.penTransitionSeconds) ||
    !positive(profile.calibration.toolChangeSeconds) ||
    !positive(profile.calibration.pageChangeSeconds) ||
    !finite(profile.calibration.safetyOverheadPercent) ||
    profile.calibration.safetyOverheadPercent < 0 ||
    profile.calibration.safetyOverheadPercent > 100 ||
    gcode === undefined ||
    !exactKeys(gcode, [
      'dialect',
      'decimalPlaces',
      'allowedCommands',
      'startupSequence',
      'shutdownSequence',
    ]) ||
    gcode.dialect !== 'GRBL_1_1' ||
    !Number.isInteger(gcode.decimalPlaces) ||
    gcode.decimalPlaces < 0 ||
    gcode.decimalPlaces > 6 ||
    !Array.isArray(gcode.allowedCommands) ||
    gcode.allowedCommands.length === 0 ||
    new Set(gcode.allowedCommands).size !== gcode.allowedCommands.length ||
    gcode.allowedCommands.some((command) => !SAFE_COMMANDS.has(command)) ||
    !gcode.allowedCommands.includes('G0') ||
    !gcode.allowedCommands.includes('G1') ||
    !gcode.allowedCommands.includes('G21') ||
    !gcode.allowedCommands.includes('G90') ||
    !Array.isArray(gcode.startupSequence) ||
    gcode.startupSequence.join('|') !== 'G21|G90' ||
    !Array.isArray(gcode.shutdownSequence) ||
    gcode.shutdownSequence.length !== 0 ||
    !Array.isArray(profile.supportedMediaPlacements) ||
    profile.supportedMediaPlacements.length === 0 ||
    !profile.supportedMediaPlacements.every(validPlacement)
  ) {
    throw new Error('INVALID_PLOTTER_PROFILE');
  }
  const mediaCodes = profile.supportedMediaPlacements.map(
    (placement) => placement.mediaTypeCode,
  );
  if (new Set(mediaCodes).size !== mediaCodes.length) {
    throw new Error('DUPLICATE_MEDIA_PLACEMENT');
  }
  const withinWorkspace = (rectangle: RectangleMm) =>
    rectangle.minXmm >= profile.workspace!.minXmm &&
    rectangle.maxXmm <= profile.workspace!.maxXmm &&
    rectangle.minYmm >= profile.workspace!.minYmm &&
    rectangle.maxYmm <= profile.workspace!.maxYmm;
  if (!profile.forbiddenZones.every(withinWorkspace)) {
    throw new Error('INVALID_PLOTTER_PROFILE');
  }
  for (const placement of profile.supportedMediaPlacements) {
    const placedWidth =
      placement.rotationDegrees === 90 || placement.rotationDegrees === 270
        ? placement.paperHeightMm
        : placement.paperWidthMm;
    const placedHeight =
      placement.rotationDegrees === 90 || placement.rotationDegrees === 270
        ? placement.paperWidthMm
        : placement.paperHeightMm;
    if (
      placement.printableMarginMm * 2 >= Math.min(placedWidth, placedHeight) ||
      !withinWorkspace({
        minXmm: placement.originXmm,
        maxXmm: placement.originXmm + placedWidth,
        minYmm: placement.originYmm,
        maxYmm: placement.originYmm + placedHeight,
      }) ||
      !placement.clampForbiddenZones.every(withinWorkspace)
    ) {
      throw new Error('INVALID_PLOTTER_PROFILE');
    }
  }
  return profile as PlotterProfileConfiguration;
}

export function plotterProfileChecksum(
  configuration: PlotterProfileConfiguration,
): string {
  return sha256(stableJson(configuration));
}
