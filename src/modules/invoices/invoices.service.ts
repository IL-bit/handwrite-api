import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type User } from '../../generated/prisma/client.js';
import {
  InvoiceStatus,
  OrderActorKind,
  OrderStatus,
  PriceQuoteStatus,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { checksum } from '../pricing/pricing-rules.js';

@Injectable()
export class InvoicesService {
  constructor(private readonly prisma: PrismaService) {}

  async acceptQuote(
    user: User,
    quotePublicId: string,
    acceptedAt = new Date(),
  ) {
    try {
      return await this.prisma.$transaction(
        async (transaction) => {
          const quote = await transaction.priceQuote.findUnique({
            where: { publicId: quotePublicId },
            include: {
              order: true,
              invoice: true,
              documentAnalysis: { include: { orderFile: true } },
              pricingConfigurationVersion: true,
            },
          });
          if (quote === null)
            throw new NotFoundException('Price quote not found');
          if (quote.order.userId !== user.id) {
            throw new ForbiddenException('Price quote access denied');
          }
          if (quote.invoice !== null) return quote.invoice;
          if (
            quote.status !== PriceQuoteStatus.OFFERED ||
            quote.expiresAt <= acceptedAt ||
            quote.order.status !== OrderStatus.CONFIGURING ||
            quote.order.version !== quote.orderVersion ||
            !quote.documentAnalysis.orderFile.isCurrent
          ) {
            throw new ConflictException('Price quote is stale or expired');
          }
          const accepted = await transaction.priceQuote.updateMany({
            where: {
              id: quote.id,
              status: PriceQuoteStatus.OFFERED,
              expiresAt: { gt: acceptedAt },
            },
            data: {
              status: PriceQuoteStatus.ACCEPTED,
              acceptedAt,
            },
          });
          if (accepted.count !== 1) {
            throw new ConflictException('Price quote was already changed');
          }
          const snapshotWithoutChecksum = {
            quoteId: quote.id,
            quoteChecksum: quote.checksum,
            amountKgs: quote.totalKgs.toFixed(2),
            currency: quote.pricingConfigurationVersion.currency,
            pricingConfigurationVersionId: quote.pricingConfigurationVersionId,
            pricingConfigurationVersion:
              quote.pricingConfigurationVersion.version,
            tariffVersionId: quote.tariffVersionId,
            orderVersion: quote.orderVersion,
            documentAnalysisId: quote.documentAnalysisId,
            inputs: quote.inputs,
            breakdown: quote.breakdown,
          };
          const priceSnapshot = {
            ...snapshotWithoutChecksum,
            checksum: checksum(snapshotWithoutChecksum),
          };
          const invoice = await transaction.invoice.create({
            data: {
              orderId: quote.orderId,
              quoteId: quote.id,
              status: InvoiceStatus.DRAFT,
              amountKgs: quote.totalKgs,
              currency: 'KGS',
              priceSnapshot,
            },
          });
          const orderUpdated = await transaction.order.updateMany({
            where: {
              id: quote.orderId,
              status: OrderStatus.CONFIGURING,
              version: quote.orderVersion,
            },
            data: {
              status: OrderStatus.AWAITING_PAYMENT,
              version: { increment: 1 },
            },
          });
          if (orderUpdated.count !== 1) {
            throw new ConflictException('Order was changed');
          }
          await transaction.orderEvent.create({
            data: {
              orderId: quote.orderId,
              type: 'PRICE_QUOTE_ACCEPTED',
              actorKind: OrderActorKind.USER,
              actorUserId: user.id,
              metadata: {
                quoteId: quote.id,
                invoiceId: invoice.id,
                snapshotChecksum: priceSnapshot.checksum,
              },
            },
          });
          return invoice;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (
        typeof error !== 'object' ||
        error === null ||
        !('code' in error) ||
        (error.code !== 'P2002' && error.code !== 'P2034')
      ) {
        throw error;
      }
      const existing = await this.prisma.invoice.findFirst({
        where: {
          quote: { publicId: quotePublicId, order: { userId: user.id } },
        },
      });
      if (existing === null) throw error;
      return existing;
    }
  }
}
