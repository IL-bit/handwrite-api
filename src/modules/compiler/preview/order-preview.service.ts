import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import {
  CompilerConfigurationStatus,
  DocumentAnalysisStatus,
  HandwritingAssetStatus,
  HandwritingProfileStatus,
  HandwritingProfileType,
  OrderFileStatus,
  OrderFileType,
} from '../../../generated/prisma/enums.js';
import type { EnvironmentVariables } from '../../../config/app.config.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { STORAGE_PORT, type StoragePort } from '../../storage/storage.port.js';
import { DocxValidatorService } from '../../document-processing/docx-validator.service.js';
import {
  mediaFormatOf,
  type MediaFormat,
  pageGeometryForMedia,
} from '../../document-processing/paper-size.js';
import { plotterMarginsFor } from '../compilation-application.service.js';
import type {
  CompilationInput,
  CompilationWarning,
  ContentCategory,
} from '../compilation.types.js';
import {
  COMPILER_VERSION,
  PARSER_VERSION,
  configurationChecksum,
  parseCompilerConfiguration,
  sha256,
  stableJson,
} from '../compiler-configuration.js';
import { DocumentNormalizer } from '../document/document-normalizer.js';
import {
  HandwritingEngine,
  parseHandwritingAsset,
} from '../handwriting/handwriting-engine.js';
import { assetSupportsCursive } from '../handwriting/cursive.js';
import { PageLayoutEngine } from '../layout/page-layout.engine.js';
import { renderPagePng } from './png-page.renderer.js';

/** Every category writes with the same pen in the picture. */
const PREVIEW_TOOL = 'preview';
const ALL_CATEGORIES: ContentCategory[] = [
  'MAIN_TEXT',
  'HEADINGS',
  'LABELS',
  'EMPHASIS',
  'DRAWINGS',
];

export interface OrderPagePreview {
  png: Buffer;
  /** Name of the handwriting the picture is written with. */
  handwritingName: string;
  /** The order's handwriting is absent or not ready: a catalog one was used. */
  defaultHandwriting: boolean;
  /** Sheet the page is drawn on, for the client. */
  pageFormat: string;
  pageCount: number;
  /** What the pen writes differently from Word, for the client. */
  notes: string[];
}

/** The sheet of the picture in the client's words. */
export function previewPageFormat(
  mediaFormat: MediaFormat,
  sizeMm: { width: number; height: number },
): string {
  if (mediaFormat === 'A5') {
    return `A5, в клетку (показана область письма ${sizeMm.width} × ${sizeMm.height} мм, поля листа — за её краем)`;
  }
  return Math.max(sizeMm.width, sizeMm.height) > 300 ? 'A3' : 'A4';
}

function warningCount(warnings: CompilationWarning[], code: string): number {
  return warnings.reduce(
    (sum, warning) =>
      warning.code === code && typeof warning.parameters?.count === 'number'
        ? sum + warning.parameters.count
        : sum,
    0,
  );
}

/** The simplifications of the whole document, in the client's words. */
export function previewNotes(warnings: CompilationWarning[]): string[] {
  const notes: string[] = [];
  const tables = warningCount(warnings, 'TABLES_WRITTEN_AS_TEXT');
  if (tables > 0) {
    notes.push(
      `📋 Вложенные таблицы (${tables} шт.) — таблица внутри ячейки — будут написаны построчно внутри своей ячейки.`,
    );
  }
  const equations = warningCount(warnings, 'EQUATIONS_WRITTEN_AS_TEXT');
  if (equations > 0) {
    notes.push(
      `🧮 Формулы (${equations} шт.) будут написаны в одну строку: дроби через «/», степени и индексы мелко над/под строкой.`,
    );
  }
  const shapes = warningCount(warnings, 'UNDRAWABLE_OBJECTS_SKIPPED');
  if (shapes > 0) {
    notes.push(
      `⚠️ Фигуры и диаграммы Word (${shapes} шт.: линии, рамки, стрелки) плоттер не рисует — они будут пропущены. Картинки рисуются.`,
    );
  }
  const pictures = warningCount(warnings, 'UNREADABLE_PICTURES_SKIPPED');
  if (pictures > 0) {
    notes.push(
      `⚠️ Картинки в формате, который плоттер не читает (${pictures} шт.: EMF, WMF, GIF и т. п.), будут пропущены. Вставьте их в Word как PNG или JPEG.`,
    );
  }
  if (warningCount(warnings, 'FIELDS_WRITTEN_AS_TEXT') > 0) {
    notes.push(
      '🔢 Поля Word (номера страниц, даты, оглавление) будут написаны так, как их показывает Word; номера страниц в оглавлении могут не совпасть с рукописными.',
    );
  }
  if (warningCount(warnings, 'SECTIONS_MERGED') > 0) {
    notes.push(
      '📄 Разделы документа будут написаны на одном формате листа; разрыв раздела — с новой страницы.',
    );
  }
  const missing = warnings.find(
    (warning) => warning.code === 'MISSING_GLYPHS_REPLACED',
  );
  const characters = missing?.parameters?.characters;
  if (typeof characters === 'string') {
    notes.push(
      `❓ Этих символов нет в почерке, вместо них будет «?»: ${characters}.`,
    );
  }
  return notes;
}

/**
 * The first page of an order's current DOCX written by the real compiler
 * (same layout and handwriting engine as production) and drawn as a PNG.
 * Read-only: nothing is stored and no compilation record is created, so it
 * can run before payment, as often as the client asks.
 */
@Injectable()
export class OrderPreviewService {
  private readonly tempRoot: string;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    private readonly validator: DocxValidatorService,
    private readonly normalizer: DocumentNormalizer,
    private readonly layoutEngine: PageLayoutEngine,
    private readonly handwritingEngine: HandwritingEngine,
    config: ConfigService<EnvironmentVariables, true>,
    @InjectPinoLogger(OrderPreviewService.name)
    private readonly logger: PinoLogger,
  ) {
    this.tempRoot = resolve(
      config.get('COMPILER_TEMP_DIRECTORY', { infer: true }) || tmpdir(),
    );
  }

  /** null when the order has nothing to preview yet (or it cannot be drawn). */
  async renderFirstPage(orderId: string): Promise<OrderPagePreview | null> {
    try {
      return await this.render(orderId);
    } catch (error) {
      this.logger.warn(
        {
          orderId,
          errorCode: 'ORDER_PREVIEW_FAILED',
          errorClass: error instanceof Error ? error.name : typeof error,
          errorMessage:
            error instanceof Error ? error.message.slice(0, 300) : undefined,
        },
        'Order page preview failed',
      );
      return null;
    }
  }

  private async render(orderId: string): Promise<OrderPagePreview | null> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        selectedMediaType: { select: { code: true, metadata: true } },
        handwritingProfile: { select: { status: true } },
      },
    });
    if (order === null) return null;
    const source = await this.prisma.orderFile.findFirst({
      where: {
        orderId,
        type: OrderFileType.SOURCE_DOCX,
        status: OrderFileStatus.READY,
        isCurrent: true,
      },
    });
    if (source === null) return null;
    const analysis = await this.prisma.documentAnalysis.findFirst({
      where: {
        orderId,
        orderFileId: source.id,
        status: DocumentAnalysisStatus.COMPLETED,
      },
      orderBy: { version: 'desc' },
    });
    if (analysis === null || analysis.pageCount === null) return null;

    const ownFont =
      order.handwritingProfileId === null
        ? null
        : await this.handwritingFor(order.handwritingProfileId);
    // a custom handwriting still being prepared has no letters to draw yet
    const useDefault =
      ownFont === null &&
      (order.handwritingProfile === null ||
        order.handwritingProfile.status === HandwritingProfileStatus.DRAFT);
    const font = useDefault ? await this.handwritingFor(null) : ownFont;
    if (font === null) return null;
    const configurationRecord =
      await this.prisma.compilerConfigurationVersion.findFirst({
        where: { status: CompilerConfigurationStatus.ACTIVE },
        orderBy: { version: 'desc' },
      });
    if (configurationRecord === null) return null;
    const configuration = parseCompilerConfiguration(
      configurationRecord.configuration,
    );
    if (configurationChecksum(configuration) !== configurationRecord.checksum) {
      return null;
    }

    const mediaMetadata = order.selectedMediaType?.metadata ?? null;
    const pageGeometry = pageGeometryForMedia(mediaMetadata);
    const plotterMarginsMm = await plotterMarginsFor(
      this.prisma,
      order.selectedMediaType?.code ?? order.mediaType ?? null,
      mediaFormatOf(mediaMetadata),
    );
    const input: CompilationInput = {
      schemaVersion: 1,
      compilationId: `preview-${orderId}`,
      orderId,
      orderVersion: order.version,
      sourceFileId: source.id,
      sourceSha256: source.sha256,
      documentAnalysisId: analysis.id,
      documentAnalysisVersion: analysis.version,
      parserVersion: PARSER_VERSION,
      renderer: {
        name: analysis.rendererName ?? 'preview',
        version: analysis.rendererVersion ?? COMPILER_VERSION,
      },
      pageCount: analysis.pageCount,
      paperSizes: analysis.paperSizes,
      contentCategories: ALL_CATEGORIES,
      handwritingProfileId: font.profileId,
      handwritingAsset: {
        id: font.assetId,
        version: font.version,
        sha256: font.sha256,
      },
      toolsByCategory: Object.fromEntries(
        ALL_CATEGORIES.map((category) => [category, PREVIEW_TOOL]),
      ),
      density: { glyphHeightMm: 5, letterSpacingMm: 0.6 },
      compilerConfiguration: {
        id: configurationRecord.id,
        version: configurationRecord.version,
        checksum: configurationRecord.checksum,
      },
      ...(plotterMarginsMm === null ? {} : { plotterMarginsMm }),
      ...(pageGeometry === null
        ? {}
        : {
            pageGeometry: {
              ...pageGeometry,
              ...(pageGeometry.grid === undefined
                ? {}
                : { grid: { ...pageGeometry.grid } }),
            },
          }),
      // the style follows the handwriting, as in the compilation
      ...(assetSupportsCursive(font.asset)
        ? { writingStyle: 'CURSIVE' as const }
        : {}),
      createdAt: new Date(0).toISOString(),
    };

    await mkdir(this.tempRoot, { recursive: true });
    const directory = await mkdtemp(join(this.tempRoot, 'handwrite-preview-'));
    try {
      const sourcePath = join(directory, 'source.docx');
      await pipeline(
        await this.storage.openReadStream(source.storageKey),
        createWriteStream(sourcePath, { flags: 'wx' }),
      );
      const validated = await this.validator.validateFile(sourcePath);
      const normalized = this.normalizer.normalize(validated, source.sha256);
      const layout = this.layoutEngine.layout(
        normalized,
        font.asset,
        configuration,
        input,
        true,
      );
      const firstPage = layout.pages[0];
      if (firstPage === undefined) return null;
      const groups = this.handwritingEngine.vectorize(
        { ...layout, pages: [firstPage] },
        font.asset,
        sha256(stableJson({ orderId, sourceSha256: source.sha256 })),
      );
      const png = renderPagePng(firstPage, groups, {
        // ~1100 px across an A4 sheet: sharp in Telegram, small to send
        pxPerMm: Math.min(8, 1100 / firstPage.sizeMm.width),
        penWidthMm: 0.45,
        ...(pageGeometry?.grid === undefined ? {} : { gridCellMm: 5 }),
      });
      return {
        png,
        handwritingName: font.name,
        defaultHandwriting: useDefault,
        pageFormat: previewPageFormat(
          mediaFormatOf(mediaMetadata),
          firstPage.sizeMm,
        ),
        pageCount: layout.pages.length,
        notes: previewNotes(layout.warnings),
      };
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(
        () => undefined,
      );
    }
  }

  /** The order's handwriting, or the oldest ready catalog one. */
  private async handwritingFor(profileId: string | null) {
    const asset = await this.prisma.handwritingAsset.findFirst({
      where: {
        status: HandwritingAssetStatus.ACTIVE,
        profile: {
          status: HandwritingProfileStatus.ACTIVE,
          ...(profileId === null
            ? {
                type: HandwritingProfileType.PRESET,
                ownerId: null,
                deletedAt: null,
              }
            : { id: profileId }),
        },
      },
      orderBy:
        profileId === null
          ? [{ profile: { createdAt: 'asc' } }, { version: 'desc' }]
          : { version: 'desc' },
      include: { profile: { select: { id: true, name: true } } },
    });
    if (asset === null) return null;
    const parsed = parseHandwritingAsset(asset.data);
    if (sha256(stableJson(parsed)) !== asset.sha256) return null;
    return {
      profileId: asset.profile.id,
      name: asset.profile.name,
      assetId: asset.id,
      version: asset.version,
      sha256: asset.sha256,
      asset: parsed,
    };
  }
}
