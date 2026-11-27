import { sha256, stableJson } from '../compiler/compiler-configuration.js';
import type {
  MediaPlacement,
  PlotterProfileConfiguration,
  RectangleMm,
} from './production.types.js';
import { placedSize, reachableRectangle } from './workspace-placement.js';

const SAFE_COMMANDS = new Set(['G0', 'G1', 'G21', 'G90']);

/**
 * Validation failure that keeps the stable machine code in `message`
 * (`INVALID_PLOTTER_PROFILE`, `DUPLICATE_MEDIA_PLACEMENT`) and names the first
 * offending field in `field`, e.g. `supportedMediaPlacements[0].originYmm`.
 */
export class PlotterProfileValidationError extends Error {
  constructor(
    readonly field: string,
    code = 'INVALID_PLOTTER_PROFILE',
  ) {
    super(code);
    this.name = 'PlotterProfileValidationError';
  }
}

function fail(field: string, code?: string): never {
  throw new PlotterProfileValidationError(field, code);
}

function ensure(condition: boolean, field: string): void {
  if (!condition) fail(field);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Exact key set: reports the first unknown or the first missing key. */
function requireKeys(value: unknown, expected: string[], path: string): void {
  if (!isObject(value)) fail(path);
  const actual = Object.keys(value);
  const unknown = actual.find((key) => !expected.includes(key));
  if (unknown !== undefined) fail(join(path, unknown));
  const missing = expected.find((key) => !actual.includes(key));
  if (missing !== undefined) fail(join(path, missing));
}

function join(path: string, key: string): string {
  return path.length === 0 ? key : `${path}.${key}`;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function positive(value: unknown): value is number {
  return finite(value) && value > 0;
}

function requireRectangle(value: unknown, path: string, includeZ = false) {
  requireKeys(
    value,
    includeZ
      ? ['minXmm', 'maxXmm', 'minYmm', 'maxYmm', 'minZmm', 'maxZmm']
      : ['minXmm', 'maxXmm', 'minYmm', 'maxYmm'],
    path,
  );
  const rectangle = value as Record<string, unknown>;
  for (const key of ['minXmm', 'maxXmm', 'minYmm', 'maxYmm']) {
    ensure(finite(rectangle[key]), join(path, key));
  }
  ensure(
    (rectangle.minXmm as number) < (rectangle.maxXmm as number),
    join(path, 'maxXmm'),
  );
  ensure(
    (rectangle.minYmm as number) < (rectangle.maxYmm as number),
    join(path, 'maxYmm'),
  );
}

function requirePlacement(value: unknown, path: string): void {
  requireKeys(
    value,
    [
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
    ],
    path,
  );
  const placement = value as Partial<MediaPlacement>;
  ensure(
    typeof placement.mediaTypeCode === 'string' &&
      /^[A-Z0-9_]{1,64}$/.test(placement.mediaTypeCode),
    join(path, 'mediaTypeCode'),
  );
  ensure(positive(placement.paperWidthMm), join(path, 'paperWidthMm'));
  ensure(positive(placement.paperHeightMm), join(path, 'paperHeightMm'));
  ensure(
    placement.orientation === 'PORTRAIT' ||
      placement.orientation === 'LANDSCAPE',
    join(path, 'orientation'),
  );
  ensure(finite(placement.originXmm), join(path, 'originXmm'));
  ensure(finite(placement.originYmm), join(path, 'originYmm'));
  ensure(
    [0, 90, 180, 270].includes(placement.rotationDegrees ?? -1),
    join(path, 'rotationDegrees'),
  );
  ensure(
    finite(placement.printableMarginMm) && placement.printableMarginMm >= 0,
    join(path, 'printableMarginMm'),
  );
  ensure(
    Array.isArray(placement.clampForbiddenZones),
    join(path, 'clampForbiddenZones'),
  );
  placement.clampForbiddenZones!.forEach((zone, index) =>
    requireRectangle(zone, `${join(path, 'clampForbiddenZones')}[${index}]`),
  );
  ensure(typeof placement.isVerified === 'boolean', join(path, 'isVerified'));
}

function requireTriple(value: unknown, path: string): void {
  requireKeys(value, ['x', 'y', 'z'], path);
  const triple = value as Record<string, unknown>;
  for (const key of ['x', 'y', 'z']) {
    ensure(positive(triple[key]), join(path, key));
  }
}

/**
 * Parses an untrusted plotter profile. Workspace, forbidden zones and clamp
 * zones are machine coordinates; for an X+/Y− plotter the workspace is
 * typically `X[0..travelX]`, `Y[−travelY..0]`. Pen Z positions are machine
 * coordinates written as-is (`axisDirections.z` only documents how the
 * firmware interprets them).
 */
export function parsePlotterProfileConfiguration(
  value: unknown,
): PlotterProfileConfiguration {
  requireKeys(
    value,
    [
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
    ],
    '',
  );
  const profile = value as Partial<PlotterProfileConfiguration>;
  ensure(profile.schemaVersion === 1, 'schemaVersion');
  ensure(profile.units === 'MM', 'units');
  ensure(profile.positioningMode === 'ABSOLUTE', 'positioningMode');

  requireRectangle(profile.workspace, 'workspace', true);
  const workspace = profile.workspace!;
  ensure(finite(workspace.minZmm), 'workspace.minZmm');
  ensure(finite(workspace.maxZmm), 'workspace.maxZmm');
  ensure(workspace.minZmm < workspace.maxZmm, 'workspace.maxZmm');

  requireKeys(profile.axisDirections, ['x', 'y', 'z'], 'axisDirections');
  const axes = profile.axisDirections!;
  for (const key of ['x', 'y', 'z'] as const) {
    ensure([1, -1].includes(axes[key]), `axisDirections.${key}`);
  }
  ensure(
    typeof profile.originDescription === 'string' &&
      profile.originDescription.trim().length > 0 &&
      profile.originDescription.length <= 500,
    'originDescription',
  );
  ensure(
    profile.homingPolicy === 'MANUAL' || profile.homingPolicy === 'BEFORE_RUN',
    'homingPolicy',
  );
  ensure(typeof profile.softLimitsEnabled === 'boolean', 'softLimitsEnabled');
  ensure(Array.isArray(profile.forbiddenZones), 'forbiddenZones');
  profile.forbiddenZones!.forEach((zone, index) =>
    requireRectangle(zone, `forbiddenZones[${index}]`),
  );

  requireKeys(
    profile.penControl,
    [
      'mode',
      'upPositionMm',
      'downPositionMm',
      'feedMmPerMinute',
      ...(isObject(profile.penControl) && 'dynamics' in profile.penControl
        ? ['dynamics']
        : []),
    ],
    'penControl',
  );
  const pen = profile.penControl!;
  ensure(pen.mode === 'Z_AXIS', 'penControl.mode');
  ensure(
    finite(pen.upPositionMm) &&
      pen.upPositionMm >= workspace.minZmm &&
      pen.upPositionMm <= workspace.maxZmm,
    'penControl.upPositionMm',
  );
  ensure(
    finite(pen.downPositionMm) &&
      pen.downPositionMm >= workspace.minZmm &&
      pen.downPositionMm <= workspace.maxZmm &&
      pen.downPositionMm !== pen.upPositionMm,
    'penControl.downPositionMm',
  );
  ensure(positive(pen.feedMmPerMinute), 'penControl.feedMmPerMinute');
  if (pen.dynamics !== undefined) {
    requireKeys(
      pen.dynamics,
      ['touchPositionMm', 'lightPositionMm', 'rampMm'],
      'penControl.dynamics',
    );
    const { touchPositionMm, lightPositionMm, rampMm } = pen.dynamics;
    const strictlyBetween = (value: number, a: number, b: number) =>
      value > Math.min(a, b) && value < Math.max(a, b);
    // up → touch → light → down, each one closer to the paper
    ensure(
      finite(touchPositionMm) &&
        strictlyBetween(touchPositionMm, pen.upPositionMm, pen.downPositionMm),
      'penControl.dynamics.touchPositionMm',
    );
    ensure(
      finite(lightPositionMm) &&
        strictlyBetween(lightPositionMm, touchPositionMm, pen.downPositionMm),
      'penControl.dynamics.lightPositionMm',
    );
    ensure(
      finite(rampMm) && rampMm >= 0 && rampMm <= 5,
      'penControl.dynamics.rampMm',
    );
  }

  const variableFeed =
    isObject(profile.feeds) &&
    ('drawMinMmPerMinute' in profile.feeds ||
      'drawMaxMmPerMinute' in profile.feeds);
  requireKeys(
    profile.feeds,
    [
      'rapidMmPerMinute',
      'drawMmPerMinute',
      ...(variableFeed ? ['drawMinMmPerMinute', 'drawMaxMmPerMinute'] : []),
    ],
    'feeds',
  );
  const feeds = profile.feeds!;
  ensure(positive(feeds.rapidMmPerMinute), 'feeds.rapidMmPerMinute');
  ensure(positive(feeds.drawMmPerMinute), 'feeds.drawMmPerMinute');

  requireKeys(
    profile.axisLimits,
    ['maxXFeedMmPerMinute', 'maxYFeedMmPerMinute', 'maxZFeedMmPerMinute'],
    'axisLimits',
  );
  const limits = profile.axisLimits!;
  ensure(
    positive(limits.maxXFeedMmPerMinute),
    'axisLimits.maxXFeedMmPerMinute',
  );
  ensure(
    positive(limits.maxYFeedMmPerMinute),
    'axisLimits.maxYFeedMmPerMinute',
  );
  ensure(
    positive(limits.maxZFeedMmPerMinute),
    'axisLimits.maxZFeedMmPerMinute',
  );
  const maxXyFeed = Math.min(
    limits.maxXFeedMmPerMinute,
    limits.maxYFeedMmPerMinute,
  );
  ensure(feeds.rapidMmPerMinute <= maxXyFeed, 'feeds.rapidMmPerMinute');
  ensure(feeds.drawMmPerMinute <= maxXyFeed, 'feeds.drawMmPerMinute');
  if (variableFeed) {
    ensure(
      positive(feeds.drawMinMmPerMinute) &&
        feeds.drawMinMmPerMinute <= feeds.drawMmPerMinute,
      'feeds.drawMinMmPerMinute',
    );
    ensure(
      positive(feeds.drawMaxMmPerMinute) &&
        feeds.drawMaxMmPerMinute >= feeds.drawMmPerMinute &&
        feeds.drawMaxMmPerMinute <= maxXyFeed,
      'feeds.drawMaxMmPerMinute',
    );
  }
  ensure(
    pen.feedMmPerMinute <= limits.maxZFeedMmPerMinute,
    'penControl.feedMmPerMinute',
  );

  requireTriple(profile.accelerationSnapshot, 'accelerationSnapshot');
  requireTriple(profile.stepsPerMmSnapshot, 'stepsPerMmSnapshot');
  requireTriple(profile.travelLimitsSnapshot, 'travelLimitsSnapshot');
  const travel = profile.travelLimitsSnapshot!;
  ensure(
    workspace.maxXmm - workspace.minXmm <= travel.x,
    'travelLimitsSnapshot.x',
  );
  ensure(
    workspace.maxYmm - workspace.minYmm <= travel.y,
    'travelLimitsSnapshot.y',
  );
  ensure(
    workspace.maxZmm - workspace.minZmm <= travel.z,
    'travelLimitsSnapshot.z',
  );

  requireKeys(
    profile.calibration,
    [
      'measuredAt',
      'penTransitionSeconds',
      'toolChangeSeconds',
      'pageChangeSeconds',
      'safetyOverheadPercent',
    ],
    'calibration',
  );
  const calibration = profile.calibration!;
  ensure(
    typeof calibration.measuredAt === 'string' &&
      Number.isFinite(Date.parse(calibration.measuredAt)),
    'calibration.measuredAt',
  );
  ensure(
    positive(calibration.penTransitionSeconds),
    'calibration.penTransitionSeconds',
  );
  ensure(
    positive(calibration.toolChangeSeconds),
    'calibration.toolChangeSeconds',
  );
  ensure(
    positive(calibration.pageChangeSeconds),
    'calibration.pageChangeSeconds',
  );
  ensure(
    finite(calibration.safetyOverheadPercent) &&
      calibration.safetyOverheadPercent >= 0 &&
      calibration.safetyOverheadPercent <= 100,
    'calibration.safetyOverheadPercent',
  );

  requireKeys(
    profile.gcode,
    [
      'dialect',
      'decimalPlaces',
      'allowedCommands',
      'startupSequence',
      'shutdownSequence',
    ],
    'gcode',
  );
  const gcode = profile.gcode!;
  ensure(gcode.dialect === 'GRBL_1_1', 'gcode.dialect');
  ensure(
    Number.isInteger(gcode.decimalPlaces) &&
      gcode.decimalPlaces >= 0 &&
      gcode.decimalPlaces <= 6,
    'gcode.decimalPlaces',
  );
  ensure(
    Array.isArray(gcode.allowedCommands) &&
      gcode.allowedCommands.length > 0 &&
      new Set(gcode.allowedCommands).size === gcode.allowedCommands.length &&
      gcode.allowedCommands.every((command) => SAFE_COMMANDS.has(command)) &&
      ['G0', 'G1', 'G21', 'G90'].every((command) =>
        gcode.allowedCommands.includes(command as 'G0'),
      ),
    'gcode.allowedCommands',
  );
  ensure(
    Array.isArray(gcode.startupSequence) &&
      gcode.startupSequence.join('|') === 'G21|G90',
    'gcode.startupSequence',
  );
  ensure(
    Array.isArray(gcode.shutdownSequence) &&
      gcode.shutdownSequence.length === 0,
    'gcode.shutdownSequence',
  );

  ensure(
    Array.isArray(profile.supportedMediaPlacements) &&
      profile.supportedMediaPlacements.length > 0,
    'supportedMediaPlacements',
  );
  const placements = profile.supportedMediaPlacements!;
  placements.forEach((placement, index) =>
    requirePlacement(placement, `supportedMediaPlacements[${index}]`),
  );
  const seen = new Set<string>();
  placements.forEach((placement, index) => {
    if (seen.has(placement.mediaTypeCode)) {
      fail(
        `supportedMediaPlacements[${index}].mediaTypeCode`,
        'DUPLICATE_MEDIA_PLACEMENT',
      );
    }
    seen.add(placement.mediaTypeCode);
  });

  const withinWorkspace = (rectangle: RectangleMm) =>
    rectangle.minXmm >= workspace.minXmm &&
    rectangle.maxXmm <= workspace.maxXmm &&
    rectangle.minYmm >= workspace.minYmm &&
    rectangle.maxYmm <= workspace.maxYmm;
  profile.forbiddenZones!.forEach((zone, index) =>
    ensure(withinWorkspace(zone), `forbiddenZones[${index}]`),
  );
  placements.forEach((placement, index) => {
    const path = `supportedMediaPlacements[${index}]`;
    const { widthMm, heightMm } = placedSize(placement);
    ensure(
      placement.printableMarginMm * 2 < Math.min(widthMm, heightMm),
      `${path}.printableMarginMm`,
    );
    // The sheet extends from origin in the direction of the machine axes:
    // with axisDirections.y = -1 the sheet covers [originY − h, originY].
    // It may hang over the workspace edge (an unreachable strip); every pen
    // point is still checked against the workspace during NC generation.
    ensure(
      reachableRectangle(placement, workspace, axes) !== null,
      `${path}.originYmm`,
    );
    placement.clampForbiddenZones.forEach((zone, zoneIndex) =>
      ensure(
        withinWorkspace(zone),
        `${path}.clampForbiddenZones[${zoneIndex}]`,
      ),
    );
  });
  return profile as PlotterProfileConfiguration;
}

export function plotterProfileChecksum(
  configuration: PlotterProfileConfiguration,
): string {
  return sha256(stableJson(configuration));
}
