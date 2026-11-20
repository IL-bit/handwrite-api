import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import {
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { parseHandwritingAsset } from '../compiler/handwriting/handwriting-engine.js';
import type { HandwritingAsset } from '../compiler/compilation.types.js';
import { STORAGE_PORT, type StoragePort } from '../storage/storage.port.js';

const execFileAsync = promisify(execFile);
const MAX_RESULT_BYTES = 8_000_000;
const MAX_PREVIEW_BYTES = 10_000_000;

interface WorkerFailure {
  status: 'FAILED';
  errorCode: string;
  message?: string;
  details?: Record<string, unknown>;
}

export interface HandwritingQualityProblem {
  /** null for document-level problems (page count, empty cells share). */
  page: number | null;
  character: string | null;
  code: string;
}

export interface HandwritingQualityReport {
  schemaVersion: 1;
  templateVersion: string;
  reference: string;
  pageCount: number;
  glyphCount: number;
  requiredGlyphCount: number;
  missingGlyphs: string[];
  problems: HandwritingQualityProblem[];
}

export interface HandwritingPrecheckReport {
  schemaVersion: 1;
  templateVersion: string;
  reference: string;
  pageCount: number;
  expectedPageCount: number;
  problems: HandwritingQualityProblem[];
}

export type HandwritingPrecheckResult =
  | { status: 'OK'; report: HandwritingPrecheckReport }
  | { status: 'NEEDS_CORRECTION'; report: HandwritingPrecheckReport };

export type HandwritingProcessingResult =
  | { status: 'NEEDS_CORRECTION'; report: HandwritingQualityReport }
  | {
      status: 'WAITING_FOR_USER_APPROVAL';
      report: HandwritingQualityReport;
      asset: HandwritingAsset;
      preview: Buffer;
    };

@Injectable()
export class HandwritingProcessingEngine {
  private readonly enabled: boolean;
  private readonly pythonPath: string;
  private readonly scriptPath: string;
  private readonly timeoutMs: number;
  private readonly precheckTimeoutMs: number;
  private readonly tempDirectory: string;
  private readonly templateFontPath?: string;

  constructor(
    private readonly config: ConfigService<EnvironmentVariables, true>,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
  ) {
    this.enabled = config.get('HANDWRITING_ENGINE_ENABLED', { infer: true });
    this.pythonPath = config.get('HANDWRITING_PYTHON_PATH', { infer: true });
    const configuredScript = config.get('HANDWRITING_ENGINE_SCRIPT_PATH', {
      infer: true,
    });
    this.scriptPath = isAbsolute(configuredScript)
      ? configuredScript
      : resolve(process.cwd(), configuredScript);
    this.timeoutMs = config.get('HANDWRITING_PROCESSING_TIMEOUT_MS', {
      infer: true,
    });
    this.precheckTimeoutMs =
      config.get('HANDWRITING_PRECHECK_TIMEOUT_MS', { infer: true }) ?? 120_000;
    this.templateFontPath = config.get('HANDWRITING_TEMPLATE_FONT_PATH', {
      infer: true,
    });
    this.tempDirectory =
      config.get('HANDWRITING_TEMP_DIRECTORY', { infer: true }) || tmpdir();
  }

  static reference(profileId: string): string {
    return createHash('sha256')
      .update(profileId)
      .digest('hex')
      .slice(0, 16)
      .toUpperCase();
  }

  async health(): Promise<void> {
    this.assertEnabled();
    await this.run(['health']);
  }

  /** `style`: «печатный» (`print`) or «пропись» (`cursive`) blank. */
  async generateTemplate(
    profileId: string,
    style: 'print' | 'cursive' = 'print',
  ): Promise<Buffer> {
    this.assertEnabled();
    return this.inWorkspace(async (directory) => {
      const output = resolve(directory, 'template.pdf');
      await this.run([
        'generate-template',
        '--reference',
        HandwritingProcessingEngine.reference(profileId),
        '--output',
        output,
        '--style',
        style,
      ]);
      return this.readLimited(output, 20_000_000);
    });
  }

  /**
   * Fast template check before payment: QR reference, page markers, page
   * count and order. Never extracts glyphs and never builds an SFF asset.
   */
  async precheck(
    storageKey: string,
    profileId: string,
  ): Promise<HandwritingPrecheckResult> {
    this.assertEnabled();
    return this.inWorkspace(async (directory) => {
      const input = resolve(directory, 'submission.pdf');
      const report = resolve(directory, 'precheck.json');
      await pipeline(
        await this.storage.openReadStream(storageKey),
        createWriteStream(input, { flags: 'wx' }),
      );
      const output = await this.run(
        [
          'precheck',
          '--input',
          input,
          '--reference',
          HandwritingProcessingEngine.reference(profileId),
          '--output-report',
          report,
        ],
        this.precheckTimeoutMs,
      );
      if (output.status !== 'OK' && output.status !== 'NEEDS_CORRECTION') {
        throw new ServiceUnavailableException(
          'Unknown handwriting precheck result',
        );
      }
      return {
        status: output.status,
        report: this.precheckReport(
          JSON.parse(
            (await this.readLimited(report, MAX_RESULT_BYTES)).toString('utf8'),
          ),
        ),
      };
    });
  }

  async process(
    storageKey: string,
    profileId: string,
  ): Promise<HandwritingProcessingResult> {
    this.assertEnabled();
    return this.inWorkspace(async (directory) => {
      const input = resolve(directory, 'submission.pdf');
      const sff = resolve(directory, 'font.sff.json');
      const preview = resolve(directory, 'preview.png');
      const report = resolve(directory, 'report.json');
      await pipeline(
        await this.storage.openReadStream(storageKey),
        createWriteStream(input, { flags: 'wx' }),
      );
      const output = await this.run([
        'process',
        '--input',
        input,
        '--reference',
        HandwritingProcessingEngine.reference(profileId),
        '--output-sff',
        sff,
        '--output-preview',
        preview,
        '--output-report',
        report,
      ]);
      if (output.status === 'FAILED')
        this.fail(output as unknown as WorkerFailure);
      const quality = this.qualityReport(
        JSON.parse(
          (await this.readLimited(report, MAX_RESULT_BYTES)).toString('utf8'),
        ),
      );
      if (output.status === 'NEEDS_CORRECTION') {
        return { status: 'NEEDS_CORRECTION', report: quality };
      }
      if (output.status !== 'WAITING_FOR_USER_APPROVAL') {
        throw new ServiceUnavailableException(
          'Unknown handwriting worker result',
        );
      }
      const asset = parseHandwritingAsset(
        JSON.parse(
          (await this.readLimited(sff, MAX_RESULT_BYTES)).toString('utf8'),
        ),
      );
      return {
        status: 'WAITING_FOR_USER_APPROVAL',
        report: quality,
        asset,
        preview: await this.readLimited(preview, MAX_PREVIEW_BYTES),
      };
    });
  }

  private async run(
    arguments_: string[],
    timeoutMs = this.timeoutMs,
  ): Promise<Record<string, unknown>> {
    let stdout: string;
    try {
      ({ stdout } = await execFileAsync(
        this.pythonPath,
        [this.scriptPath, ...arguments_],
        {
          timeout: timeoutMs,
          maxBuffer: 1_000_000,
          windowsHide: true,
          env: {
            PATH: process.env.PATH,
            SYSTEMROOT: process.env.SYSTEMROOT,
            HANDWRITING_TEMPLATE_FONT_PATH: this.templateFontPath,
          },
        },
      ));
    } catch (error) {
      const candidate = error as { stdout?: string };
      if (typeof candidate.stdout === 'string' && candidate.stdout !== '') {
        const failure = this.parseOutput(candidate.stdout);
        if (failure.status === 'FAILED')
          this.fail(failure as unknown as WorkerFailure);
      }
      throw new ServiceUnavailableException('Handwriting worker unavailable');
    }
    const result = this.parseOutput(stdout);
    if (result.status === 'FAILED')
      this.fail(result as unknown as WorkerFailure);
    return result;
  }

  private parseOutput(stdout: string): Record<string, unknown> {
    try {
      const value = JSON.parse(stdout.trim()) as unknown;
      if (
        typeof value !== 'object' ||
        value === null ||
        typeof (value as { status?: unknown }).status !== 'string'
      ) {
        throw new Error('Invalid output');
      }
      return value as Record<string, unknown>;
    } catch {
      throw new ServiceUnavailableException(
        'Invalid handwriting worker output',
      );
    }
  }

  private fail(failure: WorkerFailure): never {
    throw new HandwritingWorkerException(failure.errorCode, failure.details);
  }

  private precheckReport(value: unknown): HandwritingPrecheckReport {
    const report = (
      typeof value === 'object' && value !== null ? value : {}
    ) as Partial<HandwritingPrecheckReport>;
    if (
      report.schemaVersion !== 1 ||
      typeof report.templateVersion !== 'string' ||
      typeof report.reference !== 'string' ||
      !Number.isSafeInteger(report.pageCount) ||
      !Number.isSafeInteger(report.expectedPageCount) ||
      !Array.isArray(report.problems) ||
      !report.problems.every(
        (problem) =>
          typeof problem === 'object' &&
          problem !== null &&
          typeof problem.code === 'string',
      )
    ) {
      throw new ServiceUnavailableException(
        'Invalid handwriting precheck report',
      );
    }
    return report as HandwritingPrecheckReport;
  }

  private qualityReport(value: unknown): HandwritingQualityReport {
    if (typeof value !== 'object' || value === null) {
      throw new ServiceUnavailableException(
        'Invalid handwriting quality report',
      );
    }
    const report = value as Partial<HandwritingQualityReport>;
    if (
      report.schemaVersion !== 1 ||
      typeof report.templateVersion !== 'string' ||
      typeof report.reference !== 'string' ||
      !Number.isSafeInteger(report.pageCount) ||
      !Number.isSafeInteger(report.glyphCount) ||
      !Number.isSafeInteger(report.requiredGlyphCount) ||
      !Array.isArray(report.missingGlyphs) ||
      !report.missingGlyphs.every((item) => typeof item === 'string') ||
      !Array.isArray(report.problems)
    ) {
      throw new ServiceUnavailableException(
        'Invalid handwriting quality report',
      );
    }
    return report as HandwritingQualityReport;
  }

  private async readLimited(path: string, limit: number): Promise<Buffer> {
    const stat = await fs.stat(path);
    if (stat.size <= 0 || stat.size > limit) {
      throw new ServiceUnavailableException(
        'Handwriting worker artifact is invalid',
      );
    }
    const body = await fs.readFile(path);
    if (body.length > limit) {
      throw new ServiceUnavailableException(
        'Handwriting worker artifact is too large',
      );
    }
    return body;
  }

  private async inWorkspace<T>(
    work: (directory: string) => Promise<T>,
  ): Promise<T> {
    await fs.mkdir(this.tempDirectory, { recursive: true });
    const directory = await fs.mkdtemp(
      resolve(this.tempDirectory, 'handwriting-'),
    );
    try {
      return await work(directory);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  }

  private assertEnabled(): void {
    if (!this.enabled) {
      throw new ServiceUnavailableException('Handwriting engine is disabled');
    }
  }
}

export class HandwritingWorkerException extends Error {
  constructor(
    readonly code: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
    this.name = 'HandwritingWorkerException';
  }
}
