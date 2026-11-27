import type { ToolpathCommand } from '../../compiler/compilation.types.js';
import { createTestPlotterProfile } from '../../../../test/fixtures/plotter-profile.js';
import { WorkspaceValidator } from '../workspace-validator.js';
import { GCodeGenerator, formatNumber } from './gcode-generator.js';
import { GCodeParser } from './gcode-parser.js';
import { GCodeValidator } from './gcode-validator.js';
import { penStroke } from './pen-dynamics.js';
import { parsePlotterProfileConfiguration } from '../plotter-profile.validation.js';

describe('production G-code', () => {
  const profile = createTestPlotterProfile();
  const placement = profile.supportedMediaPlacements[0]!;
  const commands: ToolpathCommand[] = [
    {
      kind: 'MOVE_RAPID',
      pageNumber: 1,
      toolId: 'blue',
      point: { xMm: 10, yMm: 20 },
    },
    { kind: 'PEN_DOWN', pageNumber: 1, toolId: 'blue' },
    {
      kind: 'MOVE_DRAW',
      pageNumber: 1,
      toolId: 'blue',
      sourceId: 'stroke-1',
      point: { xMm: 30.125, yMm: 40.5 },
    },
    { kind: 'PEN_UP', pageNumber: 1, toolId: 'blue' },
  ];
  const generator = new GCodeGenerator();
  const parser = new GCodeParser();
  const validator = new GCodeValidator(parser, new WorkspaceValidator());

  it('generates deterministic golden GRBL lines and round-trips geometry', () => {
    const body = generator.generate(commands, profile);
    expect(body.toString('ascii')).toBe(
      [
        'G21',
        'G90',
        'G1 Z5 F120',
        'G0 X10 Y20',
        'G1 Z1 F120',
        'G1 X30.125 Y40.5 F600',
        'G1 Z5 F120',
        'G1 Z5 F120',
        '',
      ].join('\n'),
    );
    expect(generator.generate(commands, profile)).toEqual(body);
    expect(() =>
      validator.validate(
        body,
        profile,
        placement,
        [
          [
            { xMm: 10, yMm: 20 },
            { xMm: 30.125, yMm: 40.5 },
          ],
        ],
        100,
        10_000,
      ),
    ).not.toThrow();
  });

  it('normalizes negative zero and rejects settings, arcs and exponent notation', () => {
    expect(formatNumber(-0.0001, 3)).toBe('0');
    for (const unsafe of ['$100=80\n', 'G2 X1 Y1\n', 'G1 X1e2 Y1\n']) {
      expect(() => parser.parse(Buffer.from(unsafe), 3)).toThrow();
    }
  });

  it('never emits a command outside the profile allowlist', () => {
    const parsed = parser.parse(generator.generate(commands, profile), 3);
    expect(
      parsed.every((command) =>
        profile.gcode.allowedCommands.includes(command.command),
      ),
    ).toBe(true);
  });

  describe('pen dynamics', () => {
    // test profile: pen up Z5, down Z1; y grows down the sheet
    const dynamic = createTestPlotterProfile();
    dynamic.penControl = {
      ...dynamic.penControl,
      dynamics: { touchPositionMm: 3, lightPositionMm: 2, rampMm: 1 },
    };
    const stroke = [
      { xMm: 10, yMm: 20 },
      { xMm: 10, yMm: 30 },
      { xMm: 14, yMm: 22 },
    ];
    const strokeCommands: ToolpathCommand[] = [
      { kind: 'MOVE_RAPID', pageNumber: 1, toolId: 'blue', point: stroke[0]! },
      { kind: 'PEN_DOWN', pageNumber: 1, toolId: 'blue' },
      ...stroke.slice(1).map(
        (point): ToolpathCommand => ({
          kind: 'MOVE_DRAW',
          pageNumber: 1,
          toolId: 'blue',
          sourceId: 'stroke-1',
          point,
        }),
      ),
      { kind: 'PEN_UP', pageNumber: 1, toolId: 'blue' },
    ];

    it('lands and lifts on the move and presses harder going down', () => {
      const path = penStroke(stroke, dynamic.penControl.dynamics!, 1, 1);
      expect(path[0]!.zMm).toBe(3);
      expect(path.at(-1)!.zMm).toBe(3);
      // a point is added where the landing and the lift end
      expect(path.filter((point) => point.inserted)).toHaveLength(2);
      const downstroke = path.find(
        (point) => point.yMm === 30 && !point.inserted,
      )!;
      const upstroke = path.at(-2)!;
      expect(downstroke.zMm).toBeLessThan(upstroke.zMm);
      for (const point of path) {
        expect(point.zMm).toBeGreaterThanOrEqual(1);
        expect(point.zMm).toBeLessThanOrEqual(3);
      }
    });

    it('keeps a short stroke on the paper in its middle', () => {
      const path = penStroke(
        [
          { xMm: 0, yMm: 0 },
          { xMm: 0.3, yMm: 0 },
        ],
        dynamic.penControl.dynamics!,
        1,
        1,
      );
      expect(Math.min(...path.map((point) => point.zMm))).toBeLessThan(2.1);
    });

    it('writes Z with the moves and passes the validator', () => {
      const body = generator.generate(strokeCommands, dynamic);
      const text = body.toString('ascii');
      expect(text).toContain('G1 Z3 F120');
      expect(text).not.toContain('G1 Z1 F120');
      expect(text).toMatch(/G1 X10 Y30 Z\d/);
      expect(() =>
        validator.validate(body, dynamic, placement, [stroke], 100, 10_000),
      ).not.toThrow();
    });

    it('rejects a Z move with XY without dynamics', () => {
      const body = Buffer.from(
        [
          'G21',
          'G90',
          'G1 Z5 F120',
          'G0 X10 Y20',
          'G1 Z1 F120',
          'G1 X11 Y20 Z1 F600',
          'G1 Z5 F120',
          '',
        ].join('\n'),
      );
      expect(() =>
        validator.validate(
          body,
          profile,
          placement,
          [
            [
              { xMm: 10, yMm: 20 },
              { xMm: 11, yMm: 20 },
            ],
          ],
          100,
          10_000,
        ),
      ).toThrow('UNSUPPORTED_GCODE_COMMAND');
    });

    it('rejects pen dynamics outside the pen range', () => {
      expect(() => parsePlotterProfileConfiguration(dynamic)).not.toThrow();
      const wrong = structuredClone(dynamic);
      wrong.penControl.dynamics!.lightPositionMm = 0.5;
      expect(() => parsePlotterProfileConfiguration(wrong)).toThrow();
    });
  });
});
