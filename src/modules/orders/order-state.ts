import { ConflictException } from '@nestjs/common';
import { OrderStatus } from '../../generated/prisma/enums.js';

export function assertOrderMutable(status: OrderStatus): void {
  if (
    status !== OrderStatus.CREATED &&
    status !== OrderStatus.CONFIGURING &&
    status !== OrderStatus.AWAITING_PAYMENT
  ) {
    throw new ConflictException('Order cannot be changed');
  }
}
