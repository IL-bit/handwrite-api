import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  CompilationArtifactKind,
  CompilationStatus,
  PlotterProfileStatus,
  ProductionArtifactKind,
  ProductionJobStatus,
  UserRole,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { Point, ToolpathCommand } from '../compiler/compilation.types.js';
import { sha256, stableJson } from '../compiler/compiler-configuration.js';
import {
  decodeToolpathArtifact,
  TOOLPATH_ARTIFACT_SCHEMA_VERSION,
} from '../compiler/toolpath/toolpath-artifact.js';
import { STORAGE_PORT, type StoragePort } from '../storage/storage.port.js';
import {
  parsePlotterProfileConfiguration,
  plotterProfileChecksum,
} from './plotter-profile.validation.js';
import type {
  MachineToolpathLayer,
  MediaPlacement,
  PlotterProfileConfiguration,
  RectangleMm,
} from './production.types.js';
import { mediaFormatOf } from '../document-processing/paper-size.js';
import {
  type AxisDirections,
  POSITIVE_AXES,
  describeAxisConvention,
  findMediaPlacement,
  placePoint,
  reachableRectangle,
} from './workspace-placement.js';
import {
  applyPageShifts,
  computePageShifts,
  type PageShift,
} from './page-fit.js';
import { WorkspaceValidator } from './workspace-validator.js';
import {
  productionErrorCode,
  productionErrorDetail,
} from './production-errors.js';
import {
  GCODE_GENERATOR_VERSION,
  GCodeGenerator,
} from './gcode/gcode-generator.js';
import { GCodeValidator } from './gcode/gcode-validator.js';

interface StoredProductionArtifact {
  id: string;
  body: Buffer;
  kind: 'NC' | 'MANIFEST';
  pageNumber: number | null;
  toolId: string | null;
  storageKey: string;
  sha256: string;
  lineCount: number;
  metadata: Prisma.InputJsonValue;
}

function parseToolpath(value: unknown): ToolpathCommand[] {
  // schema 2 is compact; schema 1 (older compilations) lists every command
  if (
    typeof value === 'object' &&
    value !== null &&
    'schemaVersion' in value &&
    value.schemaVersion === TOOLPATH_ARTIFACT_SCHEMA_VERSION
  ) {
    return decodeToolpathArtifact(value);
  }
  if (
    typeof value !== 'object' ||
    value === null ||
    !('commands' in value) ||
    !Array.isArray(value.commands)
  ) {
    throw new Error('INVALID_TOOLPATH_ARTIFACT');
  }
  const commands = value.commands as ToolpathCommand[];
  for (const command of commands) {
    if (
      typeof command !== 'object' ||
      command === null ||
      !('kind' in command) ||
      ![
        'PAGE_BOUNDARY',
        'PAUSE_FOR_TOOL_CHANGE',
        'MOVE_RAPID',
        'PEN_DOWN',
        'MOVE_DRAW',
        'PEN_UP',
      ].includes(command.kind)
    ) {
      throw new Error('INVALID_TOOLPATH_ARTIFACT');
    }
  }
  return commands;
}

function parsePageSizes(
  value: unknown,
): Map<number, { widthMm: number; heightMm: number }> {
  if (typeof value !== 'object' || value === null) {
    throw new Error('INVALID_PAGE_LAYOUT_ARTIFACT');
  }
  const pages = (value as Record<string, unknown>).pages;
  if (!Array.isArray(pages)) throw new Error('INVALID_PAGE_LAYOUT_ARTIFACT');
  const result = new Map<number, { widthMm: number; heightMm: number }>();
  for (const candidate of pages as unknown[]) {
    if (typeof candidate !== 'object' || candidate === null) {
      throw new Error('INVALID_PAGE_LAYOUT_ARTIFACT');
    }
    const page = candidate as Record<string, unknown>;
    const size = page.sizeMm;
    if (
      typeof page.pageNumber !== 'number' ||
      !Number.isSafeInteger(page.pageNumber) ||
      typeof size !== 'object' ||
      size === null
    ) {
      throw new Error('INVALID_PAGE_LAYOUT_ARTIFACT');
    }
    const dimensions = size as Record<string, unknown>;
    if (
      typeof dimensions.width !== 'number' ||
      typeof dimensions.height !== 'number' ||
      !Number.isFinite(dimensions.width) ||
      !Number.isFinite(dimensions.height)
    ) {
      throw new Error('INVALID_PAGE_LAYOUT_ARTIFACT');
    }
    result.set(page.pageNumber, {
      widthMm: dimensions.width,
      heightMm: dimensions.height,
    });
  }
  return result;
}

function buildExpectedDrawPoints(commands: ToolpathCommand[]): Point[][] {
  const strokes: Point[][] = [];
  let current: Point | null = null;
  let stroke: Point[] | null = null;
  for (const command of commands) {
    if (command.kind === 'MOVE_RAPID') current = command.point;
    if (command.kind === 'PEN_DOWN') {
      if (current === null || stroke !== null)
        throw new Error('INVALID_TOOLPATH_STATE');
      stroke = [current];
    }
    if (command.kind === 'MOVE_DRAW') {
      if (stroke === null) throw new Error('INVALID_TOOLPATH_STATE');
      stroke.push(command.point);
      current = command.point;
    }
    if (command.kind === 'PEN_UP') {
      if (stroke === null) throw new Error('INVALID_TOOLPATH_STATE');
      strokes.push(stroke);
      stroke = null;
    }
  }
  if (stroke !== null) throw new Error('INVALID_TOOLPATH_STATE');
  return strokes;
}

function groupLayers(
  commands: ToolpathCommand[],
  placement: MediaPlacement,
  pageFilter: number | null,
  axes: AxisDirections = POSITIVE_AXES,
): MachineToolpathLayer[] {
  const layers = new Map<string, MachineToolpathLayer>();
  for (const command of commands) {
    if (
      command.kind === 'PAGE_BOUNDARY' ||
      command.kind === 'PAUSE_FOR_TOOL_CHANGE'
    ) {
      continue;
    }
    if (pageFilter !== null && command.pageNumber !== pageFilter) continue;
    const key = `${command.pageNumber}:${command.toolId}`;
    const layer = layers.get(key) ?? {
      pageNumber: command.pageNumber,
      toolId: command.toolId,
      commands: [],
      expectedDrawPoints: [],
    };
    const transformed =
      command.kind === 'MOVE_RAPID' || command.kind === 'MOVE_DRAW'
        ? { ...command, point: placePoint(command.point, placement, axes) }
        : command;
    layer.commands.push(transformed);
    layers.set(key, layer);
  }
  return [...layers.values()]
    .filter((layer) =>
      layer.commands.some((command) => command.kind === 'MOVE_DRAW'),
    )
    .sort(
      (left, right) =>
        left.pageNumber - right.pageNumber ||
        left.toolId.localeCompare(right.toolId),
    )
    .map((layer) => ({
      ...layer,
      expectedDrawPoints: buildExpectedDrawPoints(layer.commands),
    }));
}

function readStatistic(value: Prisma.JsonValue | null, key: string): number {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 0;
  }
  const result = value[key];
  return typeof result === 'number' && Number.isFinite(result) ? result : 0;
}

/**
 * DOCX stores page sizes in points/twips, so an A4 page arrives as
 * 210.0086 × 297.0036 mm (595.3 × 841.9 pt). A sub-millimetre difference is
 * a unit-rounding artefact, not a different sheet; real format mismatches
 * (A4 vs A5, portrait vs landscape) differ by tens of millimetres.
 */
export const PAGE_SIZE_MATCH_TOLERANCE_MM = 1;

export function pageSizeMatchesPlacement(
  size: { widthMm: number; heightMm: number },
  placement: { paperWidthMm: number; paperHeightMm: number },
): boolean {
  return (
    Math.abs(size.widthMm - placement.paperWidthMm) <=
      PAGE_SIZE_MATCH_TOLERANCE_MM &&
    Math.abs(size.heightMm - placement.paperHeightMm) <=
      PAGE_SIZE_MATCH_TOLERANCE_MM
  );
}

/**
 * Where the pen goes after a sheet: machine zero, or the reachable point
 * nearest to it when zero lies off the sheet.
 */
export function homePoint(reachable: RectangleMm | null): Point | undefined {
  if (reachable === null) return undefined;
  const near = (low: number, high: number) => Math.min(Math.max(0, low), high);
  return {
    xMm: near(reachable.minXmm, reachable.maxXmm),
    yMm: near(reachable.minYmm, reachable.maxYmm),
  };
}

@Injectable()
export class ProductionCompilerService {
  private readonly maximumLines: number;
  private readonly maximumBytes: number;
  private readonly generationTimeoutMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly generator: GCodeGenerator,
    private readonly validator: GCodeValidator,
    private readonly workspace: WorkspaceValidator,
    config: ConfigService<EnvironmentVariables, true>,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
  ) {
    this.maximumLines = config.get('GCODE_MAX_LINES', { infer: true });
    this.maximumBytes = config.get('GCODE_MAX_FILE_SIZE_BYTES', {
      infer: true,
    });
    this.generationTimeoutMs = config.get('GCODE_GENERATION_TIMEOUT_MS', {
      infer: true,
    });
  }

  /**
   * @param options.automatic NC generation triggered by the system
   *   (`PRODUCTION_AUTO_NC_ENABLED`) on behalf of the administrator: recorded
   *   with `actorKind: SYSTEM` and `automatic: true` in the audit trail.
   */
  async generate(
    admin: User,
    jobId: string,
    compilationId: string,
    profileId: string,
    options: { automatic?: boolean } = {},
  ) {
    this.assertAdmin(admin);
    const automatic = options.automatic === true;
    const job = await this.prisma.productionJob.findUnique({
      where: { id: jobId },
      include: {
        order: { include: { selectedMediaType: true } },
        artifacts: true,
      },
    });
    if (job === null) throw new NotFoundException('Production job not found');
    if (job.status === ProductionJobStatus.READY_TO_PRINT) {
      return { ...job, pageShifts: [] as PageShift[] };
    }
    if (
      job.status !== ProductionJobStatus.QUEUED ||
      job.paymentHold ||
      job.order.paymentHold
    ) {
      throw new ConflictException('Production job cannot be compiled');
    }
    const [compilation, profile] = await Promise.all([
      this.prisma.compilation.findFirst({
        where: {
          id: compilationId,
          orderId: job.orderId,
          status: CompilationStatus.COMPLETED,
        },
        include: {
          artifacts: {
            where: {
              kind: {
                in: [
                  CompilationArtifactKind.TOOLPATH,
                  CompilationArtifactKind.PAGE_LAYOUT,
                ],
              },
            },
          },
        },
      }),
      this.prisma.plotterProfile.findUnique({ where: { id: profileId } }),
    ]);
    const toolpathArtifact = compilation?.artifacts.find(
      (artifact) => artifact.kind === CompilationArtifactKind.TOOLPATH,
    );
    const pageLayoutArtifact = compilation?.artifacts.find(
      (artifact) => artifact.kind === CompilationArtifactKind.PAGE_LAYOUT,
    );
    if (
      compilation === null ||
      toolpathArtifact === undefined ||
      pageLayoutArtifact === undefined
    ) {
      throw new ConflictException('Completed compilation is required');
    }
    if (profile?.status !== PlotterProfileStatus.VERIFIED) {
      throw new ConflictException('Verified plotter profile is required');
    }
    const configuration = parsePlotterProfileConfiguration(
      profile.configuration,
    );
    if (
      plotterProfileChecksum(configuration) !== profile.configurationChecksum
    ) {
      throw new ConflictException('Plotter profile checksum mismatch');
    }
    const mediaCode = job.order.selectedMediaType?.code ?? job.order.mediaType;
    const placement = findMediaPlacement(
      configuration.supportedMediaPlacements,
      mediaCode,
      mediaFormatOf(job.order.selectedMediaType?.metadata ?? null),
    );
    if (placement === undefined || !placement.isVerified) {
      throw new ConflictException(
        `Unsupported media placement: profile ${profile.plotterCode} v${profile.version} does not support media ${mediaCode ?? '—'}`,
      );
    }
    this.workspace.validatePlacement(placement, configuration);
    const [toolpathBody, pageLayoutBody] = await Promise.all([
      this.readAndVerify(
        toolpathArtifact.storageKey,
        toolpathArtifact.sha256,
        Number(toolpathArtifact.sizeBytes),
      ),
      this.readAndVerify(
        pageLayoutArtifact.storageKey,
        pageLayoutArtifact.sha256,
        Number(pageLayoutArtifact.sizeBytes),
      ),
    ]);
    const commands = parseToolpath(JSON.parse(toolpathBody.toString('utf8')));
    const pageSizes = parsePageSizes(
      JSON.parse(pageLayoutBody.toString('utf8')),
    );
    const placedLayers = groupLayers(
      commands,
      placement,
      job.kind === 'REPRINT_PAGE' ? job.reprintPageNumber : null,
      configuration.axisDirections,
    );
    if (placedLayers.length === 0) {
      throw new ConflictException('Compilation has no printable layers');
    }
    // Clamps hide a strip of the sheet; nudge a page whose content only
    // slightly overlaps it back into the reachable area (bounded shift).
    const reachable = reachableRectangle(
      placement,
      configuration.workspace,
      configuration.axisDirections,
    );
    const pageShifts =
      reachable === null
        ? []
        : computePageShifts(
            placedLayers,
            reachable,
            configuration.axisDirections,
          );
    const layers = applyPageShifts(placedLayers, pageShifts);
    for (const layer of layers) {
      const size = pageSizes.get(layer.pageNumber);
      if (size === undefined || !pageSizeMatchesPlacement(size, placement)) {
        throw new ConflictException(
          `Media placement does not match page size: page ${layer.pageNumber} is ${size === undefined ? 'unknown' : `${size.widthMm}x${size.heightMm} mm`}, placement ${placement.mediaTypeCode} expects ${placement.paperWidthMm}x${placement.paperHeightMm} mm`,
        );
      }
    }
    const tools = await this.prisma.tool.findMany({
      where: { id: { in: [...new Set(layers.map((layer) => layer.toolId))] } },
      select: { id: true, code: true },
    });
    tools.sort(
      (left, right) =>
        left.code.localeCompare(right.code) || left.id.localeCompare(right.id),
    );
    const toolsById = new Map(tools.map((tool) => [tool.id, tool]));
    if (tools.length !== new Set(layers.map((layer) => layer.toolId)).size) {
      throw new ConflictException('Tool metadata is incomplete');
    }
    layers.sort(
      (left, right) =>
        left.pageNumber - right.pageNumber ||
        (toolsById.get(left.toolId)?.code ?? '').localeCompare(
          toolsById.get(right.toolId)?.code ?? '',
        ),
    );
    const claimed = await this.prisma.productionJob.updateMany({
      where: {
        id: job.id,
        status: ProductionJobStatus.QUEUED,
        version: job.version,
      },
      data: {
        status: ProductionJobStatus.COMPILING,
        version: { increment: 1 },
      },
    });
    if (claimed.count !== 1) {
      throw new ConflictException('Production job was changed');
    }

    const stored: StoredProductionArtifact[] = [];
    const pageArtifactCounts = new Map<number, number>();
    const generationStartedAt = Date.now();
    try {
      for (const layer of layers) {
        if (Date.now() - generationStartedAt > this.generationTimeoutMs) {
          throw new Error('GCODE_GENERATION_TIMEOUT');
        }
        const allPoints = layer.commands.flatMap((command) =>
          command.kind === 'MOVE_RAPID' || command.kind === 'MOVE_DRAW'
            ? [command.point]
            : [],
        );
        this.workspace.validatePath(allPoints, configuration, placement);
        const body = this.generator.generate(
          layer.commands,
          configuration,
          homePoint(reachable),
        );
        this.validator.validate(
          body,
          configuration,
          placement,
          layer.expectedDrawPoints,
          this.maximumLines,
          this.maximumBytes,
        );
        const tool = toolsById.get(layer.toolId);
        if (tool === undefined || !/^[A-Za-z0-9_-]{1,64}$/.test(tool.code)) {
          throw new Error('INVALID_TOOL_CODE');
        }
        const pageArtifactIndex =
          (pageArtifactCounts.get(layer.pageNumber) ?? 0) + 1;
        pageArtifactCounts.set(layer.pageNumber, pageArtifactIndex);
        const filename = `${String(pageArtifactIndex).padStart(2, '0')}-${tool.code.toLowerCase()}.nc`;
        const storageKey = `orders/${job.orderId}/production/${job.id}/nc/page-${String(layer.pageNumber).padStart(3, '0')}/${filename}`;
        const artifact: StoredProductionArtifact = {
          id: randomUUID(),
          body,
          kind: 'NC',
          pageNumber: layer.pageNumber,
          toolId: layer.toolId,
          storageKey,
          sha256: sha256(body),
          lineCount: body.toString('ascii').trimEnd().split('\n').length,
          metadata: {
            schemaVersion: 1,
            plotterProfileVersion: profile.version,
            plotterProfileChecksum: profile.configurationChecksum,
            compilerVersion: compilation.compilerVersion,
            generatorVersion: GCODE_GENERATOR_VERSION,
          },
        };
        await this.storeAndVerify(artifact);
        stored.push(artifact);
      }
      const estimate = this.estimate(compilation.statistics, configuration);
      const manifestCore = {
        schemaVersion: 1,
        orderPublicId: job.order.publicId,
        productionJobId: job.id,
        compilationId: compilation.id,
        plotterProfile: {
          id: profile.id,
          version: profile.version,
          checksum: profile.configurationChecksum,
        },
        compilerVersion: compilation.compilerVersion,
        generatorVersion: GCODE_GENERATOR_VERSION,
        mediaPlacement: placement,
        pageShiftsMm: pageShifts,
        axisConvention: {
          axisDirections: configuration.axisDirections,
          origin: 'SHEET_TOP_LEFT',
          description: describeAxisConvention(configuration.axisDirections),
        },
        pageSequence: [...new Set(layers.map((layer) => layer.pageNumber))],
        expectedTools: tools.map((tool) => ({
          id: tool.id,
          code: tool.code,
        })),
        operationSequence: stored.map((artifact, index) => ({
          sequenceNumber: index + 1,
          pageNumber: artifact.pageNumber,
          toolId: artifact.toolId,
          artifactSha256: artifact.sha256,
          manualActions: [
            'Install and secure the specified page',
            'Install the specified tool with the pen raised',
            'Confirm origin and homing policy',
            'Verify the downloaded NC checksum',
            'Run the NC manually and confirm completion',
          ],
        })),
        artifacts: stored.map((artifact) => ({
          kind: artifact.kind,
          pageNumber: artifact.pageNumber,
          toolId: artifact.toolId,
          sha256: artifact.sha256,
          sizeBytes: artifact.body.length,
          lineCount: artifact.lineCount,
        })),
        estimatedDuration: estimate,
        safetyWarnings: [
          'Manual execution: the backend does not receive GRBL acknowledgements',
          'Verify clamps, origin, homing, pen-up state and checksum before every file',
          'Abort manually on alarm, skipped steps, paper damage or tool failure',
        ],
        requiredManualActions: [
          'Confirm the operator safety checklist before starting the run',
          'Install each page and tool in manifest order',
          'Verify origin, homing policy and artifact checksum before each NC',
          'Record every operation completion or failure manually',
        ],
        generatedAt: job.createdAt.toISOString(),
      };
      const manifest = {
        ...manifestCore,
        manifestChecksum: sha256(stableJson(manifestCore)),
      };
      const manifestBody = Buffer.from(stableJson(manifest));
      const manifestArtifact: StoredProductionArtifact = {
        id: randomUUID(),
        body: manifestBody,
        kind: 'MANIFEST',
        pageNumber: null,
        toolId: null,
        storageKey: `orders/${job.orderId}/production/${job.id}/manifest.json`,
        sha256: sha256(manifestBody),
        lineCount: 1,
        metadata: {
          schemaVersion: 1,
          manifestChecksum: manifest.manifestChecksum,
        },
      };
      await this.storeAndVerify(manifestArtifact);
      stored.push(manifestArtifact);
      await this.prisma.$transaction(async (transaction) => {
        await transaction.productionArtifact.createMany({
          data: stored.map((artifact) => ({
            id: artifact.id,
            productionJobId: job.id,
            compilationId: compilation.id,
            kind:
              artifact.kind === 'NC'
                ? ProductionArtifactKind.NC
                : ProductionArtifactKind.MANIFEST,
            pageNumber: artifact.pageNumber,
            toolId: artifact.toolId,
            storageKey: artifact.storageKey,
            sha256: artifact.sha256,
            sizeBytes: BigInt(artifact.body.length),
            lineCount: artifact.lineCount,
            mediaType:
              artifact.kind === 'NC'
                ? 'application/x-gcode'
                : 'application/json',
            generatorVersion: GCODE_GENERATOR_VERSION,
            metadata: artifact.metadata,
          })),
        });
        const currentJob = await transaction.productionJob.findUniqueOrThrow({
          where: { id: job.id },
          select: { mediaAvailable: true },
        });
        const ready = await transaction.productionJob.updateMany({
          where: { id: job.id, status: ProductionJobStatus.COMPILING },
          data: {
            status: currentJob.mediaAvailable
              ? ProductionJobStatus.READY_TO_PRINT
              : ProductionJobStatus.COMPILING,
            compilationId: compilation.id,
            plotterProfileId: profile.id,
            plotterProfileVersion: profile.version,
            plotterProfileChecksum: profile.configurationChecksum,
            estimatedDurationSeconds: estimate.estimatedSeconds,
            version: { increment: 1 },
          },
        });
        if (ready.count !== 1) throw new Error('PRODUCTION_JOB_CHANGED');
        await transaction.orderEvent.create({
          data: {
            orderId: job.orderId,
            type: 'PRODUCTION_NC_READY',
            actorKind: automatic ? 'SYSTEM' : 'ADMIN',
            actorUserId: automatic ? null : admin.id,
            idempotencyKey: `production:${job.id}:nc-ready`,
            metadata: {
              productionJobId: job.id,
              profileChecksum: profile.configurationChecksum,
              manifestChecksum: manifest.manifestChecksum,
            },
          },
        });
        await transaction.adminAuditEvent.create({
          data: {
            actorUserId: admin.id,
            action: 'GENERATE_PRODUCTION_NC',
            entityType: 'ProductionJob',
            entityId: job.id,
            metadata: {
              compilationId: compilation.id,
              profileId: profile.id,
              profileChecksum: profile.configurationChecksum,
              artifactChecksums: stored.map((artifact) => artifact.sha256),
              automatic,
              ...(pageShifts.length > 0
                ? {
                    pageShifts: pageShifts.map((shift) => ({
                      pageNumber: shift.pageNumber,
                      dxMm: shift.dxMm,
                      dyMm: shift.dyMm,
                    })),
                  }
                : {}),
            },
          },
        });
      });
      const generated = await this.prisma.productionJob.findUniqueOrThrow({
        where: { id: job.id },
        include: { artifacts: true },
      });
      return { ...generated, pageShifts };
    } catch (error) {
      await Promise.all(
        stored.map((artifact) =>
          this.storage.delete(artifact.storageKey).catch(() => undefined),
        ),
      );
      await this.prisma.productionJob.updateMany({
        where: { id: job.id, status: ProductionJobStatus.COMPILING },
        data: {
          status: ProductionJobStatus.FAILED,
          failureCode:
            error instanceof Error
              ? productionErrorCode(error)
              : 'NC_GENERATION_FAILED',
          failureReason: productionErrorDetail(error),
          version: { increment: 1 },
        },
      });
      throw error;
    }
  }

  async getArtifact(admin: User, artifactId: string) {
    this.assertAdmin(admin);
    const artifact = await this.prisma.productionArtifact.findUnique({
      where: { id: artifactId },
      include: {
        productionJob: { select: { order: { select: { publicId: true } } } },
      },
    });
    if (artifact === null) throw new NotFoundException('Artifact not found');
    const body = await this.readAndVerify(
      artifact.storageKey,
      artifact.sha256,
      Number(artifact.sizeBytes),
    );
    return {
      body,
      mediaType: artifact.mediaType,
      sha256: artifact.sha256,
      filename: productionArtifactFilename(
        artifact.productionJob.order.publicId,
        artifact,
      ),
    };
  }

  private estimate(
    statistics: Prisma.JsonValue | null,
    profile: PlotterProfileConfiguration,
  ) {
    const drawSeconds =
      readStatistic(statistics, 'drawDistanceMm') /
      (profile.feeds.drawMmPerMinute / 60);
    const idleSeconds =
      readStatistic(statistics, 'idleDistanceAfterMm') /
      (profile.feeds.rapidMmPerMinute / 60);
    const transitionSeconds =
      (readStatistic(statistics, 'penDownCount') +
        readStatistic(statistics, 'penUpCount')) *
      profile.calibration.penTransitionSeconds;
    const toolSeconds =
      readStatistic(statistics, 'toolChangeCount') *
      profile.calibration.toolChangeSeconds;
    const pageSeconds =
      readStatistic(statistics, 'pageCount') *
      profile.calibration.pageChangeSeconds;
    const base =
      drawSeconds + idleSeconds + transitionSeconds + toolSeconds + pageSeconds;
    return {
      estimatedSeconds: Math.ceil(
        base * (1 + profile.calibration.safetyOverheadPercent / 100),
      ),
      confidence: 'HARDWARE_CALIBRATED',
      calibrationMeasuredAt: profile.calibration.measuredAt,
    };
  }

  private async storeAndVerify(
    artifact: StoredProductionArtifact,
  ): Promise<void> {
    await this.storage.put(
      Readable.from(artifact.body),
      artifact.storageKey,
      artifact.kind === 'NC' ? 'application/x-gcode' : 'application/json',
      artifact.body.length,
    );
    await this.readAndVerify(
      artifact.storageKey,
      artifact.sha256,
      artifact.body.length,
    );
  }

  private async readAndVerify(
    storageKey: string,
    expectedSha256: string,
    expectedSize: number,
  ): Promise<Buffer> {
    const chunks: Buffer[] = [];
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of await this.storage.openReadStream(storageKey)) {
      const buffer = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(String(chunk));
      size += buffer.length;
      if (size > expectedSize) throw new Error('ARTIFACT_CHECKSUM_MISMATCH');
      chunks.push(buffer);
      hash.update(buffer);
    }
    if (size !== expectedSize || hash.digest('hex') !== expectedSha256) {
      throw new Error('ARTIFACT_CHECKSUM_MISMATCH');
    }
    return Buffer.concat(chunks);
  }

  private assertAdmin(user: User): void {
    if (user.role !== UserRole.ADMIN || user.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }
}

/**
 * Operator-facing filename: `<publicId>-p<NNN>-<NN>-<tool>.nc` for NC files
 * (the `<NN>-<tool>.nc` part is the storage basename) and
 * `<publicId>-manifest.json` for the manifest.
 */
function productionArtifactFilename(
  orderPublicId: string,
  artifact: { kind: string; pageNumber: number | null; storageKey: string },
): string {
  const prefix = orderPublicId.replace(/[^A-Za-z0-9_-]/g, '_');
  if (artifact.kind !== ProductionArtifactKind.NC) {
    return `${prefix}-manifest.json`;
  }
  const basename = artifact.storageKey.split('/').at(-1) ?? 'layer.nc';
  return `${prefix}-p${String(artifact.pageNumber ?? 0).padStart(3, '0')}-${basename}`;
}

export { buildExpectedDrawPoints, groupLayers, productionArtifactFilename };
