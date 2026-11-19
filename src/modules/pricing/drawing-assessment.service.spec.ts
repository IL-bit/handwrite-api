import { jest } from '@jest/globals';
import type { PrismaService } from '../../database/prisma.service.js';
import { DrawingAssessmentService } from './drawing-assessment.service.js';

describe('DrawingAssessmentService.ensureCandidates', () => {
  it('confirms every picture by the tariff and asks no administrator', async () => {
    const upsert = jest
      .fn<(args: unknown) => Promise<object>>()
      .mockResolvedValue({});
    const updateMany = jest
      .fn<(args: unknown) => Promise<object>>()
      .mockResolvedValue({ count: 0 });
    const notification = jest
      .fn<(args: unknown) => Promise<object>>()
      .mockResolvedValue({});
    const transaction = {
      documentAnalysis: {
        findFirst: jest.fn(() =>
          Promise.resolve({
            contentSummary: { embeddedImages: 2 },
          }),
        ),
      },
      orderDrawingAssessment: { upsert, updateMany },
      botNotification: { upsert: notification },
      user: { findFirst: jest.fn(() => Promise.resolve({ id: 'admin-1' })) },
    };
    const prisma = {
      $transaction: (run: (client: typeof transaction) => unknown) =>
        Promise.resolve(run(transaction)),
    } as unknown as PrismaService;

    const count = await new DrawingAssessmentService(prisma).ensureCandidates(
      'order-1',
      'analysis-1',
    );

    expect(count).toBe(2);
    expect(upsert).toHaveBeenCalledTimes(2);
    for (const [args] of upsert.mock.calls) {
      expect(args).toMatchObject({
        create: { status: 'CONFIRMED', source: 'AUTOMATIC' },
      });
    }
    // pictures left waiting by the old manual review are released
    expect(updateMany).toHaveBeenCalledWith({
      where: { analysisId: 'analysis-1', status: 'PROPOSED' },
      data: expect.objectContaining({ status: 'CONFIRMED' }),
    });
    expect(notification).not.toHaveBeenCalled();
  });
});
