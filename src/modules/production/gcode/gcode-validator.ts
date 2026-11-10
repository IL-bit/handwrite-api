import { Injectable } from '@nestjs/common';
import type { Point } from '../../compiler/compilation.types.js';
import type {
  MediaPlacement,
  PlotterProfileConfiguration,
} from '../production.types.js';
import { WorkspaceValidator } from '../workspace-validator.js';
import { GCodeParser } from './gcode-parser.js';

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
      if (command.z !== undefined) {
        if (command.x !== undefined || command.y !== undefined) {
          throw new Error('UNSUPPORTED_GCODE_COMMAND');
        }
        if (
          command.feed === undefined ||
          !sameNumber(
            command.feed,
            profile.penControl.feedMmPerMinute,
            profile.gcode.decimalPlaces,
          ) ||
          command.feed > profile.axisLimits.maxZFeedMmPerMinute
        ) {
          throw new Error('GCODE_FEED_OUT_OF_RANGE');
        }
        if (
          Math.abs(command.z - profile.penControl.downPositionMm) <=
          POSITION_TOLERANCE_MM
        ) {
          if (penDown || current === null) throw new Error('INVALID_PEN_STATE');
          penDown = true;
          activeStroke = [current];
        } else if (
          Math.abs(command.z - profile.penControl.upPositionMm) <=
          POSITION_TOLERANCE_MM
        ) {
          if (penDown && activeStroke !== null) {
            actualDrawPoints.push(activeStroke);
          }
          penDown = false;
          activeStroke = null;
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
          !sameNumber(
            command.feed,
            profile.feeds.drawMmPerMinute,
            profile.gcode.decimalPlaces,
          )
        ) {
          throw new Error('INVALID_DRAW_MOVE');
        }
        activeStroke?.push(next);
      }
      current = next;
    }
    if (penDown) throw new Error('FINAL_PEN_NOT_UP');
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
