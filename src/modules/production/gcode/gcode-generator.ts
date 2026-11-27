import { Injectable } from '@nestjs/common';
import type { ToolpathCommand } from '../../compiler/compilation.types.js';
import type { Point } from '../../compiler/compilation.types.js';
import type { PlotterProfileConfiguration } from '../production.types.js';
import { penStroke } from './pen-dynamics.js';

export const GCODE_GENERATOR_VERSION = 'grbl-lines-v3';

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
  ): Buffer {
    const precision = profile.gcode.decimalPlaces;
    const number = (value: number) => formatNumber(value, precision);
    const lines: string[] = [...profile.gcode.startupSequence];
    let penDown = false;
    const dynamics = profile.penControl.dynamics;
    const penFeed = number(profile.penControl.feedMmPerMinute);
    const drawFeed = number(profile.feeds.drawMmPerMinute);
    // with pen dynamics a stroke is written whole once its pen goes up
    let stroke: Point[] | null = null;
    let strokeStart: Point | null = null;
    lines.push(
      `G1 Z${number(profile.penControl.upPositionMm)} F${number(profile.penControl.feedMmPerMinute)}`,
    );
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
          if (penDown) throw new Error('INVALID_TOOLPATH_STATE');
          if (dynamics === undefined) {
            lines.push(
              `G1 Z${number(profile.penControl.downPositionMm)} F${penFeed}`,
            );
          } else {
            if (strokeStart === null) throw new Error('INVALID_TOOLPATH_STATE');
            stroke = [strokeStart];
          }
          penDown = true;
          break;
        case 'MOVE_DRAW':
          if (!penDown) throw new Error('INVALID_TOOLPATH_STATE');
          if (stroke !== null) stroke.push(command.point);
          else
            lines.push(
              `G1 X${number(command.point.xMm)} Y${number(command.point.yMm)} F${drawFeed}`,
            );
          strokeStart = command.point;
          break;
        case 'PEN_UP':
          if (!penDown) throw new Error('INVALID_TOOLPATH_STATE');
          if (dynamics !== undefined && stroke !== null) {
            const path = penStroke(
              stroke,
              dynamics,
              profile.penControl.downPositionMm,
              profile.axisDirections.y,
            );
            lines.push(`G1 Z${number(path[0]!.zMm)} F${penFeed}`);
            for (const point of path.slice(1))
              lines.push(
                `G1 X${number(point.xMm)} Y${number(point.yMm)} Z${number(point.zMm)} F${drawFeed}`,
              );
            stroke = null;
          }
          lines.push(`G1 Z${number(profile.penControl.upPositionMm)} F${penFeed}`);
          penDown = false;
          break;
      }
    }
    if (penDown) throw new Error('INVALID_TOOLPATH_STATE');
    lines.push(`G1 Z${number(profile.penControl.upPositionMm)} F${penFeed}`);
    return Buffer.from(`${lines.join('\n')}\n`, 'ascii');
  }
}

export { formatNumber };
