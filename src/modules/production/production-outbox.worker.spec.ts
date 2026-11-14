import { jest } from '@jest/globals';
import { ProductionOutboxWorker } from './production-outbox.worker.js';

describe('ProductionOutboxWorker', () => {
  it('queues production after a handwriting hold release event', async () => {
    const ensureInitialForPaidOrder = jest.fn().mockResolvedValue({});
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const worker = new ProductionOutboxWorker(
      {
        outboxMessage: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'message-id',
            eventType: 'order.production-hold-released.v1',
            payload: { orderId: 'order-id' },
          }),
          updateMany,
        },
        order: {
          findUnique: jest.fn().mockResolvedValue({
            status: 'PAID',
            paymentHold: false,
          }),
        },
      } as never,
      { ensureInitialForPaidOrder } as never,
      { get: jest.fn().mockReturnValue(false) } as never,
    );

    await worker.runOnce();

    expect(ensureInitialForPaidOrder).toHaveBeenCalledWith('order-id');
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ processedAt: expect.any(Date) }),
      }),
    );
  });

  it('reconciles a paid order without a production job', async () => {
    const ensureInitialForPaidOrder = jest.fn().mockResolvedValue({});
    const worker = new ProductionOutboxWorker(
      {
        outboxMessage: { findFirst: jest.fn().mockResolvedValue(null) },
        order: {
          findFirst: jest.fn().mockResolvedValue({ id: 'stuck-order' }),
        },
      } as never,
      { ensureInitialForPaidOrder } as never,
      { get: jest.fn().mockReturnValue(false) } as never,
    );

    await worker.runOnce();

    expect(ensureInitialForPaidOrder).toHaveBeenCalledWith('stuck-order');
  });
});
