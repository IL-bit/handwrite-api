import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { checksum, validatePricingRules } from './pricing-rules.js';
import {
  isTariffPricingSchema,
  type PriceLineItem,
  type PricingInput,
  type PricingResult,
  type PricingRules,
} from './pricing.types.js';
import { CUSTOM_HANDWRITING_PRICING_KEY } from '../catalog/system-handwriting.js';

const ZERO = new Prisma.Decimal(0);

const CATEGORY_LABELS: Record<string, string> = {
  MAIN_TEXT: 'основной текст',
  HEADINGS: 'заголовки',
  EMPHASIS: 'выделения',
  LABELS: 'обозначения',
  DRAWINGS: 'рисунки',
};

const DRAWING_LABELS: Record<string, string> = {
  'SKETCH:SIMPLE': 'Простой эскиз',
  'SKETCH:MEDIUM': 'Средний эскиз',
  'SKETCH:COMPLEX': 'Сложный эскиз',
  'DRAWING:SIMPLE': 'Простой чертёж',
  'DRAWING:MEDIUM': 'Средний чертёж',
  'DRAWING:COMPLEX': 'Сложный чертёж',
};

function money(value: Prisma.Decimal): string {
  return value.toFixed(2);
}

function requiredRule(
  rules: Record<string, string>,
  key: string,
  component: string,
): Prisma.Decimal {
  const value = rules[key];
  if (value === undefined) {
    throw new BadRequestException(`${component} rule is not configured`);
  }
  return new Prisma.Decimal(value);
}

@Injectable()
export class PricingService {
  calculate(input: PricingInput, rawRules: unknown): PricingResult {
    const rules = validatePricingRules(rawRules);
    this.validateInput(input);
    const lineItems: PriceLineItem[] = [];
    const baseUnitPrice = requiredRule(
      rules.tariffPricesByVersion,
      input.tariffVersionId,
      'tariff price',
    );
    let running = baseUnitPrice.times(input.pageCount);
    lineItems.push(
      this.line(
        'BASE_PAGES',
        `tariff:${input.tariffVersionId}`,
        String(input.pageCount),
        baseUnitPrice,
        running,
        running,
        `${input.tariffDisplayName ?? 'Базовый тариф'} · ${input.pageCount} стр. по опубликованной цене`,
      ),
    );

    running = this.addDrawings(input, rules, lineItems, running);
    running = this.addTools(input, rules, lineItems, running);
    running = this.addHandwriting(input, rules, lineItems, running);
    running = this.addMedia(input, rules, lineItems, running);
    running = this.addUrgency(input, rules, lineItems, running);
    const subtotal = running;
    running = this.applyDiscounts(input, rules, lineItems, running);
    const discount = Prisma.Decimal.max(subtotal.minus(running), ZERO);

    if (rules.minimumOrderKgs !== undefined) {
      const minimum = new Prisma.Decimal(rules.minimumOrderKgs);
      if (running.lessThan(minimum)) {
        lineItems.push(
          this.line(
            'MINIMUM_ORDER_ADJUSTMENT',
            'minimum-order',
            '1',
            minimum.minus(running),
            minimum.minus(running),
            minimum.minus(running),
            'Доплата до минимальной стоимости заказа',
          ),
        );
        running = minimum;
      }
    }

    const roundingMode =
      rules.roundingPolicy.mode === 'UP'
        ? Prisma.Decimal.ROUND_UP
        : Prisma.Decimal.ROUND_HALF_UP;
    const rounded = running.toDecimalPlaces(
      rules.roundingPolicy.scale,
      roundingMode,
    );
    if (rounded.isNegative()) {
      throw new BadRequestException('price total cannot be negative');
    }
    // Every line is shown to the client at two decimals. Coefficients can
    // leave sub-cent remainders on several lines at once, so the adjustment
    // reconciles the displayed lines with the rounded total rather than
    // with the unrounded running sum.
    const displayedTotal = lineItems.reduce(
      (total, item) => total.plus(item.amountAfterKgs),
      ZERO,
    );
    const adjustment = rounded.minus(displayedTotal);
    if (!adjustment.isZero()) {
      lineItems.push(
        this.line(
          'ROUNDING_ADJUSTMENT',
          `rounding:${rules.roundingPolicy.mode}:${rules.roundingPolicy.scale}`,
          '1',
          adjustment,
          adjustment.abs(),
          adjustment,
          'Округление итоговой суммы',
        ),
      );
    }
    const lineItemTotal = lineItems.reduce(
      (total, item) => total.plus(item.amountAfterKgs),
      ZERO,
    );
    if (!lineItemTotal.equals(rounded)) {
      throw new BadRequestException('price breakdown does not match total');
    }
    const unsigned = {
      currency: 'KGS' as const,
      subtotalKgs: money(subtotal),
      discountKgs: money(discount),
      totalKgs: money(rounded),
      lineItems,
    };
    return { ...unsigned, checksum: checksum({ input, result: unsigned }) };
  }

  private addDrawings(
    input: PricingInput,
    rules: PricingRules,
    lineItems: PriceLineItem[],
    initial: Prisma.Decimal,
  ): Prisma.Decimal {
    const includedIndexes = new Set<number>();
    if (
      input.includedDrawingCount > 0 &&
      input.includedDrawingType !== undefined
    ) {
      let remaining = input.includedDrawingCount;
      input.drawings.forEach((drawing, index) => {
        if (
          remaining > 0 &&
          (input.includedDrawingType === 'ANY' ||
            drawing.type === input.includedDrawingType)
        ) {
          includedIndexes.add(index);
          remaining -= 1;
        }
      });
    }
    const billable = input.drawings.filter(
      (_drawing, index) => !includedIndexes.has(index),
    );
    if (billable.length === 0) return initial;
    let running = initial;
    for (const drawing of billable) {
      const key = `${drawing.type}:${drawing.complexity}`;
      const unit = isTariffPricingSchema(rules.schemaVersion)
        ? requiredRule(
            rules.drawingPricePerExtraByTariffVersion ?? {},
            input.tariffVersionId,
            'drawing tariff price',
          )
        : requiredRule(
            rules.drawingPricesByTypeAndComplexity ?? {},
            key,
            'drawing price',
          );
      running = running.plus(unit);
      lineItems.push(
        this.line(
          'DRAWING',
          `drawing:${key}`,
          '1',
          unit,
          unit,
          unit,
          `${DRAWING_LABELS[key] ?? 'Чертёж'} · сверх включённого в тариф`,
        ),
      );
    }
    return running;
  }

  private addTools(
    input: PricingInput,
    rules: PricingRules,
    lineItems: PriceLineItem[],
    initial: Prisma.Decimal,
  ): Prisma.Decimal {
    if (rules.toolChargesByToolAndCategory === undefined) return initial;
    let running = initial;
    for (const selection of input.toolSelections) {
      if (!input.contentCategories.includes(selection.category)) continue;
      const key = `${selection.toolId}:${selection.category}`;
      const unit = requiredRule(
        rules.toolChargesByToolAndCategory,
        key,
        'tool charge',
      );
      running = running.plus(unit);
      lineItems.push(
        this.line(
          'TOOL',
          `tool:${key}`,
          '1',
          unit,
          unit,
          unit,
          `${selection.toolDisplayName ?? 'Инструмент'} · ${CATEGORY_LABELS[selection.category] ?? selection.category}`,
        ),
      );
    }
    return running;
  }

  private addHandwriting(
    input: PricingInput,
    rules: PricingRules,
    lineItems: PriceLineItem[],
    initial: Prisma.Decimal,
  ): Prisma.Decimal {
    let running = initial;
    if (rules.handwritingCoefficients !== undefined) {
      const ownerSet =
        rules.handwritingCoefficients[input.handwritingProfileId] !== undefined;
      const measured =
        !ownerSet &&
        input.isCustomHandwriting &&
        input.measuredHandwritingCoefficient !== undefined;
      const coefficient = measured
        ? new Prisma.Decimal(input.measuredHandwritingCoefficient!)
        : requiredRule(
            rules.handwritingCoefficients,
            !ownerSet && input.isCustomHandwriting
              ? CUSTOM_HANDWRITING_PRICING_KEY
              : input.handwritingProfileId,
            'handwriting coefficient',
          );
      const before = running;
      running = running.times(coefficient);
      const adjustment = running.minus(before);
      lineItems.push(
        this.line(
          'HANDWRITING_COEFFICIENT',
          `handwriting-coefficient:${input.handwritingProfileId}`,
          coefficient.toString(),
          before,
          adjustment,
          adjustment,
          `${input.handwritingProfileName ?? 'Шрифт'} · коэффициент ×${coefficient.toString()}${measured ? ' (по сложности почерка)' : ''}`,
        ),
      );
    }
    if (
      input.isCustomHandwriting &&
      !input.customHandwritingSetupAlreadyPaid &&
      rules.customHandwritingSetupPrices !== undefined
    ) {
      const setup = requiredRule(
        rules.customHandwritingSetupPrices,
        rules.customHandwritingSetupPrices[input.handwritingProfileId] ===
          undefined
          ? CUSTOM_HANDWRITING_PRICING_KEY
          : input.handwritingProfileId,
        'custom handwriting setup',
      );
      running = running.plus(setup);
      lineItems.push(
        this.line(
          'HANDWRITING_SETUP',
          `handwriting-setup:${input.handwritingProfileId}`,
          '1',
          setup,
          setup,
          setup,
          `${input.handwritingProfileName ?? 'Свой шрифт'} · подготовка один раз`,
        ),
      );
    }
    return running;
  }

  private addMedia(
    input: PricingInput,
    rules: PricingRules,
    lineItems: PriceLineItem[],
    initial: Prisma.Decimal,
  ): Prisma.Decimal {
    if (rules.mediaPrices === undefined) return initial;
    const unit = requiredRule(
      rules.mediaPrices,
      input.mediaTypeId,
      'media price',
    );
    const running = initial.plus(unit);
    lineItems.push(
      this.line(
        'MEDIA',
        `media:${input.mediaTypeId}`,
        '1',
        unit,
        unit,
        unit,
        `${input.mediaDisplayName ?? 'Носитель'} · один раз за заказ`,
      ),
    );
    return running;
  }

  private addUrgency(
    input: PricingInput,
    rules: PricingRules,
    lineItems: PriceLineItem[],
    initial: Prisma.Decimal,
  ): Prisma.Decimal {
    if (
      input.urgency === 'STANDARD' &&
      rules.urgencyCoefficients === undefined
    ) {
      return initial;
    }
    const coefficient = requiredRule(
      rules.urgencyCoefficients ?? {},
      input.urgency,
      'urgency coefficient',
    );
    if (!coefficient.equals(input.urgencyCoefficient)) {
      throw new BadRequestException('urgency coefficient snapshot is stale');
    }
    const running = initial.times(coefficient);
    const adjustment = running.minus(initial);
    lineItems.push(
      this.line(
        'URGENCY',
        `urgency:${input.urgency}`,
        coefficient.toString(),
        initial,
        adjustment,
        adjustment,
        input.urgency === 'EXPRESS'
          ? `Срочная обработка · коэффициент ×${coefficient.toString()}`
          : 'Обычная обработка · без надбавки',
      ),
    );
    return running;
  }

  private applyDiscounts(
    input: PricingInput,
    rules: PricingRules,
    lineItems: PriceLineItem[],
    initial: Prisma.Decimal,
  ): Prisma.Decimal {
    let running = initial;
    const tier = rules.volumeDiscounts?.find(
      (item) =>
        input.pageCount >= item.minPages &&
        (item.maxPages === undefined || input.pageCount <= item.maxPages),
    );
    if (tier !== undefined) {
      running = this.applyPercentDiscount(
        running,
        tier.percent,
        'VOLUME_DISCOUNT',
        `volume:${tier.minPages}:${tier.maxPages ?? 'unbounded'}`,
        'Скидка за объём страниц',
        lineItems,
      );
    }
    if (
      rules.firstOrderDiscount !== undefined &&
      input.customerFacts.completedPaidOrderCount === 0
    ) {
      running = this.applyPercentDiscount(
        running,
        rules.firstOrderDiscount.percent,
        'FIRST_ORDER_DISCOUNT',
        'first-order',
        'Скидка на первый оплаченный заказ',
        lineItems,
      );
    }
    return running;
  }

  private applyPercentDiscount(
    running: Prisma.Decimal,
    percentValue: string,
    kind: 'VOLUME_DISCOUNT' | 'FIRST_ORDER_DISCOUNT',
    ruleCode: string,
    explanation: string,
    lineItems: PriceLineItem[],
  ): Prisma.Decimal {
    const percent = new Prisma.Decimal(percentValue);
    const discount = Prisma.Decimal.min(
      running.times(percent).dividedBy(100),
      running,
    );
    const after = Prisma.Decimal.max(running.minus(discount), ZERO);
    lineItems.push(
      this.line(
        kind,
        ruleCode,
        percent.toString(),
        discount.negated(),
        discount,
        discount.negated(),
        explanation,
      ),
    );
    return after;
  }

  private line(
    kind: PriceLineItem['kind'],
    ruleCode: string,
    quantity: string,
    unitPrice: Prisma.Decimal,
    before: Prisma.Decimal,
    after: Prisma.Decimal,
    explanation: string,
  ): PriceLineItem {
    return {
      kind,
      ruleCode,
      quantity,
      unitPriceKgs: money(unitPrice),
      amountBeforeKgs: money(before),
      amountAfterKgs: money(after),
      explanation,
    };
  }

  private validateInput(input: PricingInput): void {
    if (!Number.isSafeInteger(input.pageCount) || input.pageCount < 1) {
      throw new BadRequestException('pageCount must be positive');
    }
    if (
      input.measuredHandwritingCoefficient !== undefined &&
      (!/^[1-9]\d{0,7}(\.\d{1,4})?$/u.test(
        input.measuredHandwritingCoefficient,
      ) ||
        !input.isCustomHandwriting)
    ) {
      throw new BadRequestException(
        'measured handwriting coefficient is invalid',
      );
    }
    if (
      !Number.isSafeInteger(input.includedDrawingCount) ||
      input.includedDrawingCount < 0
    ) {
      throw new BadRequestException('includedDrawingCount is invalid');
    }
    const categories = new Set(input.contentCategories);
    if (categories.size !== input.contentCategories.length) {
      throw new BadRequestException('content categories must be unique');
    }
    const selected = new Set(input.toolSelections.map((item) => item.category));
    if (
      input.contentCategories.some((category) => !selected.has(category)) ||
      input.toolSelections.some((item) => !categories.has(item.category))
    ) {
      throw new BadRequestException(
        'tool selections must exactly match detected categories',
      );
    }
  }
}
