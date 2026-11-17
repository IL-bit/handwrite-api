/* eslint-disable @typescript-eslint/require-await -- async mocks mirror Prisma */
import { Readable } from 'node:stream';
import { jest } from '@jest/globals';
import { createNegativeYPlotterProfile } from '../../../test/fixtures/plotter-profile.js';
import type { ToolpathCommand } from '../compiler/compilation.types.js';
import { sha256 } from '../compiler/compiler-configuration.js';
import { MemoryStorageAdapter } from '../storage/adapters/memory-storage.adapter.js';
import { GCodeGenerator } from './gcode/gcode-generator.js';
import { GCodeParser } from './gcode/gcode-parser.js';
import { GCodeValidator } from './gcode/gcode-validator.js';
import { plotterProfileChecksum } from './plotter-profile.validation.js';
import {
  pageSizeMatchesPlacement,
  ProductionCompilerService,
  productionArtifactFilename,
} from './production-compiler.service.js';
import { WorkspaceValidator } from './workspace-validator.js';

type AnyMock = jest.Mock<(...args: any[]) => any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** A small "Н"-like glyph near every corner of an A4 page, in sheet coordinates. */
function pageToolpath(): ToolpathCommand[] {
  const commands: ToolpathCommand[] = [
    { kind: 'PAGE_BOUNDARY', pageNumber: 1 },
  ];
  const corners = [
    { xMm: 10, yMm: 10 },
    { xMm: 190, yMm: 10 },
    { xMm: 10, yMm: 280 },
    { xMm: 190, yMm: 280 },
  ];
  corners.forEach((corner, index) => {
    commands.push(
      { kind: 'MOVE_RAPID', pageNumber: 1, toolId: 'tool-blue', point: corner },
      { kind: 'PEN_DOWN', pageNumber: 1, toolId: 'tool-blue' },
      {
        kind: 'MOVE_DRAW',
        pageNumber: 1,
        toolId: 'tool-blue',
        sourceId: `stroke-${index}`,
        point: { xMm: corner.xMm + 5, yMm: corner.yMm + 5 },
      },
      { kind: 'PEN_UP', pageNumber: 1, toolId: 'tool-blue' },
    );
  });
  return commands;
}

describe('PAID → compilation COMPLETED → READY_TO_PRINT with NC (X+ / Y−)', () => {
  it.each([
    ['an exact A4 page', 210, 297],
    // Word stores A4 as 595.3 × 841.9 pt.
    ['a DOCX A4 page in points', 210.00861111121029, 297.00361111125136],
  ])(
    'generates NC whose coordinates stay within X ≥ 0 and Y ≤ 0 for %s',
    async (_label, pageWidthMm, pageHeightMm) => {
      const storage = new MemoryStorageAdapter();
      const configuration = createNegativeYPlotterProfile();
      configuration.supportedMediaPlacements[0]!.mediaTypeCode = 'A4_SHEETS';
      const toolpath = Buffer.from(
        JSON.stringify({ commands: pageToolpath() }),
      );
      const layout = Buffer.from(
        JSON.stringify({
          pages: [
            {
              pageNumber: 1,
              sizeMm: { width: pageWidthMm, height: pageHeightMm },
            },
          ],
        }),
      );
      await storage.put(
        Readable.from(toolpath),
        'c/toolpath.json',
        'application/json',
      );
      await storage.put(
        Readable.from(layout),
        'c/layout.json',
        'application/json',
      );

      const jobStatusUpdate: AnyMock = jest.fn(async () => ({ count: 1 }));
      const createdArtifacts: AnyMock = jest.fn(async () => ({ count: 0 }));
      const orderEvent: AnyMock = jest.fn(async () => ({}));
      const transaction = {
        productionArtifact: { createMany: createdArtifacts },
        productionJob: {
          findUniqueOrThrow: jest.fn(async () => ({ mediaAvailable: true })),
          updateMany: jobStatusUpdate,
        },
        orderEvent: { create: orderEvent },
        adminAuditEvent: { create: jest.fn(async () => ({})) },
      };
      const prisma = {
        productionJob: {
          findUnique: jest.fn(async () => ({
            id: 'job-id',
            orderId: 'order-id',
            kind: 'INITIAL',
            status: 'QUEUED',
            version: 1,
            paymentHold: false,
            reprintPageNumber: null,
            createdAt: new Date('2026-11-17T00:00:00.000Z'),
            order: {
              publicId: 'HW-1001',
              paymentHold: false,
              mediaType: null,
              selectedMediaType: { code: 'A4_SHEETS' },
            },
            artifacts: [],
          })),
          updateMany: jest.fn(async () => ({ count: 1 })),
          findUniqueOrThrow: jest.fn(async () => ({
            id: 'job-id',
            status: 'READY_TO_PRINT',
            artifacts: [],
          })),
        },
        compilation: {
          findFirst: jest.fn(async () => ({
            id: 'compilation-id',
            compilerVersion: 'test',
            statistics: { drawDistanceMm: 30, pageCount: 1 },
            artifacts: [
              {
                kind: 'TOOLPATH',
                storageKey: 'c/toolpath.json',
                sha256: sha256(toolpath),
                sizeBytes: BigInt(toolpath.length),
              },
              {
                kind: 'PAGE_LAYOUT',
                storageKey: 'c/layout.json',
                sha256: sha256(layout),
                sizeBytes: BigInt(layout.length),
              },
            ],
          })),
        },
        plotterProfile: {
          findUnique: jest.fn(async () => ({
            id: 'profile-id',
            status: 'VERIFIED',
            version: 1,
            plotterCode: 'HW_PLOTTER_1',
            configuration,
            configurationChecksum: plotterProfileChecksum(configuration),
          })),
        },
        tool: {
          findMany: jest.fn(async () => [{ id: 'tool-blue', code: 'BLUE' }]),
        },
        $transaction: jest.fn(async (callback: (tx: unknown) => unknown) =>
          callback(transaction),
        ),
      };
      const workspace = new WorkspaceValidator();
      const service = new ProductionCompilerService(
        prisma as never,
        new GCodeGenerator(),
        new GCodeValidator(new GCodeParser(), workspace),
        workspace,
        {
          get: jest.fn(
            (key: string) =>
              ({
                GCODE_MAX_LINES: 10_000,
                GCODE_MAX_FILE_SIZE_BYTES: 1_000_000,
                GCODE_GENERATION_TIMEOUT_MS: 60_000,
              })[key],
          ),
        } as never,
        storage,
      );

      await service.generate(
        { id: 'admin-id', role: 'ADMIN', isBlocked: false } as never,
        'job-id',
        'compilation-id',
        'profile-id',
      );

      expect(jobStatusUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'READY_TO_PRINT' }),
        }),
      );
      const rows = (
        createdArtifacts.mock.calls[0]?.[0] as {
          data: Array<{
            kind: string;
            storageKey: string;
            pageNumber: number | null;
          }>;
        }
      ).data;
      const nc = rows.filter((row) => row.kind === 'NC');
      expect(nc).toHaveLength(1);
      expect(rows.some((row) => row.kind === 'MANIFEST')).toBe(true);

      const chunks: Buffer[] = [];
      for await (const chunk of await storage.openReadStream(
        nc[0]!.storageKey,
      )) {
        chunks.push(Buffer.from(chunk as Buffer));
      }
      const gcode = Buffer.concat(chunks).toString('ascii');
      const coordinates = [...gcode.matchAll(/X(-?[\d.]+) Y(-?[\d.]+)/g)].map(
        ([, x, y]) => ({ x: Number(x), y: Number(y) }),
      );
      expect(coordinates.length).toBeGreaterThan(0);
      expect(coordinates.every(({ x }) => x >= 0)).toBe(true);
      expect(coordinates.every(({ y }) => y <= 0)).toBe(true);
      // Sheet top-left (10, 10) → machine (15, −10); bottom stroke → Y ≈ −285.
      expect(gcode).toContain('G0 X15 Y-10');
      expect(gcode).toContain('G1 X200 Y-285 F600');

      const manifestRow = rows.find((row) => row.kind === 'MANIFEST')!;
      const manifestChunks: Buffer[] = [];
      for await (const chunk of await storage.openReadStream(
        manifestRow.storageKey,
      )) {
        manifestChunks.push(Buffer.from(chunk as Buffer));
      }
      const manifest = JSON.parse(
        Buffer.concat(manifestChunks).toString('utf8'),
      );
      expect(manifest.axisConvention).toEqual({
        axisDirections: { x: 1, y: -1, z: 1 },
        origin: 'SHEET_TOP_LEFT',
        description: 'Оси: X+ / Y−, ноль — верхний левый угол листа',
      });
      expect(manifest.generatorVersion).toBe('grbl-lines-v2');

      expect(
        productionArtifactFilename('HW-1001', {
          kind: 'NC',
          pageNumber: nc[0]!.pageNumber,
          storageKey: nc[0]!.storageKey,
        }),
      ).toBe('HW-1001-p001-01-blue.nc');
      expect(
        productionArtifactFilename('HW-1001', {
          kind: 'MANIFEST',
          pageNumber: null,
          storageKey: manifestRow.storageKey,
        }),
      ).toBe('HW-1001-manifest.json');
    },
  );
});

describe('pageSizeMatchesPlacement', () => {
  const a4 = { paperWidthMm: 210, paperHeightMm: 297 };

  it('accepts unit-rounding differences of a DOCX A4 page', () => {
    expect(
      pageSizeMatchesPlacement(
        { widthMm: 210.00861111121029, heightMm: 297.00361111125136 },
        a4,
      ),
    ).toBe(true);
  });

  it('rejects a different format or orientation', () => {
    expect(pageSizeMatchesPlacement({ widthMm: 148, heightMm: 210 }, a4)).toBe(
      false,
    );
    expect(pageSizeMatchesPlacement({ widthMm: 297, heightMm: 210 }, a4)).toBe(
      false,
    );
    expect(
      pageSizeMatchesPlacement({ widthMm: 211.5, heightMm: 297 }, a4),
    ).toBe(false);
  });
});
