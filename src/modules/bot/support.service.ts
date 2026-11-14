import { randomBytes } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { User } from '../../generated/prisma/client.js';
import {
  SupportAuthorKind,
  SupportTicketStatus,
  UserRole,
} from '../../generated/prisma/enums.js';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { PrismaService } from '../../database/prisma.service.js';

const MAX_MESSAGE_LENGTH = 4_000;
const MAX_TICKETS_PER_HOUR = 5;
const MAX_MESSAGES_PER_HOUR = 30;

@Injectable()
export class SupportService {
  private readonly adminTelegramId?: string;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.adminTelegramId = config.get('TELEGRAM_ADMIN_ID', { infer: true });
  }

  async createTicket(
    user: User,
    text: string,
    sourceUpdateId: bigint,
    orderId?: string,
  ) {
    this.assertClient(user);
    const normalized = this.message(text);
    const duplicate = await this.prisma.supportTicket.findUnique({
      where: { sourceUpdateId },
      include: { messages: { orderBy: { createdAt: 'asc' }, take: 1 } },
    });
    if (duplicate !== null) return duplicate;
    const since = new Date(Date.now() - 60 * 60 * 1_000);
    const recent = await this.prisma.supportTicket.count({
      where: { userId: user.id, createdAt: { gte: since } },
    });
    if (recent >= MAX_TICKETS_PER_HOUR) {
      throw new HttpException(
        'Support ticket rate limit reached',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (orderId !== undefined) {
      const order = await this.prisma.order.findFirst({
        where: { id: orderId, userId: user.id },
        select: { id: true },
      });
      if (order === null) throw new NotFoundException('Order not found');
    }
    const admin = await this.currentAdmin();
    return this.prisma.$transaction(async (transaction) => {
      const ticket = await transaction.supportTicket.create({
        data: {
          publicId: `HW-SUP-${randomBytes(4).toString('hex').toUpperCase()}`,
          userId: user.id,
          orderId: orderId ?? null,
          status: SupportTicketStatus.WAITING_FOR_ADMIN,
          sourceUpdateId,
          messages: {
            create: {
              authorKind: SupportAuthorKind.USER,
              authorUserId: user.id,
              text: normalized,
              sourceUpdateId,
            },
          },
        },
        include: { messages: true, order: { select: { publicId: true } } },
      });
      if (admin !== null) {
        await transaction.botNotification.create({
          data: {
            userId: admin.id,
            type: 'SUPPORT_TICKET_CREATED',
            idempotencyKey: `support-ticket:${ticket.id}:created`,
            payload: {
              ticketId: ticket.id,
              publicId: ticket.publicId,
              clientReference: user.id.slice(-8),
              orderPublicId: ticket.order?.publicId ?? null,
              text: normalized,
            },
          },
        });
      }
      return ticket;
    });
  }

  async addUserMessage(
    user: User,
    ticketId: string,
    text: string,
    sourceUpdateId: bigint,
  ) {
    this.assertClient(user);
    return this.addMessage(
      user,
      ticketId,
      text,
      sourceUpdateId,
      SupportAuthorKind.USER,
    );
  }

  async addAdminMessage(
    admin: User,
    ticketId: string,
    text: string,
    sourceUpdateId: bigint,
  ) {
    this.assertAdmin(admin);
    return this.addMessage(
      admin,
      ticketId,
      text,
      sourceUpdateId,
      SupportAuthorKind.ADMIN,
    );
  }

  listOwn(user: User) {
    this.assertClient(user);
    return this.prisma.supportTicket.findMany({
      where: { userId: user.id },
      orderBy: { updatedAt: 'desc' },
      take: 20,
      include: { messages: { orderBy: { createdAt: 'desc' }, take: 1 } },
    });
  }

  async listForAdmin(admin: User) {
    this.assertAdmin(admin);
    const tickets = await this.prisma.supportTicket.findMany({
      where: { status: { not: SupportTicketStatus.CLOSED } },
      orderBy: { updatedAt: 'desc' },
      take: 50,
      include: {
        order: { select: { publicId: true } },
        messages: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
    const priority: Record<SupportTicketStatus, number> = {
      WAITING_FOR_ADMIN: 0,
      OPEN: 1,
      WAITING_FOR_USER: 2,
      CLOSED: 3,
    };
    return tickets.sort(
      (left, right) =>
        priority[left.status] - priority[right.status] ||
        right.updatedAt.getTime() - left.updatedAt.getTime(),
    );
  }

  async getOwn(user: User, ticketId: string) {
    const ticket = await this.prisma.supportTicket.findFirst({
      where: { id: ticketId, userId: user.id },
      include: { messages: { orderBy: { createdAt: 'asc' }, take: 20 } },
    });
    if (ticket === null)
      throw new NotFoundException('Support ticket not found');
    return ticket;
  }

  async getForAdmin(admin: User, ticketId: string) {
    this.assertAdmin(admin);
    const ticket = await this.prisma.supportTicket.findUnique({
      where: { id: ticketId },
      include: {
        messages: { orderBy: { createdAt: 'asc' }, take: 20 },
        order: { select: { id: true, publicId: true } },
      },
    });
    if (ticket === null)
      throw new NotFoundException('Support ticket not found');
    return ticket;
  }

  async close(admin: User, ticketId: string) {
    this.assertAdmin(admin);
    const ticket = await this.prisma.supportTicket.findUnique({
      where: { id: ticketId },
    });
    if (ticket === null)
      throw new NotFoundException('Support ticket not found');
    if (ticket.status === SupportTicketStatus.CLOSED) return ticket;
    const closed = await this.prisma.supportTicket.update({
      where: { id: ticket.id },
      data: { status: SupportTicketStatus.CLOSED, closedAt: new Date() },
    });
    await this.prisma.botNotification.upsert({
      where: { idempotencyKey: `support-ticket:${ticket.id}:closed` },
      create: {
        userId: ticket.userId,
        type: 'SUPPORT_TICKET_CLOSED',
        idempotencyKey: `support-ticket:${ticket.id}:closed`,
        payload: { ticketId: ticket.id, publicId: ticket.publicId },
      },
      update: {},
    });
    return closed;
  }

  private async addMessage(
    actor: User,
    ticketId: string,
    text: string,
    sourceUpdateId: bigint,
    authorKind: SupportAuthorKind,
  ) {
    const normalized = this.message(text);
    const duplicate = await this.prisma.supportMessage.findUnique({
      where: { sourceUpdateId },
      include: { ticket: true },
    });
    if (duplicate !== null) return duplicate.ticket;
    const ticket = await this.prisma.supportTicket.findUnique({
      where: { id: ticketId },
    });
    if (ticket === null)
      throw new NotFoundException('Support ticket not found');
    if (authorKind === SupportAuthorKind.USER && ticket.userId !== actor.id) {
      throw new ForbiddenException('Support ticket access denied');
    }
    if (ticket.status === SupportTicketStatus.CLOSED) {
      throw new ConflictException(
        'Closed support ticket cannot accept messages',
      );
    }
    const since = new Date(Date.now() - 60 * 60 * 1_000);
    const recent = await this.prisma.supportMessage.count({
      where: { authorUserId: actor.id, createdAt: { gte: since } },
    });
    if (recent >= MAX_MESSAGES_PER_HOUR) {
      throw new HttpException(
        'Support message rate limit reached',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const recipient =
      authorKind === SupportAuthorKind.ADMIN
        ? { id: ticket.userId }
        : await this.currentAdmin();
    return this.prisma.$transaction(async (transaction) => {
      await transaction.supportMessage.create({
        data: {
          ticketId: ticket.id,
          authorKind,
          authorUserId: actor.id,
          text: normalized,
          sourceUpdateId,
        },
      });
      const updated = await transaction.supportTicket.update({
        where: { id: ticket.id },
        data: {
          status:
            authorKind === SupportAuthorKind.ADMIN
              ? SupportTicketStatus.WAITING_FOR_USER
              : SupportTicketStatus.WAITING_FOR_ADMIN,
        },
      });
      if (recipient !== null) {
        await transaction.botNotification.create({
          data: {
            userId: recipient.id,
            type:
              authorKind === SupportAuthorKind.ADMIN
                ? 'SUPPORT_ADMIN_REPLY'
                : 'SUPPORT_USER_REPLY',
            idempotencyKey: `support-message:${sourceUpdateId.toString()}`,
            payload: {
              ticketId: ticket.id,
              publicId: ticket.publicId,
              text: normalized,
            },
          },
        });
      }
      return updated;
    });
  }

  private message(value: string): string {
    const normalized = value.trim();
    if (
      normalized.length === 0 ||
      [...normalized].length > MAX_MESSAGE_LENGTH
    ) {
      throw new ConflictException(
        'Support message must contain 1-4000 characters',
      );
    }
    return normalized;
  }

  private assertClient(user: User): void {
    if (user.isBlocked) throw new ForbiddenException('User access denied');
  }

  private assertAdmin(user: User): void {
    if (user.role !== UserRole.ADMIN || user.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }

  private async currentAdmin(): Promise<{ id: string } | null> {
    if (this.adminTelegramId === undefined) return null;
    try {
      return this.prisma.user.findFirst({
        where: {
          telegramId: BigInt(this.adminTelegramId),
          role: UserRole.ADMIN,
          isBlocked: false,
        },
        select: { id: true },
      });
    } catch {
      return null;
    }
  }
}
