/**
 * Asia/Bishkek has a fixed UTC+6 offset (no DST since 2005), so calendar
 * arithmetic is done with a constant offset instead of Intl round-trips.
 */
const BISHKEK_OFFSET_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Hour of the daily USDT rate reminder (Asia/Bishkek). */
export const USDT_RATE_REMINDER_HOUR = 12;
/** A manual rate stays valid until this hour of the next Bishkek day. */
export const USDT_RATE_VALID_UNTIL_HOUR = 14;

function bishkekMidnightUtc(now: Date): number {
  const local = now.getTime() + BISHKEK_OFFSET_MS;
  return Math.floor(local / DAY_MS) * DAY_MS - BISHKEK_OFFSET_MS;
}

/** `YYYY-MM-DD` of the Bishkek calendar day that contains `now`. */
export function bishkekDateKey(now: Date): string {
  return new Date(bishkekMidnightUtc(now) + BISHKEK_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
}

/** `hour:00` Bishkek time of the day that contains `now` (+ `dayOffset`). */
export function bishkekTimeOfDay(now: Date, hour: number, dayOffset = 0): Date {
  return new Date(
    bishkekMidnightUtc(now) + dayOffset * DAY_MS + hour * 60 * 60 * 1000,
  );
}

/**
 * Validity end of a rate entered at `now`: 14:00 of the next Bishkek day.
 * This is the next 12:00 reminder plus two hours of margin, so USDT does not
 * disappear for clients exactly when the reminder arrives.
 */
export function manualRateValidUntil(now: Date): Date {
  return bishkekTimeOfDay(now, USDT_RATE_VALID_UNTIL_HOUR, 1);
}

/** Whether today's 12:00 Bishkek reminder moment has already passed. */
export function isAfterReminderTime(now: Date): boolean {
  return (
    now.getTime() >= bishkekTimeOfDay(now, USDT_RATE_REMINDER_HOUR).getTime()
  );
}
