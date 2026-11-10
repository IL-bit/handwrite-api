import { ConflictException } from '@nestjs/common';
import { OrderStatus } from '../../generated/prisma/enums.js';
import { assertOrderMutable } from './order-state.js';

describe('order state', () => {
  it.each([
    OrderStatus.CREATED,
    OrderStatus.CONFIGURING,
    OrderStatus.AWAITING_PAYMENT,
  ])('allows %s to be changed', (status) =>
    expect(() => assertOrderMutable(status)).not.toThrow(),
  );

  it('rejects a cancelled order', () => {
    expect(() => assertOrderMutable(OrderStatus.CANCELLED)).toThrow(
      ConflictException,
    );
  });
});
