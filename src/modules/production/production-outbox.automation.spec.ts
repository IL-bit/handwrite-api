/* eslint-disable @typescript-eslint/require-await -- async mocks mirror Prisma */
import { ConflictException } from '@nestjs/common';
import { jest } from '@jest/globals';
import { ProductionOutboxWorker } from './production-outbox.worker.js';
import { createNegativeYPlotterProfile } from '../../../test/fixtures/plotter-profile.js';

type AnyMock = jest.Mock<(...args: any[]) => any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function harness(options: {
  eventType: string;
  payload: Record<string, unknown>;
  attempts?: number;
  autoNc?: boolean;
  profiles?: Array<{ id: string; configuration: unknown }>;
  admins?: Array<{ id: string }>;
  generateError?: Error;
}) {
  const outboxUpdate: AnyMock = jest.fn(async () => ({ count: 1 }));
  const jobUpdate: AnyMock = jest.fn(async () => ({ count: 1 }));
  const notificationUpsert: AnyMock = jest.fn(async () => ({}));
  const admin = { id: 'admin-id', role: 'ADMIN', isBlocked: false };
  const prisma = {
    outboxMessage: {
      findFirst: jest.fn(async () => ({
        id: 'message-id',
        eventType: options.eventType,
        payload: options.payload,
        attempts: options.attempts ?? 0,
      })),
      updateMany: outboxUpdate,
    },
    productionJob: {
      findUnique: jest.fn(async () => ({
        id: 'job-id',
        status: 'QUEUED',
        compilationId: null,
        order: { publicId: 'HW-1001' },
      })),
      findFirst: jest.fn(async () => ({
        id: 'job-id',
        failureCode: 'TOOL_MAPPING_IS_REQUIRED_FOR_MAIN_TEXT',
        order: {
          publicId: 'HW-1001',
          mediaType: null,
          selectedMediaType: { code: 'A4' },
        },
      })),
      updateMany: jobUpdate,
    },
    plotterProfile: {
      findMany: jest.fn(async () => options.profiles ?? []),
    },
    user: {
      findFirst: jest.fn(async () => admin),
      findMany: jest.fn(async () => options.admins ?? [{ id: admin.id }]),
    },
    botNotification: { upsert: notificationUpsert },
  };
  const startCompilationForSystem: AnyMock = jest.fn(async () => ({
    id: 'compilation-id',
  }));
  const generate: AnyMock = jest.fn(async () => {
    if (options.generateError !== undefined) throw options.generateError;
    return { pageShifts: [] };
  });
  const worker = new ProductionOutboxWorker(
    prisma as never,
    { ensureInitialForPaidOrder: jest.fn() } as never,
    {
      get: jest.fn((key: string) =>
        key === 'PRODUCTION_AUTO_NC_ENABLED' ? options.autoNc === true : false,
      ),
    } as never,
    { startCompilationForSystem } as never,
    { generate } as never,
  );
  return {
    worker,
    outboxUpdate,
    jobUpdate,
    notificationUpsert,
    startCompilationForSystem,
    generate,
    admin,
  };
}

function notificationPayload(upsert: AnyMock): Record<string, unknown> {
  const call = upsert.mock.calls[0]?.[0] as {
    create: { type: string; payload: Record<string, unknown> };
  };
  return { type: call.create.type, ...call.create.payload };
}

describe('ProductionOutboxWorker automation', () => {
  it('starts compilation automatically after a job is queued and notifies the admin', async () => {
    const h = harness({
      eventType: 'production.job-queued.v1',
      payload: { orderId: 'order-id', productionJobId: 'job-id' },
    });

    await h.worker.runOnce();

    expect(h.startCompilationForSystem).toHaveBeenCalledWith(
      'order-id',
      'auto-compile:job-id',
    );
    expect(notificationPayload(h.notificationUpsert)).toMatchObject({
      type: 'PRODUCTION_JOB_QUEUED',
      orderPublicId: 'HW-1001',
      productionJobId: 'job-id',
      compilation: 'STARTED',
    });
    expect(h.outboxUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ processedAt: expect.any(Date) }),
      }),
    );
  });

  it('records a precondition failure once and does not retry it', async () => {
    const h = harness({
      eventType: 'production.job-queued.v1',
      payload: { orderId: 'order-id', productionJobId: 'job-id' },
    });
    h.startCompilationForSystem.mockRejectedValue(
      new ConflictException('Tool mapping is required for MAIN_TEXT'),
    );

    await h.worker.runOnce();

    expect(h.jobUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          failureCode: 'TOOL_MAPPING_IS_REQUIRED_FOR_MAIN_TEXT',
          failureReason: 'Tool mapping is required for MAIN_TEXT',
        },
      }),
    );
    expect(notificationPayload(h.notificationUpsert)).toMatchObject({
      compilation: 'FAILED',
      errorCode: 'TOOL_MAPPING_IS_REQUIRED_FOR_MAIN_TEXT',
    });
    // Processed on the first attempt: no availableAt back-off, no retry.
    expect(h.outboxUpdate).toHaveBeenCalledTimes(1);
    expect(h.outboxUpdate.mock.calls[0]?.[0]).toMatchObject({
      data: { processedAt: expect.any(Date), lastErrorCode: null },
    });
  });

  it('uses an explicit precondition code such as HANDWRITING_NOT_READY', async () => {
    const h = harness({
      eventType: 'production.job-queued.v1',
      payload: { orderId: 'order-id', productionJobId: 'job-id' },
    });
    h.startCompilationForSystem.mockRejectedValue(
      new ConflictException({
        code: 'HANDWRITING_NOT_READY',
        message: 'Verified handwriting asset is required for compilation',
      }),
    );

    await h.worker.runOnce();

    expect(notificationPayload(h.notificationUpsert)).toMatchObject({
      errorCode: 'HANDWRITING_NOT_READY',
    });
  });

  it('retries transient failures through the outbox', async () => {
    const h = harness({
      eventType: 'production.job-queued.v1',
      payload: { orderId: 'order-id', productionJobId: 'job-id' },
    });
    h.startCompilationForSystem.mockRejectedValue(new Error('ECONNRESET'));

    await expect(h.worker.runOnce()).rejects.toThrow('ECONNRESET');

    expect(h.notificationUpsert).not.toHaveBeenCalled();
    expect(h.outboxUpdate.mock.calls[0]?.[0]).toMatchObject({
      data: { availableAt: expect.any(Date) },
    });
  });

  it('notifies that compilation is ready without generating NC by default', async () => {
    const h = harness({
      eventType: 'compilation.completed.v1',
      payload: { orderId: 'order-id', compilationId: 'compilation-id' },
    });

    await h.worker.runOnce();

    expect(h.generate).not.toHaveBeenCalled();
    expect(h.jobUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { failureCode: null, failureReason: null },
      }),
    );
    expect(notificationPayload(h.notificationUpsert)).toMatchObject({
      type: 'PRODUCTION_COMPILATION_READY',
      autoNc: 'DISABLED',
    });
  });

  it('generates NC automatically behind the flag with exactly one matching profile', async () => {
    const h = harness({
      eventType: 'compilation.completed.v1',
      payload: { orderId: 'order-id', compilationId: 'compilation-id' },
      autoNc: true,
      profiles: [
        { id: 'profile-id', configuration: createNegativeYPlotterProfile() },
      ],
    });

    await h.worker.runOnce();

    expect(h.generate).toHaveBeenCalledWith(
      h.admin,
      'job-id',
      'compilation-id',
      'profile-id',
      { automatic: true },
    );
    expect(notificationPayload(h.notificationUpsert)).toMatchObject({
      autoNc: 'GENERATED',
    });
  });

  it('skips automatic NC when no verified profile supports the media', async () => {
    const h = harness({
      eventType: 'compilation.completed.v1',
      payload: { orderId: 'order-id', compilationId: 'compilation-id' },
      autoNc: true,
      profiles: [],
    });

    await h.worker.runOnce();

    expect(h.generate).not.toHaveBeenCalled();
    expect(notificationPayload(h.notificationUpsert)).toMatchObject({
      autoNc: 'SKIPPED',
      errorCode: 'NO_MATCHING_VERIFIED_PROFILE',
    });
  });

  it('records an automatic NC failure on the job and tells every admin', async () => {
    const h = harness({
      eventType: 'compilation.completed.v1',
      payload: { orderId: 'order-id', compilationId: 'compilation-id' },
      autoNc: true,
      profiles: [
        { id: 'profile-id', configuration: createNegativeYPlotterProfile() },
      ],
      admins: [{ id: 'admin-a' }, { id: 'admin-b' }],
      generateError: new ConflictException(
        'Unsupported media placement: profile HW v1 does not support media A4',
      ),
    });

    await h.worker.runOnce();

    expect(h.jobUpdate).toHaveBeenCalledWith({
      where: { id: 'job-id', status: 'QUEUED' },
      data: {
        failureCode: 'UNSUPPORTED_MEDIA_PLACEMENT',
        failureReason:
          'Unsupported media placement: profile HW v1 does not support media A4',
      },
    });
    expect(h.notificationUpsert).toHaveBeenCalledTimes(2);
    const recipients = h.notificationUpsert.mock.calls.map(
      (call) => (call[0] as { create: { userId: string } }).create.userId,
    );
    expect(recipients).toEqual(['admin-a', 'admin-b']);
    expect(notificationPayload(h.notificationUpsert)).toMatchObject({
      autoNc: 'FAILED',
      errorCode: 'UNSUPPORTED_MEDIA_PLACEMENT',
    });
  });
});
