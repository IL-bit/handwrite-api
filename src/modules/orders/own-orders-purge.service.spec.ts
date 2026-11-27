import { jest } from '@jest/globals';
import { ForbiddenException } from '@nestjs/common';
import type { User } from '../../generated/prisma/client.js';
import { UserRole } from '../../generated/prisma/enums.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { StoragePort } from '../storage/storage.port.js';
import {
  OWN_ORDERS_PURGE_FORBIDDEN,
  OwnOrdersPurgeService,
} from './own-orders-purge.service.js';

type Call = { model: string; method: string; args: unknown };

const ADMIN = {
  id: 'admin-user',
  telegramId: 1n,
  role: UserRole.ADMIN,
  isBlocked: false,
} as User;

/**
 * A Prisma stand-in that records every call. `rows` answers findMany per
 * model; deletes report one row per id they were given.
 */
function fakePrisma(
  current: { role: UserRole; isBlocked: boolean } | null,
  rows: Record<string, unknown[]> = {},
) {
  const calls: Call[] = [];
  let invoicesLeft = (rows.invoice ?? []).length;
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, method: string) => (args: unknown) => {
          calls.push({ model: name, method, args });
          if (name === 'user' && method === 'findUnique') {
            return Promise.resolve(current);
          }
          if (method === 'count') return Promise.resolve(3);
          if (method === 'findMany') {
            if (
              name === 'invoice' &&
              calls.some(
                (c) => c.method === 'deleteMany' && c.model === 'invoice',
              )
            ) {
              return Promise.resolve(
                (rows.invoice ?? []).slice(0, invoicesLeft),
              );
            }
            return Promise.resolve(rows[name] ?? []);
          }
          if (method === 'deleteMany') {
            const where = (args as { where: { id?: { in?: unknown[] } } })
              .where;
            const count = where.id?.in?.length ?? 0;
            if (name === 'invoice') {
              invoicesLeft = 0;
              return Promise.resolve({ count: (rows.invoice ?? []).length });
            }
            return Promise.resolve({ count });
          }
          return Promise.resolve({ count: 0 });
        },
      },
    );
  const client = new Proxy(
    {},
    {
      get: (_target, name: string) => {
        if (name === '$transaction') {
          return (fn: (tx: unknown) => Promise<unknown>) => fn(client);
        }
        return model(name);
      },
    },
  );
  return { prisma: client as unknown as PrismaService, calls };
}

function storage() {
  const deleted: string[] = [];
  return {
    deleted,
    port: {
      delete: jest.fn((key: string) => {
        deleted.push(key);
        return Promise.resolve();
      }),
    } as unknown as StoragePort,
  };
}

describe('OwnOrdersPurgeService', () => {
  it.each([
    ['a client', { role: UserRole.CLIENT, isBlocked: false }],
    ['a blocked admin', { role: UserRole.ADMIN, isBlocked: true }],
    ['an unknown user', null],
  ])('refuses %s and deletes nothing', async (_label, current) => {
    const { prisma, calls } = fakePrisma(current, {
      order: [{ id: 'o1' }],
    });
    const service = new OwnOrdersPurgeService(prisma, storage().port);

    await expect(service.purgeOwn(ADMIN)).rejects.toThrow(
      new ForbiddenException(OWN_ORDERS_PURGE_FORBIDDEN),
    );
    await expect(service.countOwn(ADMIN)).rejects.toThrow(ForbiddenException);
    expect(calls.filter((c) => c.method !== 'findUnique')).toEqual([]);
  });

  it('counts only the administrator’s own orders', async () => {
    const { prisma, calls } = fakePrisma({
      role: UserRole.ADMIN,
      isBlocked: false,
    });
    const service = new OwnOrdersPurgeService(prisma, storage().port);

    await expect(service.countOwn(ADMIN)).resolves.toBe(3);
    expect(calls.find((c) => c.method === 'count')?.args).toEqual({
      where: { userId: ADMIN.id },
    });
  });

  it('deletes only orders owned by the administrator, children first', async () => {
    const { prisma, calls } = fakePrisma(
      { role: UserRole.ADMIN, isBlocked: false },
      {
        order: [{ id: 'o1' }, { id: 'o2' }],
        orderFile: [
          { id: 'f1', storageKey: 'orders/f1.docx', deletedAt: null },
          { id: 'f2', storageKey: 'orders/f2.docx', deletedAt: new Date() },
        ],
        compilation: [
          { id: 'c1', artifacts: [{ storageKey: 'compiled/c1.json' }] },
        ],
        productionArtifact: [{ id: 'pa1', storageKey: 'nc/pa1.nc' }],
        archive: [{ id: 'a1', storageKey: null }],
        invoice: [{ id: 'i1' }],
      },
    );
    const files = storage();
    const service = new OwnOrdersPurgeService(prisma, files.port);

    const result = await service.purgeOwn(ADMIN);

    expect(result).toEqual({ orders: 2, storageObjects: 3 });
    // the only lookup that picks orders is by the administrator's id
    const orderLookup = calls.find(
      (c) => c.model === 'order' && c.method === 'findMany',
    );
    expect(orderLookup?.args).toMatchObject({ where: { userId: ADMIN.id } });
    const finalDelete = calls.find(
      (c) => c.model === 'order' && c.method === 'deleteMany',
    );
    expect(finalDelete?.args).toEqual({
      where: { id: { in: ['o1', 'o2'] }, userId: ADMIN.id },
    });
    // every other where clause is bounded by ids derived from those orders
    for (const call of calls) {
      if (call.method !== 'deleteMany' && call.method !== 'updateMany') {
        continue;
      }
      expect(JSON.stringify(call.args)).toMatch(/"in":/u);
    }
    const order = (model: string) =>
      calls.findIndex((c) => c.model === model && c.method === 'deleteMany');
    expect(order('productionArtifact')).toBeLessThan(order('compilation'));
    expect(order('compilation')).toBeLessThan(order('orderFile'));
    expect(order('paymentAttempt')).toBeLessThan(order('invoice'));
    expect(order('invoice')).toBeLessThan(order('priceQuote'));
    expect(order('documentAnalysis')).toBeLessThan(order('orderFile'));
    expect(order('orderFile')).toBeLessThan(order('order'));
    expect(
      calls.find((c) => c.model === 'adminAuditEvent')?.args,
    ).toMatchObject({
      data: { actorUserId: ADMIN.id, action: 'OWN_ORDERS_PURGED' },
    });
    // already erased files are not deleted twice
    expect(files.deleted.sort()).toEqual([
      'compiled/c1.json',
      'nc/pa1.nc',
      'orders/f1.docx',
    ]);
  });

  it('does nothing when the administrator has no orders', async () => {
    const { prisma, calls } = fakePrisma({
      role: UserRole.ADMIN,
      isBlocked: false,
    });
    const service = new OwnOrdersPurgeService(prisma, storage().port);

    await expect(service.purgeOwn(ADMIN)).resolves.toEqual({
      orders: 0,
      storageObjects: 0,
    });
    expect(calls.filter((c) => c.method === 'deleteMany')).toEqual([]);
  });
});
