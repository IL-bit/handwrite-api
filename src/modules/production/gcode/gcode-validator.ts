import { Injectable } from '@nestjs/common';
import type { Point } from '../../compiler/compilation.types.js';
import type {
  MediaPlacement,
  PlotterProfileConfiguration,
} from '../production.types.js';
import { WorkspaceValidator } from '../workspace-validator.js';
import { GCodeParser } from './gcode-parser.js';
import { between } from './pen-dynamics.js';

const POSITION_TOLERANCE_MM = 0.001;

function sameNumber(
  left: number,
  right: number,
  decimalPlaces: number,
): boolean {
  return Math.abs(left - right) <= 10 ** -decimalPlaces;
}

function samePoint(left: Point, right: Point): boolean {
  return (
    Math.abs(left.xMm - right.xMm) <= POSITION_TOLERANCE_MM &&
    Math.abs(left.yMm - right.yMm) <= POSITION_TOLERANCE_MM
  );
}

/** Distance from `point` to the segment `a`–`b`. */
function segmentDistance(point: Point, a: Point, b: Point): number {
  const dx = b.xMm - a.xMm;
  const dy = b.yMm - a.yMm;
  const lengthSquared = dx * dx + dy * dy;
  const t =
    lengthSquared === 0
      ? 0
      : Math.max(
          0,
          Math.min(
            1,
            ((point.xMm - a.xMm) * dx + (point.yMm - a.yMm) * dy) /
              lengthSquared,
          ),
        );
  return Math.hypot(point.xMm - (a.xMm + dx * t), point.yMm - (a.yMm + dy * t));
}

/**
 * `actual` without the points that are not in `expected` but lie on the
 * expected segment they fall in. Anything else is left for the round-trip
 * check to reject.
 */
function withoutPointsOn(actual: Point[], expected: Point[]): Point[] {
  const kept: Point[] = [];
  let next = 0;
  for (const point of actual) {
    const target = expected[next];
    if (target !== undefined && samePoint(point, target)) {
      kept.push(point);
      next += 1;
      continue;
    }
    const before = expected[next - 1];
    if (
      before !== undefined &&
      target !== undefined &&
      segmentDistance(point, before, target) <= POSITION_TOLERANCE_MM * 2
    )
      continue;
    kept.push(point);
  }
  return kept;
}

@Injectable()
export class GCodeValidator {
  constructor(
    private readonly parser: GCodeParser,
    private readonly workspace: WorkspaceValidator,
  ) {}

  validate(
    body: Buffer,
    profile: PlotterProfileConfiguration,
    placement: MediaPlacement,
    expectedDrawPoints: Point[][],
    maximumLines: number,
    maximumBytes: number,
  ): void {
    if (body.length > maximumBytes) throw new Error('GCODE_SIZE_LIMIT');
    const commands = this.parser.parse(body, profile.gcode.decimalPlaces);
    if (commands.length > maximumLines) throw new Error('GCODE_LINE_LIMIT');
    let millimeters = false;
    let absolute = false;
    let penDown = false;
    let current: Point | null = null;
    const actualDrawPoints: Point[][] = [];
    let activeStroke: Point[] | null = null;
    const pen = profile.penControl;
    const { drawMmPerMinute, drawMinMmPerMinute, drawMaxMmPerMinute } =
      profile.feeds;
    const step = 10 ** -profile.gcode.decimalPlaces;
    // one draw feed, or any feed within the profile's bounds
    const drawFeedAllowed = (feed: number) =>
      drawMinMmPerMinute === undefined || drawMaxMmPerMinute === undefined
        ? sameNumber(feed, drawMmPerMinute, profile.gcode.decimalPlaces)
        : feed >= drawMinMmPerMinute - step &&
          feed <= drawMaxMmPerMinute + step;
    const dynamics = pen.dynamics;
    // depths at which the pen writes: one with plain plunges, a range with
    // pen dynamics (from the landing height to full pressure)
    const contactFrom = dynamics?.touchPositionMm ?? pen.downPositionMm;
    const inContact = (z: number) =>
      between(z, contactFrom, pen.downPositionMm) ||
      Math.abs(z - contactFrom) <= POSITION_TOLERANCE_MM ||
      Math.abs(z - pen.downPositionMm) <= POSITION_TOLERANCE_MM;
    for (const command of commands) {
      if (!profile.gcode.allowedCommands.includes(command.command)) {
        throw new Error('UNSUPPORTED_GCODE_COMMAND');
      }
      if (command.command === 'G21') {
        millimeters = true;
        continue;
      }
      if (command.command === 'G90') {
        absolute = true;
        continue;
      }
      if (!millimeters || !absolute) throw new Error('GCODE_MODE_NOT_SET');
      if (
        command.z !== undefined &&
        (command.x !== undefined || command.y !== undefined)
      ) {
        // a draw move that also changes the pressure (pen dynamics only)
        if (
          dynamics === undefined ||
          command.command !== 'G1' ||
          command.x === undefined ||
          command.y === undefined
        ) {
          throw new Error('UNSUPPORTED_GCODE_COMMAND');
        }
        if (!penDown) throw new Error('INVALID_DRAW_MOVE');
        if (!inContact(command.z)) throw new Error('GCODE_Z_OUT_OF_RANGE');
      } else if (command.z !== undefined) {
        if (
          command.feed === undefined ||
          !sameNumber(
            command.feed,
            pen.feedMmPerMinute,
            profile.gcode.decimalPlaces,
          ) ||
          command.feed > profile.axisLimits.maxZFeedMmPerMinute
        ) {
          throw new Error('GCODE_FEED_OUT_OF_RANGE');
        }
        if (Math.abs(command.z - pen.upPositionMm) <= POSITION_TOLERANCE_MM) {
          if (penDown && activeStroke !== null) {
            actualDrawPoints.push(activeStroke);
          }
          penDown = false;
          activeStroke = null;
        } else if (inContact(command.z)) {
          if (penDown || current === null) throw new Error('INVALID_PEN_STATE');
          penDown = true;
          activeStroke = [current];
        } else {
          throw new Error('GCODE_Z_OUT_OF_RANGE');
        }
        continue;
      }
      if (command.x === undefined || command.y === undefined) {
        throw new Error('GCODE_XY_REQUIRED');
      }
      const next = { xMm: command.x, yMm: command.y };
      this.workspace.validatePath(
        current === null ? [next] : [current, next],
        profile,
        placement,
      );
      if (command.command === 'G0') {
        if (penDown || command.feed !== undefined) {
          throw new Error('INVALID_RAPID_MOVE');
        }
      } else {
        if (
          !penDown ||
          command.feed === undefined ||
          !drawFeedAllowed(command.feed)
        ) {
          throw new Error('INVALID_DRAW_MOVE');
        }
        activeStroke?.push(next);
      }
      current = next;
    }
    if (penDown) throw new Error('FINAL_PEN_NOT_UP');
    if (dynamics !== undefined) {
      // pen dynamics add points where a landing or a lift ends; they lie on
      // a segment of the stroke, so the line on the paper is unchanged
      actualDrawPoints.forEach((stroke, strokeIndex) => {
        const expected = expectedDrawPoints[strokeIndex];
        if (expected !== undefined)
          actualDrawPoints[strokeIndex] = withoutPointsOn(stroke, expected);
      });
    }
    if (
      actualDrawPoints.length !== expectedDrawPoints.length ||
      actualDrawPoints.some(
        (stroke, strokeIndex) =>
          stroke.length !== expectedDrawPoints[strokeIndex]?.length ||
          stroke.some(
            (point, pointIndex) =>
              !samePoint(
                point,
                expectedDrawPoints[strokeIndex]?.[pointIndex] ?? {
                  xMm: Number.NaN,
                  yMm: Number.NaN,
                },
              ),
          ),
      )
    ) {
      throw new Error('GCODE_ROUND_TRIP_MISMATCH');
    }
  }
}
