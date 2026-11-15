import {
  bishkekDateKey,
  isAfterReminderTime,
  manualRateValidUntil,
} from './bishkek-time.js';

describe('Asia/Bishkek rate window', () => {
  it('expires at 14:00 of the next Bishkek day for a daytime entry', () => {
    // 15.11.2026 12:04 Bishkek = 06:04 UTC
    expect(
      manualRateValidUntil(new Date('2026-11-15T06:04:00Z')).toISOString(),
    ).toBe('2026-11-16T08:00:00.000Z');
  });

  it('handles entries just before Bishkek midnight', () => {
    // 15.11.2026 23:50 Bishkek = 17:50 UTC → 16.11 14:00 Bishkek
    expect(
      manualRateValidUntil(new Date('2026-11-15T17:50:00Z')).toISOString(),
    ).toBe('2026-11-16T08:00:00.000Z');
  });

  it('handles entries just after Bishkek midnight (still the previous UTC day)', () => {
    // 16.11.2026 00:10 Bishkek = 15.11 18:10 UTC → 17.11 14:00 Bishkek
    const now = new Date('2026-11-15T18:10:00Z');
    expect(bishkekDateKey(now)).toBe('2026-11-16');
    expect(manualRateValidUntil(now).toISOString()).toBe(
      '2026-11-17T08:00:00.000Z',
    );
  });

  it('detects the 12:00 reminder moment', () => {
    expect(isAfterReminderTime(new Date('2026-11-15T05:59:59Z'))).toBe(false);
    expect(isAfterReminderTime(new Date('2026-11-15T06:00:00Z'))).toBe(true);
    expect(isAfterReminderTime(new Date('2026-11-15T17:59:00Z'))).toBe(true);
  });
});
