import { jest } from '@jest/globals';
import { UserRole } from '../../generated/prisma/enums.js';
import { CompilationApplicationService } from './compilation-application.service.js';

describe('CompilationApplicationService', () => {
  it('rejects a custom font that is not owned by the order customer', async () => {
    const handwritingFindFirst = jest.fn().mockResolvedValue(null);
    const transaction = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'order-id' }]),
      compilationJob: { findUnique: jest.fn().mockResolvedValue(null) },
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'order-id',
          userId: 'client-id',
          status: 'PAID',
          paymentHold: false,
          handwritingProfileId: 'foreign-custom-id',
        }),
      },
      orderFile: {
        findFirst: jest.fn().mockResolvedValue({ id: 'source-id' }),
      },
      documentAnalysis: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'analysis-id',
          pageCount: 1,
          rendererName: 'renderer',
          rendererVersion: '1',
        }),
      },
      handwritingProfile: { findFirst: handwritingFindFirst },
      handwritingAsset: { findFirst: jest.fn().mockResolvedValue(null) },
      compilerConfigurationVersion: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      orderToolSelection: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new CompilationApplicationService(
      {
        $transaction: jest.fn(
          async (callback: (value: typeof transaction) => Promise<unknown>) =>
            callback(transaction),
        ),
      } as never,
      {} as never,
    );
    const admin = {
      id: 'admin-id',
      role: UserRole.ADMIN,
      isBlocked: false,
    } as never;

    await expect(
      service.startCompilation(admin, 'order-id', 'idempotency-key'),
    ).rejects.toThrow('Handwriting profile is unavailable');
    expect(handwritingFindFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: 'foreign-custom-id',
        OR: expect.arrayContaining([
          expect.objectContaining({
            type: 'CUSTOM',
            ownerId: 'client-id',
            preparation: { is: { status: 'COMPLETED' } },
          }),
        ]),
      }),
    });
  });
});
