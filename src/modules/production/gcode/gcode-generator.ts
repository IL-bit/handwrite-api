import { Injectable } from '@nestjs/common';
import type {
  Point,
  ToolpathCommand,
} from '../../compiler/compilation.types.js';
import type { PlotterProfileConfiguration } from '../production.types.js';
import { strokeFeeds } from './feed-dynamics.js';
import { penStroke } from './pen-dynamics.js';

export const GCODE_GENERATOR_VERSION = 'grbl-lines-v4';

function formatNumber(value: number, decimalPlaces: number): string {
  if (!Number.isFinite(value)) throw new Error('INVALID_GCODE_NUMBER');
  const rounded = Number(value.toFixed(decimalPlaces));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

@Injectable()
export class GCodeGenerator {
  generate(
    commands: ToolpathCommand[],
    profile: PlotterProfileConfiguration,
    home?: Point,
  ): Buffer {
    const precision = profile.gcode.decimalPlaces;
    const number = (value: number) => formatNumber(value, precision);
    const lines: string[] = [...profile.gcode.startupSequence];
    let penDown = false;
    const dynamics = profile.penControl.dynamics;
    const penFeed = number(profile.penControl.feedMmPerMinute);
    const { drawMmPerMinute, drawMinMmPerMinute, drawMaxMmPerMinute } =
      profile.feeds;
    // one feed, or a feed per segment from the shape of the stroke
    const feedsFor = (points: readonly Point[]): number[] =>
      drawMinMmPerMinute === undefined || drawMaxMmPerMinute === undefined
        ? points.map(() => drawMmPerMinute)
        : strokeFeeds(
            points,
            drawMmPerMinute,
            drawMinMmPerMinute,
            drawMaxMmPerMinute,
          );
    // a stroke is written whole once its pen goes up
    let stroke: Point[] | null = null;
    let strokeStart: Point | null = null;
    lines.push(`G1 Z${number(profile.penControl.upPositionMm)} F${penFeed}`);
    for (const command of commands) {
      switch (command.kind) {
        case 'PAGE_BOUNDARY':
        case 'PAUSE_FOR_TOOL_CHANGE':
          if (penDown) throw new Error('INVALID_TOOLPATH_STATE');
          break;
        case 'MOVE_RAPID':
          if (penDown) throw new Error('INVALID_TOOLPATH_STATE');
          lines.push(
            `G0 X${number(command.point.xMm)} Y${number(command.point.yMm)}`,
          );
          strokeStart = command.point;
          break;
        case 'PEN_DOWN':
          if (penDown || strokeStart === null)
            throw new Error('INVALID_TOOLPATH_STATE');
          stroke = [strokeStart];
          penDown = true;
          break;
        case 'MOVE_DRAW':
          if (!penDown || stroke === null)
            throw new Error('INVALID_TOOLPATH_STATE');
          stroke.push(command.point);
          strokeStart = command.point;
          break;
        case 'PEN_UP':
          if (!penDown || stroke === null)
            throw new Error('INVALID_TOOLPATH_STATE');
          if (dynamics === undefined) {
            lines.push(
              `G1 Z${number(profile.penControl.downPositionMm)} F${penFeed}`,
            );
            const feeds = feedsFor(stroke);
            for (const [index, point] of stroke.entries()) {
              if (index === 0) continue;
              lines.push(
                `G1 X${number(point.xMm)} Y${number(point.yMm)} F${number(feeds[index]!)}`,
              );
            }
          } else {
            const path = penStroke(
              stroke,
              dynamics,
              profile.penControl.downPositionMm,
              profile.axisDirections.y,
            );
            const feeds = feedsFor(path);
            lines.push(`G1 Z${number(path[0]!.zMm)} F${penFeed}`);
            for (const [index, point] of path.entries()) {
              if (index === 0) continue;
              lines.push(
                `G1 X${number(point.xMm)} Y${number(point.yMm)} Z${number(point.zMm)} F${number(feeds[index]!)}`,
              );
            }
          }
          stroke = null;
          lines.push(
            `G1 Z${number(profile.penControl.upPositionMm)} F${penFeed}`,
          );
          penDown = false;
          break;
      }
    }
    if (penDown) throw new Error('INVALID_TOOLPATH_STATE');
    lines.push(`G1 Z${number(profile.penControl.upPositionMm)} F${penFeed}`);
    // the job ends with the pen up, back home, ready for the next sheet
    if (home !== undefined)
      lines.push(`G0 X${number(home.xMm)} Y${number(home.yMm)}`);
    return Buffer.from(`${lines.join('\n')}\n`, 'ascii');
  }
}

export { formatNumber };
