import { createHash } from 'node:crypto';
import {
  Injectable,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  CatalogIssueSeverity,
  CatalogIssueStatus,
  HandwritingAssetStatus,
  HandwritingProfileStatus,
  HandwritingProfileType,
  PricingConfigurationStatus,
  UserRole,
} from '../../generated/prisma/enums.js';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { PrismaService } from '../../database/prisma.service.js';
import { validatePricingRules } from '../pricing/pricing-rules.js';
import type { PricingRules } from '../pricing/pricing.types.js';
import { loadSystemHandwritingAsset } from '../compiler/handwriting/system-handwriting-assets.js';
import { SYSTEM_HANDWRITING_PROFILES } from './system-handwriting.js';
import { SUPPORTED_TOOL_PRICING_CATEGORIES } from './catalog-pricing-admin.service.js';
import { CATALOG_BOOTSTRAP_MANIFEST } from './catalog-bootstrap.manifest.js';

export interface CatalogReadinessIssue {
  code: string;
  severity: CatalogIssueSeverity;
  title: string;
  explanation: string;
  affectedClientFlow: string;
  repairAction: string;
  repairLabel: string;
  entityId?: string;
  detectedAt: Date;
  fingerprint: string;
  state?:
    | 'MISSING'
    | 'FIXED_IN_DRAFT'
    | 'PUBLISHED_BUT_ITEM_INACTIVE'
    | 'INVALID_VALUE'
    | 'READY';
  group?: 'FONTS' | 'MEDIA' | 'TOOLS' | 'DRAWINGS' | 'TARIFFS' | 'SYSTEM';
  scope?:
    | 'STANDARD_ORDER'
    | 'NOTEBOOK_ORDER'
    | 'DRAWING_ORDER'
    | 'CUSTOM_HANDWRITING_ORDER';
  draftValue?: string;
}

export interface CatalogReadinessReport {
  ready: boolean;
  checkedAt: Date;
  issues: CatalogReadinessIssue[];
}

type IssueInput = Omit<CatalogReadinessIssue, 'detectedAt' | 'fingerprint'>;

@Injectable()
export class CatalogReadinessService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private timer?: NodeJS.Timeout;
  private startupTimer?: NodeJS.Timeout;
  private readonly adminTelegramId?: string;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.adminTelegramId = config.get('TELEGRAM_ADMIN_ID', { infer: true });
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(
      () => void this.reconcile().catch(() => undefined),
      15 * 60 * 1_000,
    );
    this.timer.unref();
    this.startupTimer = setTimeout(
      () => void this.reconcile().catch(() => undefined),
      5_000,
    );
    this.startupTimer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    if (this.startupTimer !== undefined) clearTimeout(this.startupTimer);
  }

  async check(at = new Date()): Promise<CatalogReadinessReport> {
    const [published, draft, tariffs, tools, media, profiles] =
      await Promise.all([
        this.prisma.pricingConfigurationVersion.findFirst({
          where: { status: PricingConfigurationStatus.PUBLISHED },
          orderBy: { version: 'desc' },
        }),
        this.prisma.pricingConfigurationVersion.findFirst({
          where: { status: PricingConfigurationStatus.DRAFT },
          orderBy: { version: 'desc' },
        }),
        this.prisma.tariff.findMany({
          include: { versions: { orderBy: { version: 'desc' } } },
        }),
        this.prisma.tool.findMany(),
        this.prisma.mediaType.findMany(),
        this.prisma.handwritingProfile.findMany({
          where: {
            OR: [
              {
                type: HandwritingProfileType.PRESET,
                systemCode: {
                  in: SYSTEM_HANDWRITING_PROFILES.map(({ code }) => code),
                },
              },
              { type: HandwritingProfileType.CUSTOM },
            ],
          },
          include: {
            assets: {
              where: { status: HandwritingAssetStatus.ACTIVE },
              orderBy: { version: 'desc' },
            },
          },
        }),
      ]);
    const issues: CatalogReadinessIssue[] = [];
    const add = (input: IssueInput) => issues.push(this.issue(input, at));
    let rules: PricingRules | null = null;
    let draftRules: PricingRules | null = null;
    if (draft !== null) {
      try {
        draftRules = validatePricingRules(draft.rules);
      } catch {
        add({
          code: 'DRAFT_PRICING_INVALID',
          severity: CatalogIssueSeverity.WARNING,
          title: 'Черновик прайса заполнен некорректно',
          explanation: 'Изменения нельзя опубликовать до исправления правил.',
          affectedClientFlow: 'Публикация прайса',
          repairAction: 'admin:pricing:draft',
          repairLabel: '👁 Проверить изменения прайса',
          entityId: draft.id,
          state: 'INVALID_VALUE',
          group: 'SYSTEM',
        });
      }
    }
    if (published === null) {
      add({
        code: 'PUBLISHED_PRICING_MISSING',
        severity: CatalogIssueSeverity.BLOCKING,
        title: 'Нет опубликованного прайса',
        explanation:
          'Клиентский расчёт нельзя выполнить без целиком опубликованного набора правил.',
        affectedClientFlow: 'Расчёт и оформление заказа',
        repairAction: 'admin:pricing:draft',
        repairLabel: '👁 Проверить и опубликовать прайс',
      });
    } else {
      try {
        rules = validatePricingRules(published.rules);
      } catch {
        add({
          code: 'PUBLISHED_PRICING_INVALID',
          severity: CatalogIssueSeverity.BLOCKING,
          title: 'Опубликованный прайс повреждён',
          explanation:
            'Набор правил не соответствует поддерживаемой схеме расчёта.',
          affectedClientFlow: 'Расчёт заказа',
          repairAction: 'admin:pricing:draft',
          repairLabel: '👁 Проверить изменения прайса',
          entityId: published.id,
        });
      }
    }

    const activeTariffs = tariffs.filter((tariff) => tariff.isActive);
    if (tariffs.length === 0) {
      add({
        code: 'TARIFF_MISSING',
        severity: CatalogIssueSeverity.BLOCKING,
        title: 'Нет тарифа',
        explanation: 'Клиенту нечего выбрать для стандартного заказа.',
        affectedClientFlow: 'Начало заказа',
        repairAction: 'admin:tariff:new',
        repairLabel: '➕ Создать тариф',
      });
    } else if (activeTariffs.length === 0) {
      add({
        code: 'ACTIVE_TARIFF_MISSING',
        severity: CatalogIssueSeverity.BLOCKING,
        title: 'Все тарифы выключены',
        explanation: 'Ни один тариф не разрешён для новых заказов.',
        affectedClientFlow: 'Начало заказа',
        repairAction: 'admin:tariffs',
        repairLabel: '✅ Активировать тариф',
      });
    }
    for (const expected of CATALOG_BOOTSTRAP_MANIFEST.tariffs) {
      const tariff = tariffs.find(({ code }) => code === expected.code);
      const current = tariff?.versions.find(
        (version) =>
          version.validFrom <= at &&
          (version.validTo === null || version.validTo > at),
      );
      if (tariff === undefined || !tariff.isActive || current === undefined) {
        add({
          code: 'CANONICAL_TARIFF_MISSING',
          severity: CatalogIssueSeverity.BLOCKING,
          title: `Тариф ${expected.code} не готов`,
          explanation:
            'Стартовый каталог должен содержать действующую утверждённую редакцию.',
          affectedClientFlow: 'Выбор тарифа',
          repairAction: 'admin:tariffs',
          repairLabel: '📋 Проверить тарифы',
          entityId: expected.code,
          group: 'TARIFFS',
        });
        continue;
      }
      const matches =
        current.displayName === expected.displayName &&
        current.description === expected.description &&
        current.pricePerPageKgs.equals(expected.pricePerPageKgs) &&
        current.includedDrawingType === expected.includedDrawingType &&
        current.includedDrawingCount === expected.includedDrawingCount;
      const publishedPrice = rules?.tariffPricesByVersion[current.id];
      if (
        !matches ||
        (publishedPrice !== undefined &&
          publishedPrice !== expected.pricePerPageKgs)
      ) {
        add({
          code: 'CANONICAL_TARIFF_INVALID',
          severity: CatalogIssueSeverity.BLOCKING,
          title: `Условия тарифа ${expected.code} не соответствуют утверждённым`,
          explanation:
            'Восстановите актуальную immutable-версию через bootstrap.',
          affectedClientFlow: 'Выбор тарифа и расчёт',
          repairAction: 'admin:catalog:readiness',
          repairLabel: '🔄 Проверить снова',
          entityId: current.id,
          state: 'INVALID_VALUE',
          group: 'TARIFFS',
        });
      }
    }
    for (const tariff of activeTariffs) {
      const current = tariff.versions.find(
        (version) =>
          version.validFrom <= at &&
          (version.validTo === null || version.validTo > at),
      );
      if (current === undefined) {
        add({
          code: 'CURRENT_TARIFF_VERSION_MISSING',
          severity: CatalogIssueSeverity.BLOCKING,
          title: `Для тарифа ${tariff.code} нет действующих условий`,
          explanation:
            'Активному тарифу нужна редакция, действующая на текущую дату.',
          affectedClientFlow: 'Выбор тарифа',
          repairAction: `admin:tariff:view:${tariff.id}`,
          repairLabel: '➕ Создать редакцию тарифа',
          entityId: tariff.id,
        });
      } else if (
        rules !== null &&
        rules.tariffPricesByVersion[current.id] === undefined
      ) {
        const draftValue = draftRules?.tariffPricesByVersion[current.id];
        add({
          code: 'TARIFF_PRICING_RULE_MISSING',
          severity: CatalogIssueSeverity.BLOCKING,
          title:
            draftValue === undefined
              ? `Тариф ${tariff.code} не добавлен в прайс`
              : `Цена тарифа ${tariff.code} сохранена, но ещё не опубликована`,
          explanation:
            draftValue === undefined
              ? 'Действующая редакция тарифа не участвует в опубликованном расчёте.'
              : `В изменениях: ${draftValue} KGS. Клиенты продолжат видеть старый прайс до публикации.`,
          affectedClientFlow: 'Выбор тарифа и расчёт',
          repairAction:
            draftValue === undefined
              ? `admin:tariff:view:${tariff.id}`
              : 'admin:pricing:draft',
          repairLabel:
            draftValue === undefined
              ? `➕ ${tariff.code} · добавить цену`
              : '👁 Проверить и опубликовать изменения',
          entityId: current.id,
          state: draftValue === undefined ? 'MISSING' : 'FIXED_IN_DRAFT',
          group: 'TARIFFS',
          scope: 'STANDARD_ORDER',
          ...(draftValue === undefined ? {} : { draftValue }),
        });
      }
    }

    const systemByCode = new Map(
      profiles.map((profile) => [profile.systemCode, profile]),
    );
    const activeAssetChecksums: string[] = [];
    for (const expected of SYSTEM_HANDWRITING_PROFILES) {
      const profile = systemByCode.get(expected.code);
      if (
        profile === undefined ||
        profile.status !== HandwritingProfileStatus.ACTIVE
      ) {
        add({
          code: 'SYSTEM_HANDWRITING_MISSING',
          severity: CatalogIssueSeverity.BLOCKING,
          title: `${expected.name} не готов`,
          explanation: 'Обязательный системный шрифт отсутствует или выключен.',
          affectedClientFlow: 'Выбор шрифта',
          repairAction: `admin:catalog:repair-font:${expected.code}`,
          repairLabel: `✍️ Восстановить ${expected.name}`,
          entityId: expected.code,
        });
        continue;
      }
      const asset = profile.assets[0];
      if (
        asset === undefined ||
        asset.schemaVersion !== profile.formatVersion
      ) {
        add({
          code: 'SYSTEM_HANDWRITING_ASSET_MISSING',
          severity: CatalogIssueSeverity.BLOCKING,
          title: `Для ${expected.name} нет совместимого asset`,
          explanation:
            'Compiler не сможет построить траектории для выбранного шрифта.',
          affectedClientFlow: 'Компиляция заказа',
          repairAction: `admin:catalog:repair-font:${expected.code}`,
          repairLabel: `✍️ Восстановить ${expected.name}`,
          entityId: profile.id,
        });
      } else {
        activeAssetChecksums.push(asset.sha256);
        const expectedChecksum = loadSystemHandwritingAsset(
          expected.code,
        ).checksum;
        if (asset.sha256 !== expectedChecksum) {
          add({
            code: 'SYSTEM_HANDWRITING_ASSET_UNVERIFIED',
            severity: CatalogIssueSeverity.BLOCKING,
            title: `Asset ${expected.name} не соответствует release-версии`,
            explanation:
              'Активная геометрия отличается от ожидаемого локального stroke asset и требует повторной проверки.',
            affectedClientFlow: 'Компиляция заказа',
            repairAction: `admin:catalog:repair-font:${expected.code}`,
            repairLabel: `✍️ Восстановить ${expected.name}`,
            entityId: profile.id,
          });
        }
      }
      if (
        rules !== null &&
        rules.handwritingCoefficients?.[profile.id] === undefined
      ) {
        const draftValue = draftRules?.handwritingCoefficients?.[profile.id];
        add({
          code: 'SYSTEM_HANDWRITING_PRICING_MISSING',
          severity: CatalogIssueSeverity.BLOCKING,
          title:
            draftValue === undefined
              ? `Для ${expected.name} не настроена цена`
              : `Коэффициент ${expected.name} сохранён, но ещё не опубликован`,
          explanation:
            draftValue === undefined
              ? 'Укажите коэффициент: 1,00 — без изменения цены; 1,10 — плюс 10%.'
              : `В изменениях: ×${draftValue}. Клиенты продолжат видеть старый прайс до публикации.`,
          affectedClientFlow: 'Выбор шрифта и расчёт',
          repairAction:
            draftValue === undefined
              ? 'admin:pricing:rules:handwriting'
              : 'admin:pricing:draft',
          repairLabel:
            draftValue === undefined
              ? `💰 ${expected.name} · установить коэффициент`
              : '👁 Проверить и опубликовать изменения',
          entityId: profile.id,
          state: draftValue === undefined ? 'MISSING' : 'FIXED_IN_DRAFT',
          group: 'FONTS',
          scope: 'STANDARD_ORDER',
          ...(draftValue === undefined ? {} : { draftValue }),
        });
      } else if (
        rules !== null &&
        rules.handwritingCoefficients?.[profile.id] !==
          CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing.systemCoefficient
      ) {
        add({
          code: 'SYSTEM_HANDWRITING_PRICING_INVALID',
          severity: CatalogIssueSeverity.BLOCKING,
          title: `Коэффициент ${expected.name} должен быть ×1`,
          explanation: 'Системный шрифт не должен изменять стоимость заказа.',
          affectedClientFlow: 'Выбор шрифта и расчёт',
          repairAction: 'admin:pricing:rules:handwriting',
          repairLabel: `💰 Исправить ${expected.name}`,
          entityId: profile.id,
          state: 'INVALID_VALUE',
          group: 'FONTS',
        });
      }
    }
    if (
      activeAssetChecksums.length === SYSTEM_HANDWRITING_PROFILES.length &&
      new Set(activeAssetChecksums).size !== activeAssetChecksums.length
    ) {
      add({
        code: 'SYSTEM_HANDWRITING_ASSETS_SHARED',
        severity: CatalogIssueSeverity.BLOCKING,
        title: 'Inter и Montserrat используют одинаковую геометрию',
        explanation:
          'Системные варианты должны ссылаться на разные проверенные stroke assets.',
        affectedClientFlow: 'Выбор и компиляция шрифта',
        repairAction: 'admin:catalog:handwriting',
        repairLabel: '✍️ Проверить системные шрифты',
      });
    }
    if (
      rules !== null &&
      (rules.handwritingCoefficients?.CUSTOM_DEFAULT === undefined ||
        rules.customHandwritingSetupPrices?.CUSTOM_DEFAULT === undefined)
    ) {
      add({
        code: 'CUSTOM_HANDWRITING_PRICING_MISSING',
        severity: CatalogIssueSeverity.WARNING,
        title: 'Новые пользовательские шрифты нельзя выбрать',
        explanation:
          'Стандартный заказ работает, но для self-service шрифтов не опубликованы общие правила цены.',
        affectedClientFlow: 'Создание и выбор своего шрифта',
        repairAction: 'admin:pricing:rules:handwriting',
        repairLabel: '💰 Настроить свои шрифты',
      });
    } else if (
      rules !== null &&
      (rules.handwritingCoefficients?.CUSTOM_DEFAULT !==
        CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing
          .customDefaultCoefficient ||
        rules.customHandwritingSetupPrices?.CUSTOM_DEFAULT !==
          CATALOG_BOOTSTRAP_MANIFEST.handwritingPricing
            .customDefaultSetupPriceKgs)
    ) {
      add({
        code: 'CUSTOM_HANDWRITING_PRICING_INVALID',
        severity: CatalogIssueSeverity.WARNING,
        title: 'Общие правила своего почерка отличаются от утверждённых',
        explanation:
          'Ожидаются коэффициент ×1,1 и бесплатная подготовка 0 сом.',
        affectedClientFlow: 'Создание и выбор своего шрифта',
        repairAction: 'admin:pricing:rules:handwriting',
        repairLabel: '💰 Исправить свои шрифты',
        state: 'INVALID_VALUE',
        group: 'FONTS',
        scope: 'CUSTOM_HANDWRITING_ORDER',
      });
    }

    for (const item of media.filter((candidate) => candidate.kind === null)) {
      add({
        code: 'MEDIA_KIND_MISSING',
        severity: item.isActive
          ? CatalogIssueSeverity.BLOCKING
          : CatalogIssueSeverity.WARNING,
        title: `Для носителя «${item.displayName}» не задан тип`,
        explanation:
          'Администратор должен явно выбрать материал сервиса или носитель клиента; название и code не используются для догадок.',
        affectedClientFlow: 'Выбор носителя',
        repairAction: `admin:catalog:media:${item.id}`,
        repairLabel: '📄 Задать тип носителя',
        entityId: item.id,
        state: 'MISSING',
        group: 'MEDIA',
      });
    }
    const activeMedia = media.filter(
      (item) => item.isActive && item.kind !== null,
    );
    if (activeMedia.length === 0) {
      add({
        code: 'MEDIA_MISSING',
        severity: CatalogIssueSeverity.BLOCKING,
        title: 'Нет доступного носителя',
        explanation:
          'Для стандартного заказа нужен хотя бы один активный носитель.',
        affectedClientFlow: 'Выбор носителя',
        repairAction: 'admin:catalog:media',
        repairLabel: '📄 Добавить носитель',
      });
    }
    for (const item of activeMedia) {
      if (rules !== null && rules.mediaPrices?.[item.id] === undefined) {
        const draftValue = draftRules?.mediaPrices?.[item.id];
        add({
          code: 'MEDIA_PRICING_RULE_MISSING',
          severity: CatalogIssueSeverity.BLOCKING,
          title:
            draftValue === undefined
              ? `Для носителя «${item.displayName}» нет цены`
              : `Цена для «${item.displayName}» сохранена, но ещё не опубликована`,
          explanation:
            draftValue === undefined
              ? 'Нужна явная цена или утверждённое значение без доплаты.'
              : `В изменениях: ${draftValue === '0' ? 'без доплаты' : `+${draftValue} KGS`}. Клиенты продолжат видеть старый прайс до публикации.`,
          affectedClientFlow: 'Выбор носителя и расчёт',
          repairAction:
            draftValue === undefined
              ? 'admin:pricing:rules:media'
              : 'admin:pricing:draft',
          repairLabel:
            draftValue === undefined
              ? `💰 ${item.displayName} · установить цену`
              : '👁 Проверить и опубликовать изменения',
          entityId: item.id,
          state: draftValue === undefined ? 'MISSING' : 'FIXED_IN_DRAFT',
          group: 'MEDIA',
          scope:
            item.kind === 'CLIENT_NOTEBOOK'
              ? 'NOTEBOOK_ORDER'
              : 'STANDARD_ORDER',
          ...(draftValue === undefined ? {} : { draftValue }),
        });
      }
    }
    const hasSheets = activeMedia.some(
      (item) => item.kind === 'SEPARATE_SHEETS',
    );
    const hasNotebook = activeMedia.some(
      (item) => item.kind === 'CLIENT_NOTEBOOK',
    );
    if (hasSheets && !hasNotebook) {
      add({
        code: 'OPTIONAL_NOTEBOOK_MISSING',
        severity: CatalogIssueSeverity.WARNING,
        title: 'Тетрадь клиента недоступна',
        explanation: 'Стандартный заказ остаётся доступен на отдельных листах.',
        affectedClientFlow: 'Дополнительный вариант носителя',
        repairAction: 'admin:catalog:media',
        repairLabel: '📄 Добавить тетрадь',
      });
    }
    if (rules !== null && rules.urgencyCoefficients?.EXPRESS === undefined) {
      add({
        code: 'EXPRESS_PRICING_MISSING',
        severity: CatalogIssueSeverity.WARNING,
        title: 'Срочная обработка не опубликована',
        explanation:
          'Обычный срок работает. Для Express владелец должен задать коэффициент не меньше 1 и опубликовать прайс.',
        affectedClientFlow: 'Выбор срочности',
        repairAction: 'admin:pricing:urgency',
        repairLabel: '⚡ Настроить цену Express',
        group: 'SYSTEM',
        scope: 'STANDARD_ORDER',
      });
    }

    const activeTools = tools.filter((tool) => tool.isActive);
    if (activeTools.length === 0) {
      add({
        code: 'TOOL_MISSING',
        severity: CatalogIssueSeverity.BLOCKING,
        title: 'Нет доступной ручки или карандаша',
        explanation: 'Текст заказа нельзя назначить физическому инструменту.',
        affectedClientFlow: 'Выбор инструментов',
        repairAction: 'admin:catalog:tools',
        repairLabel: '🖊 Добавить ручку',
      });
    } else if (rules !== null) {
      for (const tool of activeTools) {
        for (const category of SUPPORTED_TOOL_PRICING_CATEGORIES) {
          const key = `${tool.id}:${category}`;
          if (rules.toolChargesByToolAndCategory?.[key] !== undefined) continue;
          const draftValue = draftRules?.toolChargesByToolAndCategory?.[key];
          add({
            code: 'TOOL_CATEGORY_PRICING_MISSING',
            severity:
              category === 'MAIN_TEXT'
                ? CatalogIssueSeverity.BLOCKING
                : CatalogIssueSeverity.WARNING,
            title:
              draftValue === undefined
                ? `${tool.displayName} · ${category}: нет доплаты`
                : `${tool.displayName} · ${category}: правило сохранено в draft`,
            explanation:
              draftValue === undefined
                ? 'Для поддерживаемой категории нужна явная доплата, включая нулевую.'
                : `В изменениях: ${draftValue === '0' ? 'без доплаты' : `+${draftValue} KGS`}. Опубликуйте прайс, чтобы правило стало действовать.`,
            affectedClientFlow: 'Выбор инструментов и расчёт',
            repairAction:
              draftValue === undefined
                ? `admin:pricing:tool:${tool.id}`
                : 'admin:pricing:draft',
            repairLabel:
              draftValue === undefined
                ? `💰 ${tool.displayName} · ${category}`
                : '👁 Проверить и опубликовать изменения',
            entityId: key,
            state: draftValue === undefined ? 'MISSING' : 'FIXED_IN_DRAFT',
            group: 'TOOLS',
            scope:
              category === 'MAIN_TEXT' ? 'STANDARD_ORDER' : 'DRAWING_ORDER',
            ...(draftValue === undefined ? {} : { draftValue }),
          });
        }
      }
    }
    if (rules !== null) {
      for (const type of ['SKETCH', 'DRAWING']) {
        for (const complexity of ['SIMPLE', 'MEDIUM', 'COMPLEX']) {
          const key = `${type}:${complexity}`;
          if (rules.drawingPricesByTypeAndComplexity?.[key] === undefined) {
            const draftValue =
              draftRules?.drawingPricesByTypeAndComplexity?.[key];
            add({
              code: 'DRAWING_PRICING_RULE_MISSING',
              severity: CatalogIssueSeverity.WARNING,
              title:
                draftValue === undefined
                  ? `Нет правила для ${type} · ${complexity}`
                  : `${type} · ${complexity}: правило сохранено в draft`,
              explanation:
                draftValue === undefined
                  ? 'Заказы без рисунков доступны. Для подтверждённого рисунка расчёт останется закрытым до настройки.'
                  : `В изменениях: ${draftValue === '0' ? 'без доплаты' : `+${draftValue} KGS`}. Заказы с рисунками ждут публикации.`,
              affectedClientFlow: 'Расчёт документа с рисунками',
              repairAction:
                draftValue === undefined
                  ? 'admin:pricing:rules:drawing'
                  : 'admin:pricing:draft',
              repairLabel:
                draftValue === undefined
                  ? `💰 ${type} · ${complexity}`
                  : '👁 Проверить и опубликовать изменения',
              entityId: key,
              state: draftValue === undefined ? 'MISSING' : 'FIXED_IN_DRAFT',
              group: 'DRAWINGS',
              scope: 'DRAWING_ORDER',
              ...(draftValue === undefined ? {} : { draftValue }),
            });
          } else if (
            rules.drawingPricesByTypeAndComplexity[key] !==
            CATALOG_BOOTSTRAP_MANIFEST.drawingPricesByTypeAndComplexity[
              key as keyof typeof CATALOG_BOOTSTRAP_MANIFEST.drawingPricesByTypeAndComplexity
            ]
          ) {
            add({
              code: 'DRAWING_PRICING_RULE_INVALID',
              severity: CatalogIssueSeverity.WARNING,
              title: `Неверная доплата для ${type} · ${complexity}`,
              explanation:
                'Опубликованное значение отличается от утверждённой матрицы.',
              affectedClientFlow: 'Расчёт документа с рисунками',
              repairAction: 'admin:pricing:rules:drawing',
              repairLabel: `💰 Исправить ${type} · ${complexity}`,
              entityId: key,
              state: 'INVALID_VALUE',
              group: 'DRAWINGS',
              scope: 'DRAWING_ORDER',
            });
          }
        }
      }
    }
    if (rules !== null)
      this.checkPricingReferences(rules, tariffs, tools, media, profiles, add);
    if (draftRules !== null) {
      this.checkDraftPricingReferences(draftRules, tools, media, add);
    }
    return {
      ready: !issues.some(
        (issue) => issue.severity === CatalogIssueSeverity.BLOCKING,
      ),
      checkedAt: at,
      issues,
    };
  }

  async reconcile(): Promise<CatalogReadinessReport> {
    const report = await this.check();
    const open = await this.prisma.catalogIssueState.findMany({
      where: { status: CatalogIssueStatus.OPEN },
    });
    const current = new Map(
      report.issues.map((issue) => [issue.fingerprint, issue]),
    );
    const notify: CatalogReadinessIssue[] = [];
    const resolved = open.filter(
      (previous) => !current.has(previous.fingerprint),
    );
    const reminderBefore = new Date(Date.now() - 24 * 60 * 60 * 1_000);
    await this.prisma.$transaction(async (transaction) => {
      for (const issue of report.issues) {
        const previous = open.find(
          (item) => item.fingerprint === issue.fingerprint,
        );
        if (
          previous === undefined ||
          previous.severity !== issue.severity ||
          previous.lastNotifiedAt === null ||
          previous.lastNotifiedAt < reminderBefore
        ) {
          notify.push(issue);
        }
        await transaction.catalogIssueState.upsert({
          where: { fingerprint: issue.fingerprint },
          create: {
            fingerprint: issue.fingerprint,
            code: issue.code,
            severity: issue.severity,
            details: this.issueDetails(issue),
            firstDetectedAt: issue.detectedAt,
            lastDetectedAt: issue.detectedAt,
          },
          update: {
            code: issue.code,
            severity: issue.severity,
            status: CatalogIssueStatus.OPEN,
            details: this.issueDetails(issue),
            lastDetectedAt: issue.detectedAt,
            resolvedAt: null,
          },
        });
      }
      for (const previous of open) {
        if (!current.has(previous.fingerprint)) {
          await transaction.catalogIssueState.update({
            where: { fingerprint: previous.fingerprint },
            data: {
              status: CatalogIssueStatus.RESOLVED,
              resolvedAt: report.checkedAt,
            },
          });
        }
      }
    });
    if (notify.length > 0) await this.enqueueAdminAlert(report, notify);
    if (resolved.length > 0) await this.enqueueResolvedAlert(resolved);
    return report;
  }

  private checkPricingReferences(
    rules: PricingRules,
    tariffs: Array<{ versions: Array<{ id: string }> }>,
    tools: Array<{ id: string; isActive: boolean }>,
    media: Array<{ id: string; isActive: boolean }>,
    profiles: Array<{ id: string; status: HandwritingProfileStatus }>,
    add: (input: IssueInput) => void,
  ): void {
    const tariffIds = new Set(
      tariffs.flatMap((tariff) => tariff.versions.map(({ id }) => id)),
    );
    const activeToolIds = new Set(
      tools.filter(({ isActive }) => isActive).map(({ id }) => id),
    );
    const activeMediaIds = new Set(
      media.filter(({ isActive }) => isActive).map(({ id }) => id),
    );
    const activeProfileIds = new Set(
      profiles
        .filter(({ status }) => status === HandwritingProfileStatus.ACTIVE)
        .map(({ id }) => id),
    );
    const orphan = [
      ...Object.keys(rules.tariffPricesByVersion).filter(
        (id) => !tariffIds.has(id),
      ),
      ...Object.keys(rules.mediaPrices ?? {}).filter(
        (id) => !activeMediaIds.has(id),
      ),
      ...Object.keys(rules.handwritingCoefficients ?? {}).filter(
        (id) => !activeProfileIds.has(id) && id !== 'CUSTOM_DEFAULT',
      ),
      ...Object.keys(rules.toolChargesByToolAndCategory ?? {})
        .map((key) => key.split(':')[0] ?? '')
        .filter((id) => !activeToolIds.has(id)),
    ];
    for (const entityId of new Set(orphan)) {
      add({
        code: 'ORPHAN_PRICING_REFERENCE',
        severity: CatalogIssueSeverity.BLOCKING,
        title: 'Прайс ссылается на недоступный элемент',
        explanation:
          'Опубликованное правило относится к удалённой или выключенной позиции каталога.',
        affectedClientFlow: 'Расчёт заказа',
        repairAction: 'admin:pricing:draft',
        repairLabel: '👁 Проверить изменения прайса',
        entityId,
      });
    }
  }

  private checkDraftPricingReferences(
    rules: PricingRules,
    tools: Array<{ id: string; isActive: boolean }>,
    media: Array<{ id: string; isActive: boolean }>,
    add: (input: IssueInput) => void,
  ): void {
    const activeToolIds = new Set(
      tools.filter(({ isActive }) => isActive).map(({ id }) => id),
    );
    const activeMediaIds = new Set(
      media.filter(({ isActive }) => isActive).map(({ id }) => id),
    );
    const unavailable = [
      ...Object.keys(rules.mediaPrices ?? {}).filter(
        (id) => !activeMediaIds.has(id),
      ),
      ...Object.keys(rules.toolChargesByToolAndCategory ?? {})
        .map((key) => key.split(':')[0] ?? '')
        .filter((id) => !activeToolIds.has(id)),
    ];
    for (const entityId of new Set(unavailable)) {
      add({
        code: 'DRAFT_PRICING_INACTIVE_REFERENCE',
        severity: CatalogIssueSeverity.WARNING,
        title: 'Черновик ссылается на неактивную позицию',
        explanation:
          'Перед публикацией активируйте позицию или удалите её правило из черновика.',
        affectedClientFlow: 'Публикация прайса',
        repairAction: 'admin:pricing:draft',
        repairLabel: '👁 Проверить изменения прайса',
        entityId,
      });
    }
  }

  private issue(input: IssueInput, detectedAt: Date): CatalogReadinessIssue {
    const identity = `${input.code}:${input.entityId ?? '-'}`;
    return {
      ...input,
      state: input.state ?? 'MISSING',
      group: input.group ?? 'SYSTEM',
      scope: input.scope ?? 'STANDARD_ORDER',
      detectedAt,
      fingerprint: createHash('sha256').update(identity).digest('hex'),
    };
  }

  private issueDetails(issue: CatalogReadinessIssue): Prisma.InputJsonValue {
    return {
      code: issue.code,
      severity: issue.severity,
      title: issue.title,
      explanation: issue.explanation,
      affectedClientFlow: issue.affectedClientFlow,
      repairAction: issue.repairAction,
      repairLabel: issue.repairLabel,
      entityId: issue.entityId ?? null,
      detectedAt: issue.detectedAt.toISOString(),
      fingerprint: issue.fingerprint,
      state: issue.state ?? 'MISSING',
      group: issue.group ?? 'SYSTEM',
      scope: issue.scope ?? 'STANDARD_ORDER',
      draftValue: issue.draftValue ?? null,
    };
  }

  private async enqueueAdminAlert(
    report: CatalogReadinessReport,
    changed: CatalogReadinessIssue[],
  ): Promise<void> {
    const admin = await this.currentAdmin();
    if (admin === null) return;
    const digest = createHash('sha256')
      .update(
        changed
          .map(({ fingerprint, severity }) => `${fingerprint}:${severity}`)
          .sort()
          .join('|'),
      )
      .digest('hex');
    const notificationKey = `catalog-readiness:${digest}:${report.checkedAt.toISOString().slice(0, 10)}`;
    await this.prisma.botNotification.upsert({
      where: { idempotencyKey: notificationKey },
      create: {
        userId: admin.id,
        type: 'CATALOG_READINESS_ALERT',
        idempotencyKey: notificationKey,
        payload: {
          checkedAt: report.checkedAt.toISOString(),
          ready: report.ready,
          issues: report.issues.slice(0, 50).map((issue) => ({
            code: issue.code,
            severity: issue.severity,
            title: issue.title,
            repairAction: issue.repairAction,
            repairLabel: issue.repairLabel,
            fingerprint: issue.fingerprint,
          })),
        },
      },
      update: {},
    });
    await this.prisma.catalogIssueState.updateMany({
      where: {
        fingerprint: { in: changed.map(({ fingerprint }) => fingerprint) },
      },
      data: { lastNotifiedAt: new Date() },
    });
  }

  private async enqueueResolvedAlert(
    resolved: Array<{
      fingerprint: string;
      lastDetectedAt: Date;
      details: unknown;
    }>,
  ): Promise<void> {
    const admin = await this.currentAdmin();
    if (admin === null) return;
    const digest = createHash('sha256')
      .update(
        resolved
          .map(
            ({ fingerprint, lastDetectedAt }) =>
              `${fingerprint}:${lastDetectedAt.toISOString()}`,
          )
          .sort()
          .join('|'),
      )
      .digest('hex');
    const titles = resolved.map(({ details }) => {
      if (
        typeof details === 'object' &&
        details !== null &&
        !Array.isArray(details)
      ) {
        const title = (details as Record<string, unknown>).title;
        if (typeof title === 'string') return title;
      }
      return 'Проблема каталога';
    });
    await this.prisma.botNotification.upsert({
      where: { idempotencyKey: `catalog-resolved:${digest}` },
      create: {
        userId: admin.id,
        type: 'CATALOG_READINESS_RESOLVED',
        idempotencyKey: `catalog-resolved:${digest}`,
        payload: { titles },
      },
      update: {},
    });
  }

  private async currentAdmin() {
    if (this.adminTelegramId === undefined) return null;
    let telegramId: bigint;
    try {
      telegramId = BigInt(this.adminTelegramId);
    } catch {
      return null;
    }
    return this.prisma.user.findFirst({
      where: { telegramId, role: UserRole.ADMIN, isBlocked: false },
    });
  }
}
