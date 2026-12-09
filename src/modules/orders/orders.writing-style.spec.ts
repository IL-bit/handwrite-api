/* eslint-disable @typescript-eslint/require-await -- async mocks mirror Prisma */
import { jest } from '@jest/globals';
import { ConflictException } from '@nestjs/common';
import type { HandwritingAsset } from '../compiler/compilation.types.js';
import { CURSIVE_LETTERS } from '../compiler/handwriting/cursive.js';
import { createPrototypeHandwritingAsset } from '../compiler/handwriting/prototype-handwriting.asset.js';
import { OrdersService } from './orders.service.js';

function withCursive(asset: HandwritingAsset): HandwritingAsset {
  return {
    ...asset,
    glyphs: asset.glyphs.map((glyph) =>
      CURSIVE_LETTERS.has(glyph.unicodeSequence)
        ? {
            ...glyph,
            variants: [
              ...glyph.variants,
              {
                id: 'cursive',
                strokes: glyph.variants[0]!.strokes,
                cursive: {
                  entry: { x: 0, y: 714 },
                  exit: { x: 600, y: 714 },
                },
              },
            ],
          }
        : glyph,
    ),
  };
}

const user = { id: 'user-1', role: 'CLIENT', isBlocked: false } as never;

function setup(options: {
  asset: HandwritingAsset | null;
  status?: string;
  writingStyle?: string;
}) {
  const order = {
    id: 'order-1',
    userId: 'user-1',
    status: options.status ?? 'CONFIGURING',
    version: 4,
    handwritingProfileId: 'profile-1',
    writingStyle: options.writingStyle ?? 'PRINT',
  };
  const updateMany = jest.fn(async () => ({ count: 1 }));
  const events: unknown[] = [];
  const assetFindFirst = jest.fn(async () =>
    options.asset === null ? null : { data: options.asset },
  );
  const transaction = {
    order: {
      findUnique: jest.fn(async () => order),
      findUniqueOrThrow: jest.fn(async () => ({
        ...order,
        writingStyle: 'CURSIVE',
      })),
      updateMany,
    },
    orderEvent: {
      create: jest.fn(async ({ data }: { data: unknown }) => {
        events.push(data);
        return data;
      }),
    },
    handwritingAsset: { findFirst: assetFindFirst },
  };
  const prisma = {
    $transaction: jest.fn(
      async (callback: (value: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
    ),
    handwritingAsset: { findFirst: assetFindFirst },
  };
  return {
    service: new OrdersService(prisma as never),
    updateMany,
    events,
    assetFindFirst,
  };
}

describe('OrdersService writing style («пропись»)', () => {
  it('offers «пропись» only for the client’s own handwriting with joined letters', async () => {
    expect(
      await setup({
        asset: withCursive(createPrototypeHandwritingAsset()),
      }).service.supportsCursive(user, 'profile-1'),
    ).toBe(true);
    expect(
      await setup({
        asset: createPrototypeHandwritingAsset(),
      }).service.supportsCursive(user, 'profile-1'),
    ).toBe(false);
    const { service, assetFindFirst } = setup({ asset: null });
    expect(await service.supportsCursive(user, 'profile-1')).toBe(false);
    // only CUSTOM, owned, ACTIVE profiles are looked at
    expect(assetFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          profile: {
            type: 'CUSTOM',
            ownerId: 'user-1',
            status: 'ACTIVE',
          },
        }),
      }),
    );
  });

  it('stores «пропись» without touching pricing', async () => {
    const { service, updateMany, events } = setup({
      asset: withCursive(createPrototypeHandwritingAsset()),
    });

    await service.selectWritingStyle(user, 'order-1', 'CURSIVE', 'key-1');

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'order-1', version: 4 },
      data: { writingStyle: 'CURSIVE', version: { increment: 1 } },
    });
    expect(events).toEqual([
      expect.objectContaining({
        type: 'ORDER_WRITING_STYLE_SELECTED',
        metadata: { writingStyle: 'CURSIVE' },
      }),
    ]);
  });

  it('refuses «пропись» when the handwriting has no joined letters', async () => {
    const { service, updateMany } = setup({
      asset: createPrototypeHandwritingAsset(),
    });

    await expect(
      service.selectWritingStyle(user, 'order-1', 'CURSIVE', 'key-1'),
    ).rejects.toThrow(new ConflictException('CURSIVE_NOT_AVAILABLE'));
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('refuses print for a handwriting with joined letters', async () => {
    const { service, updateMany } = setup({
      asset: withCursive(createPrototypeHandwritingAsset()),
      writingStyle: 'CURSIVE',
    });

    await expect(
      service.selectWritingStyle(user, 'order-1', 'PRINT', 'key-1'),
    ).rejects.toThrow(new ConflictException('PRINT_NOT_AVAILABLE'));
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('keeps print for a print handwriting and is idempotent', async () => {
    const { service, updateMany } = setup({ asset: null });

    await service.selectWritingStyle(user, 'order-1', 'PRINT', 'key-1');

    expect(updateMany).not.toHaveBeenCalled();
  });
});
