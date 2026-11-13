import { jest } from '@jest/globals';
import { SupportService } from './support.service.js';

const client = {
  id: 'client-id',
  role: 'CLIENT',
  isBlocked: false,
} as never;

const admin = {
  id: 'admin-id',
  role: 'ADMIN',
  isBlocked: false,
} as never;

describe('SupportService', () => {
  it('creates one durable ticket/message and notifies the administrator', async () => {
    const ticketCreate = jest.fn().mockResolvedValue({
      id: 'ticket-id',
      publicId: 'HW-SUP-1234',
      status: 'WAITING_FOR_ADMIN',
      order: null,
      messages: [{ text: 'Нужна помощь' }],
    });
    const notificationCreate = jest.fn();
    const transaction = {
      supportTicket: { create: ticketCreate },
      botNotification: { create: notificationCreate },
    };
    const prisma = {
      supportTicket: {
        findUnique: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
      },
      user: { findFirst: jest.fn().mockResolvedValue({ id: 'admin-id' }) },
      $transaction: jest.fn(
        async (callback: (value: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    };
    const service = new SupportService(
      prisma as never,
      {
        get: jest.fn().mockReturnValue('100'),
      } as never,
    );

    const ticket = await service.createTicket(client, '  Нужна помощь  ', 42n);

    expect(ticket.publicId).toBe('HW-SUP-1234');
    expect(ticketCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: 'client-id',
          sourceUpdateId: 42n,
          messages: {
            create: expect.objectContaining({
              text: 'Нужна помощь',
              sourceUpdateId: 42n,
            }),
          },
        }),
      }),
    );
    expect(notificationCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ type: 'SUPPORT_TICKET_CREATED' }),
      }),
    );
  });

  it('stores an admin reply and queues client delivery', async () => {
    const messageCreate = jest.fn();
    const ticketUpdate = jest.fn().mockResolvedValue({
      id: 'ticket-id',
      publicId: 'HW-SUP-1234',
      status: 'WAITING_FOR_USER',
    });
    const notificationCreate = jest.fn();
    const transaction = {
      supportMessage: { create: messageCreate },
      supportTicket: { update: ticketUpdate },
      botNotification: { create: notificationCreate },
    };
    const prisma = {
      supportMessage: {
        findUnique: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
      },
      supportTicket: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'ticket-id',
          publicId: 'HW-SUP-1234',
          userId: 'client-id',
          status: 'WAITING_FOR_ADMIN',
        }),
      },
      $transaction: jest.fn(
        async (callback: (value: typeof transaction) => Promise<unknown>) =>
          callback(transaction),
      ),
    };
    const service = new SupportService(
      prisma as never,
      {
        get: jest.fn().mockReturnValue('100'),
      } as never,
    );

    await service.addAdminMessage(admin, 'ticket-id', 'Ответ', 43n);

    expect(messageCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        authorKind: 'ADMIN',
        authorUserId: 'admin-id',
        sourceUpdateId: 43n,
      }),
    });
    expect(notificationCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'client-id',
        type: 'SUPPORT_ADMIN_REPLY',
      }),
    });
  });
});
