import { Readable } from 'node:stream';
import { PDFDocument } from 'pdf-lib';
import {
  HandwritingPreparationStatus,
  OrderStatus,
} from '../../generated/prisma/enums.js';
import { loadSystemHandwritingAsset } from '../compiler/handwriting/system-handwriting-assets.js';
import { AutomatedHandwritingService } from './automated-handwriting.service.js';
import { HandwritingSetupPaymentHandler } from './handwriting-setup-payment.handler.js';

/**
 * In-memory end-to-end flow of the payment gate:
 * template → PDF → precheck → AWAITING_PAYMENT → paid invoice → PENDING →
 * generation → AWAITING_CONFIRMATION → confirm → ACTIVE asset, order released.
 */

type Row = Record<string, unknown>;

function matches(row: Row, where: Row | undefined): boolean {
  if (where === undefined) return true;
  return Object.entries(where).every(([key, condition]) => {
    if (key === 'OR') {
      return (condition as Row[]).some((item) => matches(row, item));
    }
    const value = row[key];
    if (
      condition !== null &&
      typeof condition === 'object' &&
      !(condition instanceof Date)
    ) {
      const c = condition as Row;
      if ('not' in c) return value !== c.not;
      if ('in' in c) return (c.in as unknown[]).includes(value);
      if ('lt' in c) return (value as number | Date) < (c.lt as number | Date);
      if ('lte' in c)
        return (value as number | Date) <= (c.lte as number | Date);
      if ('gt' in c) return (value as number | Date) > (c.gt as number | Date);
      if ('gte' in c)
        return (value as number | Date) >= (c.gte as number | Date);
      return true;
    }
    return value === condition;
  });
}

function apply(row: Row, data: Row): void {
  for (const [key, value] of Object.entries(data)) {
    if (
      value !== null &&
      typeof value === 'object' &&
      'increment' in (value as Row)
    ) {
      row[key] = (row[key] as number) + ((value as Row).increment as number);
    } else {
      row[key] = value;
    }
  }
  row.updatedAt = new Date();
}

function table(rows: Row[]) {
  let sequence = 0;
  return {
    rows,
    findFirst: (args: { where?: Row } = {}) =>
      Promise.resolve(rows.find((row) => matches(row, args.where)) ?? null),
    findUnique: (args: { where: Row }) =>
      Promise.resolve(rows.find((row) => matches(row, args.where)) ?? null),
    findMany: (args: { where?: Row } = {}) =>
      Promise.resolve(rows.filter((row) => matches(row, args.where))),
    count: (args: { where?: Row } = {}) =>
      Promise.resolve(rows.filter((row) => matches(row, args.where)).length),
    create: (args: { data: Row }) => {
      sequence += 1;
      const row = {
        id: `${String(rows.length)}-${String(sequence)}`,
        createdAt: new Date(Date.now() + sequence),
        ...args.data,
      };
      rows.push(row);
      return Promise.resolve(row);
    },
    createMany: (args: { data: Row[] }) => {
      rows.push(...args.data);
      return Promise.resolve({ count: args.data.length });
    },
    update: (args: { where: Row; data: Row }) => {
      const row = rows.find((candidate) => matches(candidate, args.where));
      if (row === undefined) throw new Error('NOT_FOUND');
      apply(row, args.data);
      return Promise.resolve(row);
    },
    updateMany: (args: { where: Row; data: Row }) => {
      const selected = rows.filter((row) => matches(row, args.where));
      selected.forEach((row) => apply(row, args.data));
      return Promise.resolve({ count: selected.length });
    },
    upsert: (args: { where: Row; create: Row }) => {
      const existing = rows.find((row) => matches(row, args.where));
      if (existing !== undefined) return Promise.resolve(existing);
      rows.push(args.create);
      return Promise.resolve(args.create);
    },
  };
}

function world() {
  const client = {
    id: 'user-a',
    telegramId: 1n,
    role: 'CLIENT',
    isBlocked: false,
  } as const;
  const profile: Row = {
    id: 'profile-a',
    ownerId: client.id,
    type: 'CUSTOM',
    name: 'Мой почерк',
    status: 'DRAFT',
    previewStorageKey: null,
  };
  const preparation: Row = {
    id: 'preparation-a',
    profileId: 'profile-a',
    ownerId: client.id,
    status: HandwritingPreparationStatus.AWAITING_UPLOAD,
    storageKey: null,
    attempts: 0,
    availableAt: new Date(0),
    lockedAt: null,
    templateSentAt: null,
    paidAt: null,
    paidInvoiceId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const order: Row = {
    id: 'order-a',
    handwritingProfileId: 'profile-a',
    status: OrderStatus.WAITING_FOR_HANDWRITING,
    productionHoldReason: 'HANDWRITING_NOT_READY',
    version: 1,
  };
  const invoice: Row = {
    id: 'invoice-a',
    status: 'ISSUED',
    paidAt: null,
    order: { userId: client.id },
    priceSnapshot: {
      breakdown: {
        lineItems: [
          { kind: 'TARIFF', ruleCode: 'tariff:tv' },
          {
            kind: 'HANDWRITING_SETUP',
            ruleCode: 'handwriting-setup:profile-a',
          },
        ],
      },
    },
  };
  const tables = {
    handwritingPreparation: table([preparation]),
    handwritingSourceFile: table([]),
    handwritingAsset: table([]),
    adminAuditEvent: table([]),
    botNotification: table([]),
    order: table([order]),
    orderEvent: table([]),
    outboxMessage: table([]),
    invoice: table([invoice]),
    user: table([{ id: 'admin-a', role: 'ADMIN', isBlocked: false }]),
    pricingConfigurationVersion: table([
      {
        status: 'PUBLISHED',
        version: 3,
        rules: { customHandwritingSetupPrices: { CUSTOM_DEFAULT: '1500' } },
      },
    ]),
  };
  const prisma = {
    ...tables,
    handwritingProfile: {
      findFirst: () =>
        Promise.resolve({ ...profile, preparation, assets: [] as Row[] }),
      update: (args: { data: Row }) => {
        apply(profile, args.data);
        return Promise.resolve(profile);
      },
    },
    handwritingPreparation: {
      ...tables.handwritingPreparation,
      findFirst: async (args: { where?: Row; include?: Row } = {}) => {
        const row = await tables.handwritingPreparation.findFirst(args);
        return row === null
          ? null
          : args.include === undefined
            ? row
            : { ...row, profile };
      },
    },
    $transaction: (callback: (transaction: unknown) => Promise<unknown>) =>
      callback(prisma),
  };
  const objects = new Map<string, Buffer>();
  const storage = {
    put: async (stream: Readable, key: string) => {
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(chunk as Buffer);
      objects.set(key, Buffer.concat(chunks));
    },
    stat: (key: string) =>
      Promise.resolve(
        objects.has(key) ? { size: objects.get(key)!.length } : null,
      ),
    openReadStream: (key: string) =>
      Promise.resolve(Readable.from(objects.get(key)!)),
    delete: (key: string) => Promise.resolve(void objects.delete(key)),
  };
  const engine = {
    calls: [] as string[],
    generateTemplate: () => Promise.resolve(Buffer.from('%PDF-template')),
    precheck: () => {
      engine.calls.push('precheck');
      return Promise.resolve({
        status: 'OK',
        report: {
          schemaVersion: 1,
          templateVersion: 'HW-SFF-3.1',
          reference: 'REF',
          pageCount: 13,
          expectedPageCount: 13,
          problems: [],
        },
      });
    },
    process: () => {
      engine.calls.push('process');
      return Promise.resolve({
        status: 'WAITING_FOR_USER_APPROVAL',
        report: {
          schemaVersion: 1,
          templateVersion: 'HW-SFF-3.1',
          reference: 'REF',
          pageCount: 13,
          glyphCount: 169,
          requiredGlyphCount: 169,
          missingGlyphs: [],
          problems: [],
        },
        asset: loadSystemHandwritingAsset('INTER').asset,
        preview: Buffer.from('png'),
      });
    },
  };
  const service = new AutomatedHandwritingService(
    prisma as never,
    storage as never,
    {} as never,
    engine as never,
  );
  const payments = new HandwritingSetupPaymentHandler(prisma as never);
  return {
    client,
    preparation,
    profile,
    order,
    invoice,
    tables,
    engine,
    service,
    payments,
  };
}

async function filledPdf(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  for (let page = 0; page < 13; page += 1) pdf.addPage();
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

describe('custom handwriting payment gate (in-memory flow)', () => {
  it('generates the SFF only after the setup payment and releases the order', async () => {
    const w = world();

    // 2/5 — the bot sends the personal template.
    await w.service.sendTemplate(w.client as never, 'profile-a');
    expect(w.preparation.templateSentAt).toBeInstanceOf(Date);

    // 3/5 — the filled PDF goes to the precheck, not to generation.
    const body = await filledPdf();
    const accepted = await w.service.acceptSamples(
      w.client as never,
      'profile-a',
      {
        originalName: 'filled.pdf',
        declaredMimeType: 'application/pdf',
        declaredSize: body.length,
        stream: Readable.from(body),
      },
    );
    expect(accepted.status).toBe(HandwritingPreparationStatus.PRECHECKING);

    // Generation worker ignores it: nothing is paid yet.
    await w.service.processNext();
    expect(w.engine.calls).toEqual([]);

    // 4/5 — precheck passes, payment is awaited.
    await w.service.precheckNext();
    expect(w.preparation.status).toBe(
      HandwritingPreparationStatus.AWAITING_PAYMENT,
    );
    await w.service.processNext();
    expect(w.engine.calls).toEqual(['precheck']);

    // Even a PENDING set by hand is not generated without paidAt.
    w.preparation.status = HandwritingPreparationStatus.PENDING;
    await w.service.processNext();
    expect(w.engine.calls).toEqual(['precheck']);
    w.preparation.status = HandwritingPreparationStatus.AWAITING_PAYMENT;

    // An unpaid invoice is not a key.
    await expect(w.payments.handleInvoicePaid('invoice-a')).resolves.toBe(0);

    // The administrator confirms the order invoice with the setup line.
    w.invoice.status = 'PAID';
    await expect(
      w.payments.handleInvoicePaid('invoice-a', 'admin-a'),
    ).resolves.toBe(1);
    expect(w.preparation).toMatchObject({
      status: HandwritingPreparationStatus.PENDING,
      paidInvoiceId: 'invoice-a',
    });
    expect(w.preparation.paidAt).toBeInstanceOf(Date);
    // Replayed event changes nothing.
    await expect(w.payments.handleInvoicePaid('invoice-a')).resolves.toBe(0);

    // 5/5 — generation → preview → client confirmation.
    await w.service.processNext();
    expect(w.engine.calls).toEqual(['precheck', 'process']);
    expect(w.preparation.status).toBe(
      HandwritingPreparationStatus.AWAITING_CONFIRMATION,
    );
    await w.service.confirm(w.client as never, 'profile-a');

    expect(w.preparation.status).toBe(HandwritingPreparationStatus.COMPLETED);
    expect(w.profile.status).toBe('ACTIVE');
    expect(w.tables.handwritingAsset.rows).toEqual([
      expect.objectContaining({
        profileId: 'profile-a',
        version: 1,
        status: 'ACTIVE',
        schemaVersion: 1,
      }),
    ]);
    expect(w.order).toMatchObject({
      status: OrderStatus.PAID,
      productionHoldReason: null,
    });
    expect(
      w.tables.adminAuditEvent.rows.map((row) => row.action as string),
    ).toEqual([
      'HANDWRITING_TEMPLATE_SENT',
      'HANDWRITING_PRECHECK_PASSED',
      'HANDWRITING_SETUP_PAID',
      'HANDWRITING_ASSET_ACTIVATED',
    ]);
    expect(
      w.tables.botNotification.rows.map((row) => row.type as string),
    ).toEqual([
      'HANDWRITING_PRECHECK_PASSED',
      'HANDWRITING_PAYMENT_CONFIRMED',
      'HANDWRITING_PREVIEW_READY',
      'HANDWRITING_READY',
    ]);
  });
});
