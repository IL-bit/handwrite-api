import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PDFDocument } from 'pdf-lib';
import type { EnvironmentVariables } from '../../../config/app.config.js';
import type {
  DocumentRenderer,
  RenderResult,
} from './document-renderer.port.js';

const execFileAsync = promisify(execFile);
const MAX_PDF_BYTES = 100_000_000;

export class DocumentRenderError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

@Injectable()
export class LibreOfficeDocumentRenderer implements DocumentRenderer {
  private readonly executable: string;
  private readonly timeout: number;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    this.executable = config.get('LIBREOFFICE_PATH', { infer: true });
    this.timeout = config.get('LIBREOFFICE_TIMEOUT_MS', { infer: true });
  }

  async render(path: string): Promise<RenderResult> {
    const outputDirectory = await mkdtemp(join(tmpdir(), 'handwrite-render-'));
    try {
      let version = 'unknown';
      try {
        const versionResult = await execFileAsync(
          this.executable,
          ['--version'],
          {
            timeout: Math.min(this.timeout, 10_000),
            windowsHide: true,
            maxBuffer: 64 * 1024,
          },
        );
        version = versionResult.stdout.trim().slice(0, 128);
      } catch {
        throw new DocumentRenderError('RENDERER_UNAVAILABLE');
      }
      try {
        await execFileAsync(
          this.executable,
          [
            '--headless',
            '--nologo',
            '--nodefault',
            '--nofirststartwizard',
            `-env:UserInstallation=${pathToFileURL(join(outputDirectory, 'profile')).href}`,
            '--convert-to',
            'pdf',
            '--outdir',
            outputDirectory,
            path,
          ],
          {
            timeout: this.timeout,
            windowsHide: true,
            maxBuffer: 1024 * 1024,
            env: {
              PATH: process.env.PATH,
              SystemRoot: process.env.SystemRoot,
              WINDIR: process.env.WINDIR,
              LANG: process.env.LANG,
              TEMP: outputDirectory,
              TMP: outputDirectory,
            },
          },
        );
      } catch (error) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'killed' in error &&
          error.killed === true
        ) {
          throw new DocumentRenderError('RENDERER_TIMEOUT');
        }
        throw new DocumentRenderError('RENDERER_FAILED');
      }
      const pdfPath = join(outputDirectory, `${basename(path, '.docx')}.pdf`);
      const outputStat = await stat(pdfPath).catch(() => null);
      if (outputStat === null || outputStat.size === 0) {
        throw new DocumentRenderError('RENDERER_NO_OUTPUT');
      }
      if (outputStat.size > MAX_PDF_BYTES) {
        throw new DocumentRenderError('RENDERER_OUTPUT_TOO_LARGE');
      }
      const pdf = await PDFDocument.load(await readFile(pdfPath), {
        ignoreEncryption: false,
        updateMetadata: false,
      }).catch(() => null);
      if (pdf === null || pdf.getPageCount() < 1) {
        throw new DocumentRenderError('RENDERER_INVALID_PDF');
      }
      return {
        pageCount: pdf.getPageCount(),
        rendererName: 'LibreOffice',
        rendererVersion: version,
      };
    } finally {
      await rm(outputDirectory, { recursive: true, force: true });
    }
  }
}
