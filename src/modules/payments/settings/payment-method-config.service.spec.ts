import { jest } from '@jest/globals';
import type { ConfigService } from '@nestjs/config';
import { Prisma } from '../../../generated/prisma/client.js';
import { PaymentMethod } from '../../../generated/prisma/enums.js';
import type { EnvironmentVariables } from '../../../config/app.config.js';
import { validateEnvironment } from '../../../config/env.validation.js';
import type { PrismaService } from '../../../database/prisma.service.js';
import type { ManualExchangeRateService } from './manual-exchange-rate.service.js';
import { PaymentMethodConfigService } from './payment-method-config.service.js';

const BASE_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://user:password@localhost:5432/handwrite_test',
};

const CARD = {
  id: 'cfg-card',
  method: PaymentMethod.BANK_CARD,
  version: 4,
  status: 'ACTIVE',
  enabled: true,
  cardNumber: '4111111111116462',
  cardRecipient: 'Илья.В',
  cardBankName: 'MBANK',
  walletAddress: null,
  network: null,
  clientNote: null,
};
const USDT = {
  ...CARD,
  id: 'cfg-usdt',
  method: PaymentMethod.USDT_TRC20,
  version: 2,
  cardNumber: null,
  cardRecipient: null,
  cardBankName: null,
  walletAddress: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
  network: 'TRC20',
};

function build(env: Record<string, unknown>) {
  const values = validateEnvironment({ ...BASE_ENV, ...env });
  const config = {
    get: (key: keyof EnvironmentVariables) => values[key],
  } as unknown as ConfigService<EnvironmentVariables, true>;
  const prisma = {
    paymentMethodConfig: {
      findFirst: jest.fn((args: { where: { method: PaymentMethod } }) =>
        Promise.resolve(
          args.where.method === PaymentMethod.BANK_CARD ? CARD : USDT,
        ),
      ),
    },
  } as unknown as PrismaService;
  const rates = {
    getEffective: jest.fn(() =>
      Promise.resolve({ id: 'rate-1', rate: new Prisma.Decimal('88.8') }),
    ),
  } as unknown as ManualExchangeRateService;
  return new PaymentMethodConfigService(prisma, rates, config);
}

describe('PaymentMethodConfigService.getAvailableMethods', () => {
  it('offers the enabled card with default receipt settings', async () => {
    const service = build({});
    expect(service.isBankFlowTechnicallyAllowed()).toBe(true);
    expect(service.missingReceiptUploadVariables()).toEqual([]);
    await expect(service.getAvailableMethods()).resolves.toEqual([
      PaymentMethod.BANK_CARD,
      PaymentMethod.USDT_TRC20,
    ]);
    await expect(service.warnIfBankCardHidden()).resolves.toBe(false);
  });

  it('treats empty env values as the defaults', async () => {
    const service = build({
      PAYMENT_RECEIPT_MAX_SIZE_BYTES: '',
      PAYMENT_RECEIPT_RETENTION_DAYS: '',
    });
    await expect(service.getAvailableMethods()).resolves.toContain(
      PaymentMethod.BANK_CARD,
    );
  });

  it('hides the card with an explicit PAYMENT_RECEIPT_MAX_SIZE_BYTES=0 and warns with names only', async () => {
    const service = build({ PAYMENT_RECEIPT_MAX_SIZE_BYTES: '0' });
    expect(service.isBankFlowTechnicallyAllowed()).toBe(false);
    expect(service.missingReceiptUploadVariables()).toEqual([
      'PAYMENT_RECEIPT_MAX_SIZE_BYTES',
    ]);
    await expect(service.getAvailableMethods()).resolves.toEqual([
      PaymentMethod.USDT_TRC20,
    ]);
    const warn = jest
      .spyOn(
        (service as unknown as { logger: { warn: (m: string) => void } })
          .logger,
        'warn',
      )
      .mockImplementation(() => undefined);
    await expect(service.warnIfBankCardHidden()).resolves.toBe(true);
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toContain('BANK_CARD_HIDDEN_RECEIPTS_NOT_CONFIGURED');
    expect(message).toContain('PAYMENT_RECEIPT_MAX_SIZE_BYTES');
    expect(message).not.toContain('6462');
  });
});
