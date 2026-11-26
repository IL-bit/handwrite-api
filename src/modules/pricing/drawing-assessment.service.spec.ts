import { jest } from '@jest/globals';
import type { PrismaService } from '../../database/prisma.service.js';
import { DrawingAssessmentService } from './drawing-assessment.service.js';

describe('DrawingAssessmentService.ensureCandidates', () => {
  it('confirms every picture by the tariff with one bulk insert, outside a transaction', async () => {
    const createMany = jest
      .fn<(args: unknown) => Promise<object>>()
      .mockResolvedValue({ count: 40 });
    const updateMany = jest
      .fn<(args: unknown) => Promise<object>>()
      .mockResolvedValue({ count: 0 });
    const transactionSpy = jest.fn();
    const prisma = {
      $transaction: transactionSpy,
      documentAnalysis: {
        findFirst: jest.fn(() =>
          Promise.resolve({ contentSummary: { embeddedImages: 40 } }),
        ),
      },
      orderDrawingAssessment: { createMany, updateMany },
    } as unknown as PrismaService;

    const count = await new DrawingAssessmentService(prisma).ensureCandidates(
      'order-1',
      'analysis-1',
    );

    expect(count).toBe(40);
    // a 35-page DOCX with many pictures used to overrun the 5 s interactive
    // transaction with one upsert per picture (P2028)
    expect(transactionSpy).not.toHaveBeenCalled();
    expect(createMany).toHaveBeenCalledTimes(1);
    const [args] = createMany.mock.calls[0] as [
      { data: Array<Record<string, unknown>>; skipDuplicates: boolean },
    ];
    expect(args.skipDuplicates).toBe(true);
    expect(args.data).toHaveLength(40);
    expect(args.data[39]).toMatchObject({
      stableKey: 'image:39',
      status: 'CONFIRMED',
      source: 'AUTOMATIC',
    });
    // pictures left waiting by the old manual review are released
    expect(updateMany).toHaveBeenCalledWith({
      where: { analysisId: 'analysis-1', status: 'PROPOSED' },
      data: expect.objectContaining({ status: 'CONFIRMED' }),
    });
  });
});
