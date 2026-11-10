import { formatDeliveryDateTime } from './delivery-time.js';

describe('delivery time', () => {
  it('renders Asia/Bishkek as UTC+6 throughout the year', () => {
    expect(
      formatDeliveryDateTime(
        new Date('2026-01-10T00:30:00.000Z'),
        'Asia/Bishkek',
      ),
    ).toBe('2026-01-10 06:30');
    expect(
      formatDeliveryDateTime(
        new Date('2026-07-10T00:30:00.000Z'),
        'Asia/Bishkek',
      ),
    ).toBe('2026-07-10 06:30');
  });
});
