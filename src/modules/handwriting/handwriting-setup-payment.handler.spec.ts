import { jest } from '@jest/globals';
import {
  HandwritingPreparationStatus,
  InvoiceStatus,
} from '../../generated/prisma/enums.js';
import { HandwritingSetupPaymentHandler } from './handwriting-setup-payment.handler.js';
import { handwritingSetupProfileIds } from './handwriting-setup-line.js';

function snapshot(lines: Array<Record<string, unknown>>) {
  return {
    inputs: { handwritingProfileId: 'profile-a' },
    breakdown: { lineItems: lines },
  };
}

const SETUP_LINE = {
  kind: 'HANDWRITING_SETUP',
  ruleCode: 'handwriting-setup:profile-a',
};

function harness(options: {
  invoice?: Record<string, unknown> | null;
  preparation?: Record<string, unknown> | null;
  updated?: number;
}) {
  const update = jest.fn().mockResolvedValue({ count: options.updated ?? 1 });
  const audit = jest.fn().mockResolvedValue(undefined);
  const notification = jest.fn().mockResolvedValue(undefined);
  const findPreparation = jest.fn().mockResolvedValue(
    options.preparation === undefined
      ? {
          id: 'preparation-a',
          profileId: 'profile-a',
          ownerId: 'user-a',
          status: HandwritingPreparationStatus.AWAITING_PAYMENT,
          paidAt: null,
          profile: { name: 'Мой почерк' },
        }
      : options.preparation,
  );
  const transaction = {
    handwritingPreparation: { findFirst: findPreparation, updateMany: update },
    adminAuditEvent: { create: audit },
    botNotification: { upsert: notification },
  };
  const prisma = {
    invoice: {
      findUnique: jest.fn().mockResolvedValue(
        options.invoice === undefined
          ? {
              id: 'invoice-a',
              status: InvoiceStatus.PAID,
              paidAt: new Date(),
              priceSnapshot: snapshot([{ kind: 'TARIFF' }, SETUP_LINE]),
              order: { userId: 'user-a' },
            }
          : options.invoice,
      ),
    },
    $transaction: jest.fn(
      async (callback: (value: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
    ),
  };
  return {
    handler: new HandwritingSetupPaymentHandler(prisma as never),
    update,
    audit,
    notification,
    findPreparation,
  };
}

describe('HandwritingSetupPaymentHandler', () => {
  it('reads setup profile ids from the invoice price snapshot', () => {
    expect(
      handwritingSetupProfileIds(
        snapshot([
          { kind: 'TARIFF', ruleCode: 'tariff:x' },
          SETUP_LINE,
          { kind: 'HANDWRITING_SETUP', ruleCode: 'handwriting-setup:' },
        ]),
      ),
    ).toEqual(['profile-a']);
    expect(handwritingSetupProfileIds(null)).toEqual([]);
  });

  it('marks the setup as paid and starts generation', async () => {
    const { handler, update, audit, notification } = harness({});

    await expect(
      handler.handleInvoicePaid('invoice-a', 'admin-a'),
    ).resolves.toBe(1);

    expect(update).toHaveBeenCalledWith({
      where: { id: 'preparation-a', paidAt: null },
      data: expect.objectContaining({
        paidAt: expect.any(Date),
        paidInvoiceId: 'invoice-a',
        status: HandwritingPreparationStatus.PENDING,
        attempts: 0,
      }),
    });
    expect(audit).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: 'admin-a',
        action: 'HANDWRITING_SETUP_PAID',
      }),
    });
    expect(notification).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { idempotencyKey: 'handwriting-setup-paid:profile-a:invoice-a' },
        create: expect.objectContaining({
          type: 'HANDWRITING_PAYMENT_CONFIRMED',
          userId: 'user-a',
        }),
      }),
    );
  });

  it('records payment without starting generation outside AWAITING_PAYMENT', async () => {
    const { handler, update } = harness({
      preparation: {
        id: 'preparation-a',
        profileId: 'profile-a',
        ownerId: 'user-a',
        status: HandwritingPreparationStatus.NEEDS_SAMPLES,
        paidAt: null,
        profile: { name: 'Мой почерк' },
      },
    });

    await handler.handleInvoicePaid('invoice-a');

    const data = (update.mock.calls[0]?.[0] as { data: object }).data;
    expect(data).toEqual({
      paidAt: expect.any(Date),
      paidInvoiceId: 'invoice-a',
    });
  });

  it('does nothing for an invoice without a setup line', async () => {
    const { handler, findPreparation, update } = harness({
      invoice: {
        id: 'invoice-a',
        status: InvoiceStatus.PAID,
        priceSnapshot: snapshot([{ kind: 'TARIFF' }]),
        order: { userId: 'user-a' },
      },
    });

    await expect(handler.handleInvoicePaid('invoice-a')).resolves.toBe(0);
    expect(findPreparation).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('does nothing for an invoice that is not PAID', async () => {
    const { handler, update } = harness({
      invoice: {
        id: 'invoice-a',
        status: InvoiceStatus.ISSUED,
        priceSnapshot: snapshot([SETUP_LINE]),
        order: { userId: 'user-a' },
      },
    });

    await expect(handler.handleInvoicePaid('invoice-a')).resolves.toBe(0);
    expect(update).not.toHaveBeenCalled();
  });

  it('is idempotent: an already paid preparation is not touched again', async () => {
    const { handler, update, notification } = harness({
      preparation: {
        id: 'preparation-a',
        profileId: 'profile-a',
        ownerId: 'user-a',
        status: HandwritingPreparationStatus.PENDING,
        paidAt: new Date(),
        profile: { name: 'Мой почерк' },
      },
    });

    await expect(handler.handleInvoicePaid('invoice-a')).resolves.toBe(0);
    expect(update).not.toHaveBeenCalled();
    expect(notification).not.toHaveBeenCalled();
  });

  it('does not touch a profile of another client', async () => {
    const { handler, findPreparation, update } = harness({ preparation: null });

    await expect(handler.handleInvoicePaid('invoice-a')).resolves.toBe(0);
    expect(findPreparation).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { profileId: 'profile-a', ownerId: 'user-a' },
      }),
    );
    expect(update).not.toHaveBeenCalled();
  });

  it('withdraws the key on refund and returns a not-yet-active font to payment', async () => {
    const preparationUpdate = jest.fn().mockResolvedValue(undefined);
    const audit = jest.fn().mockResolvedValue(undefined);
    const transaction = {
      handwritingSourceFile: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ storageKey: 'private/client-pdf/v2.pdf' }),
      },
      handwritingPreparation: { update: preparationUpdate },
      handwritingProfile: { update: jest.fn() },
      adminAuditEvent: { create: audit },
    };
    const prisma = {
      handwritingPreparation: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'preparation-a',
            profileId: 'profile-a',
            status: HandwritingPreparationStatus.PENDING,
            profile: { status: 'DRAFT', previewStorageKey: null },
          },
          {
            id: 'preparation-b',
            profileId: 'profile-b',
            status: HandwritingPreparationStatus.COMPLETED,
            profile: { status: 'ACTIVE', previewStorageKey: null },
          },
        ]),
      },
      $transaction: jest.fn(
        async (callback: (value: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    };
    const handler = new HandwritingSetupPaymentHandler(prisma as never);

    await expect(
      handler.revokeInvoicePayment('invoice-a', 'admin-a'),
    ).resolves.toBe(2);

    expect(preparationUpdate).toHaveBeenCalledWith({
      where: { id: 'preparation-a' },
      data: expect.objectContaining({
        paidAt: null,
        paidInvoiceId: null,
        status: HandwritingPreparationStatus.AWAITING_PAYMENT,
        storageKey: 'private/client-pdf/v2.pdf',
      }),
    });
    expect(preparationUpdate).toHaveBeenCalledWith({
      where: { id: 'preparation-b' },
      data: { paidAt: null, paidInvoiceId: null },
    });
  });
});
