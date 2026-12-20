import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  Inject,
  Injectable,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  CompilationArtifactKind,
  CompilationJobStatus,
  CompilationStatus,
} from '../../generated/prisma/enums.js';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { PrismaService } from '../../database/prisma.service.js';
import { STORAGE_PORT, type StoragePort } from '../storage/storage.port.js';
import { DocxValidatorService } from '../document-processing/docx-validator.service.js';
import { CompilationError } from './compilation-errors.js';
import type {
  ArtifactDescriptor,
  CompilationInput,
} from './compilation.types.js';
import {
  COMPILER_VERSION,
  configurationChecksum,
  parseCompilerConfiguration,
  sha256,
  stableJson,
} from './compiler-configuration.js';
import { semanticInputChecksum } from './compilation-application.service.js';
import { DocumentNormalizer } from './document/document-normalizer.js';
import {
  HandwritingEngine,
  parseHandwritingAsset,
} from './handwriting/handwriting-engine.js';
import { PageLayoutEngine } from './layout/page-layout.engine.js';
import { PathOptimizer } from './toolpath/path-optimizer.js';
import { ToolpathGenerator } from './toolpath/toolpath-generator.js';
import { encodeToolpathArtifact } from './toolpath/toolpath-artifact.js';
import { SvgPreviewGenerator } from './preview/svg-preview.generator.js';
import {
  describeWorkerError,
  WorkerFailureThrottle,
} from '../../common/errors/worker-error.js';

const JOB_INTERVAL_MS = 2_000;
const STUCK_ITERATION_WARNING_MS = 10 * 60 * 1000;
/**
 * A job whose heartbeat is older than this is treated as abandoned (its
 * process was killed, e.g. by a redeploy) and is picked up again.
 */
export const JOB_LEASE_MS = 2 * 60 * 1000;
export const JOB_HEARTBEAT_INTERVAL_MS = 15_000;
const MAX_JOB_ATTEMPTS = 3;
/** Never wait longer than this for a running job on shutdown. */
const MAX_SHUTDOWN_WAIT_MS = 60_000;
/** Time kept in reserve to hand the job back before the platform kills us. */
const SHUTDOWN_RELEASE_RESERVE_MS = 5_000;

/**
 * How long to let the current job finish on shutdown: Railway sends SIGKILL
 * RAILWAY_DEPLOYMENT_DRAINING_SECONDS after SIGTERM (0 when unset).
 */
export function shutdownWaitMs(
  drainingSeconds: string | undefined = process.env
    .RAILWAY_DEPLOYMENT_DRAINING_SECONDS,
): number {
  const seconds = Number(drainingSeconds);
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.min(
    MAX_SHUTDOWN_WAIT_MS,
    Math.max(0, seconds * 1000 - SHUTDOWN_RELEASE_RESERVE_MS),
  );
}

/** The job this process holds; ownership is the exact lockedAt it set. */
interface JobLease {
  jobId: string;
  compilationId: string;
  lockedAt: Date;
  /** Set when the lease is gone: shutdown handed it back or another worker took it. */
  interrupted: 'shutdown' | 'lease-lost' | null;
}

class CompilationInterruptedError extends Error {
  constructor(readonly reason: 'shutdown' | 'lease-lost') {
    super(`Compilation interrupted: ${reason}`);
    this.name = 'CompilationInterruptedError';
  }
}

interface PendingArtifact {
  descriptor: ArtifactDescriptor;
  body: Buffer;
}

function parseInput(value: Prisma.JsonValue): CompilationInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CompilationError('INVALID_COMPILATION_INPUT');
  }
  const allowed = new Set([
    'schemaVersion',
    'compilationId',
    'orderId',
    'orderVersion',
    'sourceFileId',
    'sourceSha256',
    'documentAnalysisId',
    'documentAnalysisVersion',
    'parserVersion',
    'renderer',
    'pageCount',
    'paperSizes',
    'contentCategories',
    'handwritingProfileId',
    'handwritingAsset',
    'toolsByCategory',
    'density',
    'compilerConfiguration',
    'plotterMarginsMm',
    'pageGeometry',
    'writingStyle',
    'createdAt',
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new CompilationError('UNKNOWN_COMPILATION_INPUT_FIELD');
  }
  const input = value as unknown as CompilationInput;
  const exactKeys = (candidate: object, expected: string[]) =>
    Object.keys(candidate).sort().join('|') === [...expected].sort().join('|');
  const categories = new Set([
    'MAIN_TEXT',
    'HEADINGS',
    'LABELS',
    'EMPHASIS',
    'DRAWINGS',
  ]);
  if (
    input.schemaVersion !== 1 ||
    typeof input.compilationId !== 'string' ||
    typeof input.orderId !== 'string' ||
    typeof input.sourceSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(input.sourceSha256) ||
    !Number.isSafeInteger(input.pageCount) ||
    input.pageCount <= 0 ||
    !Array.isArray(input.contentCategories) ||
    input.contentCategories.some((category) => !categories.has(category)) ||
    typeof input.renderer !== 'object' ||
    input.renderer === null ||
    !exactKeys(input.renderer, ['name', 'version']) ||
    typeof input.handwritingAsset !== 'object' ||
    input.handwritingAsset === null ||
    !exactKeys(input.handwritingAsset, ['id', 'version', 'sha256']) ||
    typeof input.toolsByCategory !== 'object' ||
    input.toolsByCategory === null ||
    Object.keys(input.toolsByCategory).some(
      (category) => !categories.has(category),
    ) ||
    typeof input.density !== 'object' ||
    input.density === null ||
    !exactKeys(input.density, ['glyphHeightMm', 'letterSpacingMm']) ||
    typeof input.compilerConfiguration !== 'object' ||
    input.compilerConfiguration === null ||
    !exactKeys(input.compilerConfiguration, ['id', 'version', 'checksum']) ||
    !Number.isFinite(input.density?.glyphHeightMm) ||
    input.density.glyphHeightMm <= 0 ||
    !Number.isFinite(input.density?.letterSpacingMm) ||
    input.density.letterSpacingMm < 0 ||
    (input.writingStyle !== undefined &&
      input.writingStyle !== 'PRINT' &&
      input.writingStyle !== 'CURSIVE') ||
    (input.plotterMarginsMm !== undefined &&
      (typeof input.plotterMarginsMm !== 'object' ||
        input.plotterMarginsMm === null ||
        !exactKeys(input.plotterMarginsMm, [
          'top',
          'right',
          'bottom',
          'left',
        ]) ||
        Object.values(input.plotterMarginsMm).some(
          (value) => !Number.isFinite(value) || value < 0 || value > 200,
        ))) ||
    (input.pageGeometry !== undefined &&
      (typeof input.pageGeometry !== 'object' ||
        input.pageGeometry === null ||
        !(
          exactKeys(input.pageGeometry, [
            'widthMm',
            'heightMm',
            'ignoreDocumentMargins',
          ]) ||
          exactKeys(input.pageGeometry, [
            'widthMm',
            'heightMm',
            'ignoreDocumentMargins',
            'grid',
          ])
        ) ||
        (input.pageGeometry.grid !== undefined &&
          (typeof input.pageGeometry.grid !== 'object' ||
            input.pageGeometry.grid === null ||
            !exactKeys(input.pageGeometry.grid, [
              'lineHeightMm',
              'paragraphSpacingMm',
              'xHeightMm',
              'maxAscentMm',
            ]) ||
            Object.values(input.pageGeometry.grid).some(
              (value) => !Number.isFinite(value) || value < 0 || value > 100,
            ) ||
            input.pageGeometry.grid.lineHeightMm <= 0 ||
            input.pageGeometry.grid.xHeightMm <= 0 ||
            input.pageGeometry.grid.maxAscentMm <= 0)) ||
        !Number.isFinite(input.pageGeometry.widthMm) ||
        !Number.isFinite(input.pageGeometry.heightMm) ||
        input.pageGeometry.widthMm < 50 ||
        input.pageGeometry.widthMm > 420 ||
        input.pageGeometry.heightMm < 50 ||
        input.pageGeometry.heightMm > 420 ||
        typeof input.pageGeometry.ignoreDocumentMargins !== 'boolean'))
  ) {
    throw new CompilationError('INVALID_COMPILATION_INPUT');
  }
  return input;
}

/** A PROCESSING job whose process stopped beating (killed mid-run). */
export function staleLeaseFilter(
  staleBefore: Date,
): Prisma.CompilationJobWhereInput {
  return {
    status: CompilationJobStatus.PROCESSING,
    OR: [
      { heartbeatAt: { lt: staleBefore } },
      { heartbeatAt: null, lockedAt: { lt: staleBefore } },
    ],
  };
}

@Injectable()
export class CompilationWorkerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private timer?: NodeJS.Timeout;
  private running = false;
  private stopping = false;
  private lease: JobLease | null = null;
  private runningSince = 0;
  private readonly failureThrottle = new WorkerFailureThrottle();
  private readonly stuckThrottle = new WorkerFailureThrottle(
    STUCK_ITERATION_WARNING_MS,
  );
  private readonly enabled: boolean;
  private readonly timeoutMs: number;
  private readonly maxPages: number;
  private readonly maxCharacters: number;
  private readonly maxStrokes: number;
  private readonly maxPoints: number;
  private readonly maxArtifactSize: number;
  private readonly tempRoot: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly validator: DocxValidatorService,
    private readonly normalizer: DocumentNormalizer,
    private readonly layoutEngine: PageLayoutEngine,
    private readonly handwritingEngine: HandwritingEngine,
    private readonly optimizer: PathOptimizer,
    private readonly toolpathGenerator: ToolpathGenerator,
    private readonly previewGenerator: SvgPreviewGenerator,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    config: ConfigService<EnvironmentVariables, true>,
    @InjectPinoLogger(CompilationWorkerService.name)
    private readonly logger: PinoLogger,
  ) {
    this.enabled = config.get('COMPILER_WORKER_ENABLED', { infer: true });
    this.timeoutMs = config.get('COMPILER_JOB_TIMEOUT_MS', { infer: true });
    this.maxPages = config.get('COMPILER_MAX_PAGES', { infer: true });
    this.maxCharacters = config.get('COMPILER_MAX_CHARACTERS', { infer: true });
    this.maxStrokes = config.get('COMPILER_MAX_STROKES', { infer: true });
    this.maxPoints = config.get('COMPILER_MAX_POINTS', { infer: true });
    this.maxArtifactSize = config.get('COMPILER_MAX_ARTIFACT_SIZE_BYTES', {
      infer: true,
    });
    this.tempRoot = resolve(
      config.get('COMPILER_TEMP_DIRECTORY', { infer: true }),
    );
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) {
      this.logger.warn(
        { errorCode: 'COMPILER_WORKER_DISABLED' },
        'Compiler worker is disabled (COMPILER_WORKER_ENABLED=false): compilations stay QUEUED',
      );
      return;
    }
    this.logger.info(
      { intervalMs: JOB_INTERVAL_MS, timeoutMs: this.timeoutMs },
      'Compiler worker started',
    );
    // Prisma disconnects in its own onModuleDestroy, which Nest may call
    // before ours: drain from there so the job is handed back while the
    // database is still reachable.
    this.prisma.registerBeforeDisconnect(() => this.drain());
    this.timer = setInterval(() => void this.runSafely(), JOB_INTERVAL_MS);
    this.timer.unref();
    void this.runSafely();
  }

  onApplicationShutdown(): void {
    this.stopping = true;
    if (this.timer !== undefined) clearInterval(this.timer);
  }

  /**
   * Called on SIGTERM (redeploy). Stops taking new jobs, lets the current one
   * finish while the platform allows it, otherwise hands it back to the
   * queue without spending an attempt, so the next process starts it at once.
   * If the process is killed before this runs, the stale heartbeat brings the
   * job back after JOB_LEASE_MS instead.
   */
  async drain(waitMs = shutdownWaitMs()): Promise<void> {
    this.stopping = true;
    if (this.timer !== undefined) clearInterval(this.timer);
    const deadline = Date.now() + waitMs;
    while (this.running && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const lease = this.lease;
    if (lease === null || lease.interrupted !== null) return;
    lease.interrupted = 'shutdown';
    try {
      const released = await this.release(lease);
      this.logger.warn(
        {
          errorCode: 'COMPILATION_INTERRUPTED_BY_SHUTDOWN',
          compilationId: lease.compilationId,
          released,
        },
        'Compilation handed back to the queue on shutdown',
      );
    } catch (error) {
      this.logger.warn(
        {
          errorCode: 'COMPILATION_RELEASE_FAILED',
          compilationId: lease.compilationId,
          ...describeWorkerError(error),
        },
        'Could not hand the compilation back on shutdown; it is recovered after the lease expires',
      );
    }
  }

  async runOnce(): Promise<void> {
    if (this.stopping) return;
    if (this.running) {
      this.warnIfStuck();
      return;
    }
    this.running = true;
    this.runningSince = Date.now();
    try {
      await this.processOne();
      this.failureThrottle.reset();
    } finally {
      this.running = false;
    }
  }

  /** A hung iteration blocks the whole queue (one job at a time). */
  private warnIfStuck(): void {
    const runningForMs = Date.now() - this.runningSince;
    if (runningForMs < STUCK_ITERATION_WARNING_MS) return;
    if (this.stuckThrottle.shouldLog('stuck') === null) return;
    this.logger.warn(
      { errorCode: 'COMPILER_WORKER_STUCK', runningForMs },
      'Compiler worker iteration is still running; the compilation queue is blocked',
    );
  }

  private async runSafely(): Promise<void> {
    try {
      await this.runOnce();
    } catch (error) {
      const details = describeWorkerError(error);
      const suppressed = this.failureThrottle.shouldLog(details.errorMessage);
      if (suppressed === null) return;
      this.logger.warn(
        {
          errorCode: 'COMPILER_WORKER_FAILED',
          ...details,
          ...(suppressed > 0 ? { suppressedRepeats: suppressed } : {}),
        },
        'Compiler worker iteration failed',
      );
    }
  }

  private async processOne(): Promise<void> {
    const staleBefore = new Date(Date.now() - JOB_LEASE_MS);
    const abandoned = staleLeaseFilter(staleBefore);
    await this.failExhaustedJobs(abandoned);
    const candidate = await this.prisma.compilationJob.findFirst({
      where: {
        attempts: { lt: MAX_JOB_ATTEMPTS },
        availableAt: { lte: new Date() },
        OR: [{ status: CompilationJobStatus.PENDING }, abandoned],
        compilation: {
          status: { in: [CompilationStatus.QUEUED, CompilationStatus.RUNNING] },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
    if (candidate === null) return;
    const now = new Date();
    const claimed = await this.prisma.$transaction(async (transaction) => {
      const job = await transaction.compilationJob.updateMany({
        where: {
          id: candidate.id,
          attempts: candidate.attempts,
          OR: [{ status: CompilationJobStatus.PENDING }, abandoned],
        },
        data: {
          status: CompilationJobStatus.PROCESSING,
          lockedAt: now,
          heartbeatAt: now,
          attempts: { increment: 1 },
          lastErrorCode: null,
        },
      });
      if (job.count !== 1) return false;
      const compilation = await transaction.compilation.updateMany({
        where: {
          id: candidate.compilationId,
          status: { in: [CompilationStatus.QUEUED, CompilationStatus.RUNNING] },
        },
        data: {
          status: CompilationStatus.RUNNING,
          startedAt: now,
          failureCode: null,
          failureDetails: undefined,
        },
      });
      return compilation.count === 1;
    });
    if (!claimed) return;
    if (candidate.status === CompilationJobStatus.PROCESSING) {
      this.logger.warn(
        {
          errorCode: 'COMPILATION_RECOVERED',
          compilationId: candidate.compilationId,
          attempt: candidate.attempts + 1,
        },
        'Picked up a compilation abandoned by a stopped process',
      );
    }

    const lease: JobLease = {
      jobId: candidate.id,
      compilationId: candidate.compilationId,
      lockedAt: now,
      interrupted: null,
    };
    this.lease = lease;
    const heartbeat = setInterval(
      () => void this.beat(lease),
      JOB_HEARTBEAT_INTERVAL_MS,
    );
    heartbeat.unref();
    const storedKeys: string[] = [];
    const startedAt = Date.now();
    await mkdir(this.tempRoot || tmpdir(), { recursive: true });
    const directory = await mkdtemp(
      join(this.tempRoot || tmpdir(), 'handwrite-compiler-'),
    );
    const sourcePath = join(directory, 'source.docx');
    try {
      const compilation = await this.prisma.compilation.findUniqueOrThrow({
        where: { id: candidate.compilationId },
        include: {
          sourceFile: true,
          documentAnalysis: true,
          handwritingAsset: true,
          compilerConfiguration: true,
          order: true,
        },
      });
      const input = parseInput(compilation.inputSnapshot);
      if (
        input.compilationId !== compilation.id ||
        input.sourceFileId !== compilation.sourceFileId ||
        input.documentAnalysisId !== compilation.documentAnalysisId ||
        input.handwritingAsset.id !== compilation.handwritingAssetId ||
        input.handwritingAsset.version !==
          compilation.handwritingAsset.version ||
        input.handwritingAsset.sha256 !== compilation.handwritingAsset.sha256 ||
        input.compilerConfiguration.id !==
          compilation.compilerConfigurationId ||
        input.compilerConfiguration.version !==
          compilation.compilerConfiguration.version ||
        input.compilerConfiguration.checksum !==
          compilation.compilerConfiguration.checksum ||
        semanticInputChecksum(input) !== compilation.inputChecksum ||
        compilation.compilerVersion !== COMPILER_VERSION
      ) {
        throw new CompilationError('INPUT_CHECKSUM_MISMATCH');
      }
      const sourceHash = createHash('sha256');
      let sourceSize = 0;
      await pipeline(
        await this.storage.openReadStream(compilation.sourceFile.storageKey),
        new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            sourceSize += chunk.length;
            if (sourceSize > Number(compilation.sourceFile.sizeBytes)) {
              callback(new CompilationError('SOURCE_SIZE_MISMATCH'));
              return;
            }
            sourceHash.update(chunk);
            callback(null, chunk);
          },
        }),
        createWriteStream(sourcePath, { flags: 'wx' }),
      );
      if (
        sourceSize !== Number(compilation.sourceFile.sizeBytes) ||
        sourceHash.digest('hex') !== input.sourceSha256
      ) {
        throw new CompilationError('SOURCE_CHECKSUM_MISMATCH');
      }
      if (input.pageCount > this.maxPages) {
        throw new CompilationError('PAGE_LIMIT_EXCEEDED');
      }
      this.assertWithinTimeout(startedAt);
      const validated = await this.validator.validateFile(sourcePath);
      const asset = parseHandwritingAsset(compilation.handwritingAsset.data);
      if (sha256(stableJson(asset)) !== compilation.handwritingAsset.sha256) {
        throw new CompilationError('HANDWRITING_ASSET_CHECKSUM_MISMATCH');
      }
      const configuration = parseCompilerConfiguration(
        compilation.compilerConfiguration.configuration,
      );
      if (
        configurationChecksum(configuration) !==
        compilation.compilerConfiguration.checksum
      ) {
        throw new CompilationError('COMPILER_CONFIGURATION_CHECKSUM_MISMATCH');
      }
      const normalized = this.normalizer.normalize(
        validated,
        input.sourceSha256,
      );
      const characterCount = normalized.sections
        .flatMap((section) => section.blocks)
        .flatMap((block) => ('runs' in block ? block.runs : []))
        .reduce((sum, run) => sum + [...run.text].length, 0);
      if (characterCount > this.maxCharacters)
        throw new CompilationError('CHARACTER_LIMIT_EXCEEDED');
      const layout = this.layoutEngine.layout(
        normalized,
        asset,
        configuration,
        input,
        compilation.order.a3RiskAcceptedAnalysisId ===
          compilation.documentAnalysisId,
      );
      if (layout.pages.length > this.maxPages)
        throw new CompilationError('PAGE_LIMIT_EXCEEDED');
      const groups = this.handwritingEngine.vectorize(
        layout,
        asset,
        compilation.inputChecksum,
      );
      const strokeCount = groups.reduce(
        (sum, group) => sum + group.strokes.length,
        0,
      );
      const pointCount = groups.reduce(
        (sum, group) =>
          sum +
          group.strokes.reduce(
            (inner, stroke) => inner + stroke.points.length,
            0,
          ),
        0,
      );
      if (strokeCount > this.maxStrokes)
        throw new CompilationError('STROKE_LIMIT_EXCEEDED');
      if (pointCount > this.maxPoints)
        throw new CompilationError('POINT_LIMIT_EXCEEDED');
      const optimization = this.optimizer.optimize(
        groups,
        configuration.optimizer.operationBudget,
      );
      const toolpath = this.toolpathGenerator.generate(
        optimization.groups,
        layout.pages.length,
        optimization.idleBeforeMm,
        optimization.operations,
        configuration,
      );
      this.assertWithinTimeout(startedAt);

      const artifacts: PendingArtifact[] = [];
      this.addJsonArtifact(
        artifacts,
        compilation,
        'normalized-document.json',
        CompilationArtifactKind.NORMALIZED_DOCUMENT,
        normalized,
      );
      this.addJsonArtifact(
        artifacts,
        compilation,
        'page-layout.json',
        CompilationArtifactKind.PAGE_LAYOUT,
        layout,
      );
      const vectorLayers = new Map<string, typeof optimization.groups>();
      for (const group of optimization.groups) {
        const key = `${group.pageNumber}:${group.toolId}`;
        const current = vectorLayers.get(key) ?? [];
        current.push(group);
        vectorLayers.set(key, current);
      }
      let vectorLayerIndex = 0;
      for (const groups of vectorLayers.values()) {
        const firstGroup = groups[0];
        if (firstGroup === undefined) continue;
        vectorLayerIndex += 1;
        this.addJsonArtifact(
          artifacts,
          compilation,
          `page-${String(firstGroup.pageNumber).padStart(3, '0')}-vector-${String(vectorLayerIndex).padStart(3, '0')}.json`,
          CompilationArtifactKind.VECTOR_LAYER,
          { schemaVersion: 1, groups },
          firstGroup.pageNumber,
          firstGroup.toolId,
        );
      }
      this.addJsonArtifact(
        artifacts,
        compilation,
        'toolpath.json',
        CompilationArtifactKind.TOOLPATH,
        encodeToolpathArtifact(toolpath),
      );
      for (const page of layout.pages) {
        const svg = this.previewGenerator.generate(
          page,
          optimization.groups,
          configuration,
        );
        this.addArtifact(
          artifacts,
          compilation,
          `page-${String(page.pageNumber).padStart(3, '0')}.svg`,
          CompilationArtifactKind.SVG_PREVIEW,
          Buffer.from(svg),
          'image/svg+xml',
          page.pageNumber,
        );
      }
      for (const artifact of artifacts) {
        this.assertLeaseHeld();
        if (artifact.body.length > this.maxArtifactSize) {
          throw new CompilationError('ARTIFACT_SIZE_LIMIT_EXCEEDED');
        }
        await this.storage.put(
          Readable.from(artifact.body),
          artifact.descriptor.storageKey,
          artifact.descriptor.mediaType,
          artifact.body.length,
        );
        storedKeys.push(artifact.descriptor.storageKey);
        await this.verifyStoredArtifact(artifact.descriptor);
      }
      const manifest = {
        schemaVersion: 1,
        compilerVersion: COMPILER_VERSION,
        configurationVersion: compilation.configurationVersion,
        inputChecksum: compilation.inputChecksum,
        sourceSha256: input.sourceSha256,
        handwritingAssetSha256: input.handwritingAsset.sha256,
        pageCount: layout.pages.length,
        artifacts: artifacts.map(({ descriptor }) => ({
          kind: descriptor.kind,
          pageNumber: descriptor.pageNumber,
          toolId: descriptor.toolId,
          sha256: descriptor.sha256,
          sizeBytes: descriptor.sizeBytes,
          mediaType: descriptor.mediaType,
          schemaVersion: descriptor.schemaVersion,
        })),
        statistics: toolpath.statistics,
        estimate: toolpath.estimate,
        warnings: normalized.warnings,
        errors: [],
        productionNcAvailable: false,
      };
      const manifestChecksum = sha256(stableJson(manifest));
      this.addJsonArtifact(
        artifacts,
        compilation,
        'manifest.json',
        CompilationArtifactKind.MANIFEST,
        manifest,
      );
      const manifestArtifact = artifacts.at(-1);
      if (manifestArtifact === undefined)
        throw new CompilationError('MANIFEST_GENERATION_FAILED');
      if (manifestArtifact.body.length > this.maxArtifactSize) {
        throw new CompilationError('ARTIFACT_SIZE_LIMIT_EXCEEDED');
      }
      await this.storage.put(
        Readable.from(manifestArtifact.body),
        manifestArtifact.descriptor.storageKey,
        manifestArtifact.descriptor.mediaType,
        manifestArtifact.body.length,
      );
      storedKeys.push(manifestArtifact.descriptor.storageKey);
      await this.verifyStoredArtifact(manifestArtifact.descriptor);
      this.assertLeaseHeld();
      await this.prisma.$transaction(async (transaction) => {
        // Still ours? A redeploy may have handed the job to another process.
        const owned = await transaction.compilationJob.updateMany({
          where: {
            id: candidate.id,
            status: CompilationJobStatus.PROCESSING,
            lockedAt: lease.lockedAt,
          },
          data: { heartbeatAt: new Date() },
        });
        if (owned.count !== 1) {
          throw new CompilationInterruptedError('lease-lost');
        }
        const stillRunning = await transaction.compilation.findUnique({
          where: { id: compilation.id },
          select: { status: true },
        });
        if (stillRunning?.status !== CompilationStatus.RUNNING) {
          throw new CompilationError('COMPILATION_REPLACED_OR_CANCELLED');
        }
        await transaction.compilationArtifact.createMany({
          data: artifacts.map(({ descriptor }) => ({
            id: randomUUID(),
            compilationId: compilation.id,
            kind: descriptor.kind,
            pageNumber: descriptor.pageNumber,
            toolId: descriptor.toolId,
            storageKey: descriptor.storageKey,
            sha256: descriptor.sha256,
            sizeBytes: BigInt(descriptor.sizeBytes),
            mediaType: descriptor.mediaType,
            schemaVersion: descriptor.schemaVersion,
          })),
        });
        const completedAt = new Date();
        await transaction.compilation.update({
          where: { id: compilation.id },
          data: {
            status: CompilationStatus.COMPLETED,
            statistics: toolpath.statistics as unknown as Prisma.InputJsonValue,
            warnings: normalized.warnings as unknown as Prisma.InputJsonValue,
            result: {
              schemaVersion: 1,
              compilationId: compilation.id,
              inputChecksum: compilation.inputChecksum,
              compilerVersion: COMPILER_VERSION,
              configurationVersion: compilation.configurationVersion,
              sourceFileId: compilation.sourceFileId,
              sourceSha256: input.sourceSha256,
              documentAnalysisId: compilation.documentAnalysisId,
              handwritingAssetVersion: input.handwritingAsset.version,
              handwritingAssetSha256: input.handwritingAsset.sha256,
              pageCount: layout.pages.length,
              artifacts: artifacts.map(({ descriptor }) => descriptor),
              statistics: toolpath.statistics,
              estimate: toolpath.estimate,
              validation: {
                geometry: 'VALID',
                toolpath: 'VALID',
                productionNcAbsent: true,
              },
              warnings: normalized.warnings,
              errors: [],
              manifestChecksum,
              completedAt: completedAt.toISOString(),
            } as unknown as Prisma.InputJsonValue,
            completedAt,
          },
        });
        await transaction.compilationJob.update({
          where: { id: candidate.id },
          data: {
            status: CompilationJobStatus.COMPLETED,
            lockedAt: null,
            heartbeatAt: completedAt,
          },
        });
        await transaction.orderEvent.create({
          data: {
            orderId: compilation.orderId,
            type: 'COMPILATION_COMPLETED',
            actorKind: 'SYSTEM',
            idempotencyKey: `compilation:${compilation.id}:completed`,
            metadata: { compilationId: compilation.id, manifestChecksum },
          },
        });
        // Production consumes this to notify the admin (and, behind
        // PRODUCTION_AUTO_NC_ENABLED, to generate NC automatically).
        await transaction.outboxMessage.create({
          data: {
            eventType: 'compilation.completed.v1',
            aggregateType: 'Compilation',
            aggregateId: compilation.id,
            idempotencyKey: `outbox:compilation:completed:${compilation.id}`,
            payload: {
              orderId: compilation.orderId,
              compilationId: compilation.id,
            },
          },
        });
      });
    } catch (error) {
      const interrupted =
        error instanceof CompilationInterruptedError
          ? error.reason
          : lease.interrupted;
      if (interrupted !== null) {
        // Not a failure of the document: the job is (or will be) run again,
        // by this or another process. Its artifacts live under the same keys
        // the next run writes, so they are left in place.
        lease.interrupted ??= interrupted;
        this.logger.info(
          {
            compilationId: candidate.compilationId,
            reason: interrupted,
          },
          'Compilation interrupted; it will be run again',
        );
        return;
      }
      this.logger.warn(
        {
          errorCode: 'COMPILATION_FAILED',
          compilationId: candidate.compilationId,
          attempt: candidate.attempts + 1,
          failureCode:
            error instanceof CompilationError ? error.code : undefined,
          ...describeWorkerError(error),
        },
        'Compilation failed',
      );
      await Promise.all(
        storedKeys.map((key) =>
          this.storage.delete(key).catch(() => undefined),
        ),
      );
      await this.fail(lease, candidate.attempts + 1, error);
    } finally {
      clearInterval(heartbeat);
      if (this.lease === lease) this.lease = null;
      await rm(directory, { recursive: true, force: true });
    }
  }

  private assertLeaseHeld(): void {
    const reason = this.lease?.interrupted ?? null;
    if (reason !== null) throw new CompilationInterruptedError(reason);
  }

  private async beat(lease: JobLease): Promise<void> {
    if (lease.interrupted !== null) return;
    try {
      const updated = await this.prisma.compilationJob.updateMany({
        where: {
          id: lease.jobId,
          status: CompilationJobStatus.PROCESSING,
          lockedAt: lease.lockedAt,
        },
        data: { heartbeatAt: new Date() },
      });
      if (updated.count === 0 && lease.interrupted === null) {
        lease.interrupted = 'lease-lost';
      }
    } catch {
      // A missed beat is fine: the lease is long enough for several.
    }
  }

  /** Hands a job back to the queue without spending an attempt. */
  private async release(lease: JobLease): Promise<boolean> {
    return this.prisma.$transaction(async (transaction) => {
      const job = await transaction.compilationJob.updateMany({
        where: {
          id: lease.jobId,
          status: CompilationJobStatus.PROCESSING,
          lockedAt: lease.lockedAt,
        },
        data: {
          status: CompilationJobStatus.PENDING,
          attempts: { decrement: 1 },
          availableAt: new Date(),
          lockedAt: null,
          heartbeatAt: null,
          lastErrorCode: 'COMPILATION_INTERRUPTED_BY_SHUTDOWN',
        },
      });
      if (job.count !== 1) return false;
      await transaction.compilation.updateMany({
        where: { id: lease.compilationId, status: CompilationStatus.RUNNING },
        data: { status: CompilationStatus.QUEUED },
      });
      return true;
    });
  }

  /**
   * Jobs abandoned too many times are failed together with their compilation:
   * a compilation left RUNNING would block every new one for the order
   * (compilations_one_active_per_order).
   */
  private async failExhaustedJobs(
    abandoned: Prisma.CompilationJobWhereInput,
  ): Promise<void> {
    const exhausted = await this.prisma.compilationJob.findMany({
      where: { ...abandoned, attempts: { gte: MAX_JOB_ATTEMPTS } },
      select: { id: true, compilationId: true },
    });
    for (const job of exhausted) {
      await this.prisma.$transaction(async (transaction) => {
        const failed = await transaction.compilationJob.updateMany({
          where: { id: job.id, ...abandoned },
          data: {
            status: CompilationJobStatus.FAILED,
            lockedAt: null,
            heartbeatAt: null,
            lastErrorCode: 'COMPILATION_JOB_LEASE_EXHAUSTED',
          },
        });
        if (failed.count !== 1) return;
        await transaction.compilation.updateMany({
          where: {
            id: job.compilationId,
            status: {
              in: [CompilationStatus.QUEUED, CompilationStatus.RUNNING],
            },
          },
          data: {
            status: CompilationStatus.FAILED,
            failureCode: 'COMPILATION_JOB_LEASE_EXHAUSTED',
            completedAt: new Date(),
          },
        });
      });
    }
  }

  private addJsonArtifact(
    artifacts: PendingArtifact[],
    compilation: { id: string; orderId: string },
    filename: string,
    kind: CompilationArtifactKind,
    value: unknown,
    pageNumber: number | null = null,
    toolId: string | null = null,
  ): void {
    this.addArtifact(
      artifacts,
      compilation,
      filename,
      kind,
      Buffer.from(stableJson(value)),
      'application/json',
      pageNumber,
      toolId,
    );
  }

  private addArtifact(
    artifacts: PendingArtifact[],
    compilation: { id: string; orderId: string },
    filename: string,
    kind: CompilationArtifactKind,
    body: Buffer,
    mediaType: string,
    pageNumber: number | null,
    toolId: string | null = null,
  ): void {
    const storageKey = `orders/${compilation.orderId}/compilations/${compilation.id}/${filename}`;
    artifacts.push({
      body,
      descriptor: {
        kind,
        pageNumber,
        toolId,
        storageKey,
        sha256: sha256(body),
        sizeBytes: body.length,
        mediaType,
        schemaVersion: 1,
      },
    });
  }

  private async fail(
    lease: JobLease,
    attempts: number,
    error: unknown,
  ): Promise<void> {
    const compilationError = error instanceof CompilationError ? error : null;
    const retry =
      (compilationError === null || compilationError.retryable) &&
      attempts < MAX_JOB_ATTEMPTS;
    const code = compilationError?.code ?? 'COMPILATION_TRANSIENT_ERROR';
    await this.prisma.$transaction(async (transaction) => {
      const job = await transaction.compilationJob.updateMany({
        where: {
          id: lease.jobId,
          status: CompilationJobStatus.PROCESSING,
          lockedAt: lease.lockedAt,
        },
        data: retry
          ? {
              status: CompilationJobStatus.PENDING,
              lockedAt: null,
              heartbeatAt: null,
              lastErrorCode: code,
              availableAt: new Date(Date.now() + 10_000),
            }
          : {
              status: CompilationJobStatus.FAILED,
              lockedAt: null,
              heartbeatAt: null,
              lastErrorCode: code,
            },
      });
      // Another process owns the job now: its outcome decides the status.
      if (job.count !== 1) return;
      await transaction.compilation.updateMany({
        where: {
          id: lease.compilationId,
          status: CompilationStatus.RUNNING,
        },
        data: retry
          ? {
              status: CompilationStatus.QUEUED,
              failureCode: code,
              failureDetails: { retrying: true },
            }
          : {
              status: CompilationStatus.FAILED,
              failureCode: code,
              failureDetails: compilationError?.sourceReference
                ? { sourceReference: compilationError.sourceReference }
                : {},
              completedAt: new Date(),
            },
      });
    });
  }

  private async verifyStoredArtifact(
    descriptor: ArtifactDescriptor,
  ): Promise<void> {
    const metadata = await this.storage.stat(descriptor.storageKey);
    if (
      metadata === null ||
      metadata.size !== descriptor.sizeBytes ||
      (metadata.contentType !== undefined &&
        metadata.contentType !== descriptor.mediaType)
    ) {
      throw new CompilationError('ARTIFACT_STORAGE_MISMATCH', undefined, true);
    }
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of await this.storage.openReadStream(
      descriptor.storageKey,
    )) {
      const buffer = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(String(chunk));
      size += buffer.length;
      if (size > descriptor.sizeBytes) {
        throw new CompilationError(
          'ARTIFACT_STORAGE_MISMATCH',
          undefined,
          true,
        );
      }
      hash.update(buffer);
    }
    if (
      size !== descriptor.sizeBytes ||
      hash.digest('hex') !== descriptor.sha256
    ) {
      throw new CompilationError('ARTIFACT_STORAGE_MISMATCH', undefined, true);
    }
  }

  private assertWithinTimeout(startedAt: number): void {
    this.assertLeaseHeld();
    if (Date.now() - startedAt > this.timeoutMs) {
      throw new CompilationError('COMPILATION_TIMEOUT', undefined, true);
    }
  }
}
