import type { ToolpathCommand } from '../../compiler/compilation.types.js';
import { createTestPlotterProfile } from '../../../../test/fixtures/plotter-profile.js';
import { WorkspaceValidator } from '../workspace-validator.js';
import { GCodeGenerator, formatNumber } from './gcode-generator.js';
import { GCodeParser } from './gcode-parser.js';
import { GCodeValidator } from './gcode-validator.js';
import { penStroke } from './pen-dynamics.js';
import { strokeFeeds } from './feed-dynamics.js';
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
      ...stroke.slice(1).map((point): ToolpathCommand => ({
        kind: 'MOVE_DRAW',
        pageNumber: 1,
        toolId: 'blue',
        sourceId: 'stroke-1',
        point,
      })),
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

    it('presses a dot at full depth from end to end', () => {
      const path = penStroke(
        [
          { xMm: 0, yMm: 0 },
          { xMm: 0.15, yMm: 0 },
        ],
        dynamic.penControl.dynamics!,
        1,
        1,
      );
      expect(path.map((point) => point.zMm)).toEqual([1, 1]);
    });

    it('writes a dot and passes the validator', () => {
      const dot = [
        { xMm: 10, yMm: 20 },
        { xMm: 10.15, yMm: 20 },
      ];
      const body = generator.generate(
        [
          { kind: 'MOVE_RAPID', pageNumber: 1, toolId: 'blue', point: dot[0]! },
          { kind: 'PEN_DOWN', pageNumber: 1, toolId: 'blue' },
          {
            kind: 'MOVE_DRAW',
            pageNumber: 1,
            toolId: 'blue',
            sourceId: 'dot',
            point: dot[1]!,
          },
          { kind: 'PEN_UP', pageNumber: 1, toolId: 'blue' },
        ],
        dynamic,
      );
      expect(body.toString('ascii')).toContain('G1 X10.15 Y20 Z1');
      expect(() =>
        validator.validate(body, dynamic, placement, [dot], 100, 10_000),
      ).not.toThrow();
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

  describe('variable feed', () => {
    // test profile: draw feed 600, axes up to well above that
    const variable = createTestPlotterProfile();
    variable.feeds = {
      ...variable.feeds,
      drawMinMmPerMinute: 400,
      drawMaxMmPerMinute: 700,
    };
    // a long straight run, then a sharp corner, then a tight curl
    const stroke = [
      { xMm: 10, yMm: 20 },
      { xMm: 15, yMm: 20 },
      { xMm: 20, yMm: 20 },
      { xMm: 20, yMm: 25 },
      { xMm: 20.3, yMm: 25.2 },
      { xMm: 20.5, yMm: 25.1 },
      { xMm: 20.6, yMm: 24.8 },
    ];
    const strokeCommands: ToolpathCommand[] = [
      { kind: 'MOVE_RAPID', pageNumber: 1, toolId: 'blue', point: stroke[0]! },
      { kind: 'PEN_DOWN', pageNumber: 1, toolId: 'blue' },
      ...stroke.slice(1).map((point): ToolpathCommand => ({
        kind: 'MOVE_DRAW',
        pageNumber: 1,
        toolId: 'blue',
        sourceId: 'stroke-1',
        point,
      })),
      { kind: 'PEN_UP', pageNumber: 1, toolId: 'blue' },
    ];

    it('speeds up on straight runs and slows down in corners and curls', () => {
      const feeds = strokeFeeds(stroke, 600, 400, 700);
      expect(feeds[1]).toBeGreaterThan(600);
      // the segments on both sides of the corner at (20, 20)
      expect(feeds[2]).toBeLessThan(600);
      expect(feeds[3]).toBeLessThan(600);
      expect(feeds.at(-1)).toBeLessThan(600);
      for (const feed of feeds.slice(1)) {
        expect(feed).toBeGreaterThanOrEqual(400);
        expect(feed).toBeLessThanOrEqual(700);
      }
    });

    it('writes the feeds and passes the validator', () => {
      const body = generator.generate(strokeCommands, variable);
      const feeds = new Set(
        parser
          .parse(body, 3)
          .filter(
            (command) => command.x !== undefined && command.command === 'G1',
          )
          .map((command) => command.feed),
      );
      expect(feeds.size).toBeGreaterThan(1);
      expect(() =>
        validator.validate(body, variable, placement, [stroke], 100, 10_000),
      ).not.toThrow();
      expect(() => parsePlotterProfileConfiguration(variable)).not.toThrow();
    });

    it('keeps one feed without bounds and rejects bad bounds', () => {
      const body = generator.generate(strokeCommands, profile);
      expect(
        new Set(
          parser
            .parse(body, 3)
            .filter(
              (command) => command.x !== undefined && command.command === 'G1',
            )
            .map((command) => command.feed),
        ),
      ).toEqual(new Set([600]));
      // a variable-feed file on a one-feed profile is rejected
      expect(() =>
        validator.validate(
          generator.generate(strokeCommands, variable),
          profile,
          placement,
          [stroke],
          100,
          10_000,
        ),
      ).toThrow('INVALID_DRAW_MOVE');
      const wrong = structuredClone(variable);
      wrong.feeds.drawMaxMmPerMinute = 500;
      expect(() => parsePlotterProfileConfiguration(wrong)).toThrow();
      const half = structuredClone(variable);
      delete half.feeds.drawMaxMmPerMinute;
      expect(() => parsePlotterProfileConfiguration(half)).toThrow();
    });
  });
});
