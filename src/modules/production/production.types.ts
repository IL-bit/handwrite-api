import type { Point, ToolpathCommand } from '../compiler/compilation.types.js';

export interface RectangleMm {
  minXmm: number;
  maxXmm: number;
  minYmm: number;
  maxYmm: number;
}

export interface MediaPlacement {
  mediaTypeCode: string;
  paperWidthMm: number;
  paperHeightMm: number;
  orientation: 'PORTRAIT' | 'LANDSCAPE';
  originXmm: number;
  originYmm: number;
  rotationDegrees: 0 | 90 | 180 | 270;
  printableMarginMm: number;
  clampForbiddenZones: RectangleMm[];
  isVerified: boolean;
}

/**
 * How the pen moves like a hand (see `gcode/pen-dynamics.ts`). Z positions
 * are machine coordinates between `upPositionMm` and `downPositionMm`.
 */
export interface PenDynamics {
  /** Height the pen lands at and leaves from (just above the paper). */
  touchPositionMm: number;
  /** Depth on strokes going up the sheet (lighter than `downPositionMm`). */
  lightPositionMm: number;
  /** Length of the landing and the lift along the stroke (mm). */
  rampMm: number;
}

export interface PlotterProfileConfiguration {
  schemaVersion: 1;
  units: 'MM';
  positioningMode: 'ABSOLUTE';
  workspace: RectangleMm & { minZmm: number; maxZmm: number };
  axisDirections: { x: 1 | -1; y: 1 | -1; z: 1 | -1 };
  originDescription: string;
  homingPolicy: 'MANUAL' | 'BEFORE_RUN';
  softLimitsEnabled: boolean;
  forbiddenZones: RectangleMm[];
  penControl: {
    mode: 'Z_AXIS';
    upPositionMm: number;
    downPositionMm: number;
    feedMmPerMinute: number;
    /** Pressure and landing on the move; absent = straight plunges. */
    dynamics?: PenDynamics;
  };
  feeds: {
    rapidMmPerMinute: number;
    drawMmPerMinute: number;
    /**
     * Both set: the draw feed changes with the stroke like a hand's speed
     * (`gcode/feed-dynamics.ts`) within these bounds; absent: one feed.
     */
    drawMinMmPerMinute?: number;
    drawMaxMmPerMinute?: number;
  };
  axisLimits: {
    maxXFeedMmPerMinute: number;
    maxYFeedMmPerMinute: number;
    maxZFeedMmPerMinute: number;
  };
  accelerationSnapshot: { x: number; y: number; z: number };
  stepsPerMmSnapshot: { x: number; y: number; z: number };
  travelLimitsSnapshot: { x: number; y: number; z: number };
  calibration: {
    measuredAt: string;
    penTransitionSeconds: number;
    toolChangeSeconds: number;
    pageChangeSeconds: number;
    safetyOverheadPercent: number;
  };
  gcode: {
    dialect: 'GRBL_1_1';
    decimalPlaces: number;
    allowedCommands: Array<'G0' | 'G1' | 'G21' | 'G90'>;
    startupSequence: Array<'G21' | 'G90'>;
    shutdownSequence: Array<'G0' | 'G1'>;
  };
  supportedMediaPlacements: MediaPlacement[];
}

export interface MachineToolpathLayer {
  pageNumber: number;
  toolId: string;
  commands: ToolpathCommand[];
  expectedDrawPoints: Point[][];
}

export interface QueueCandidate {
  id: string;
  publicId: string;
  manualRank: number | null;
  requestedDeadline: Date | null;
  serviceClass: 'STANDARD' | 'EXPRESS';
  estimatedDurationSeconds: number | null;
  queuedAt: Date;
}

export interface OperatorChecklist {
  profileVerified: boolean;
  mediaSecured: boolean;
  clampsClear: boolean;
  originAndHomingChecked: boolean;
  correctToolInstalled: boolean;
  penRaised: boolean;
  previewChecked: boolean;
  checksumChecked: boolean;
  emergencyStopAvailable: boolean;
}
