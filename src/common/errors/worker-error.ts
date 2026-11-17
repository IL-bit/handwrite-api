const MAX_MESSAGE_LENGTH = 500;

/**
 * Loggable summary of an error thrown inside a background worker loop.
 * Worker loops swallow errors so the timer keeps running; without this the
 * logs only said "iteration failed" and the real cause was lost.
 * Connection strings are masked in case a driver error echoes them.
 */
export function describeWorkerError(error: unknown): {
  errorName: string;
  errorMessage: string;
  prismaCode?: string;
} {
  const errorName =
    error instanceof Error
      ? error.constructor.name || error.name
      : typeof error;
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : 'Non-error value thrown';
  const errorMessage = raw
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s'"]*@[^\s'"]*/giu, '[REDACTED_URL]')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, MAX_MESSAGE_LENGTH);
  const prismaCode =
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    /^P\d{4}$/u.test(error.code)
      ? error.code
      : undefined;
  return prismaCode === undefined
    ? { errorName, errorMessage }
    : { errorName, errorMessage, prismaCode };
}

/**
 * Decides whether a repeated worker failure should be logged: the first
 * occurrence of a message always, then at most once per interval, so a loop
 * failing every 2 seconds stays readable in the logs.
 */
export class WorkerFailureThrottle {
  private lastMessage: string | null = null;
  private lastLoggedAt = 0;
  private suppressed = 0;

  constructor(private readonly intervalMs = 60_000) {}

  shouldLog(message: string, now = Date.now()): number | null {
    if (
      message !== this.lastMessage ||
      now - this.lastLoggedAt >= this.intervalMs
    ) {
      const suppressed = this.suppressed;
      this.lastMessage = message;
      this.lastLoggedAt = now;
      this.suppressed = 0;
      return suppressed;
    }
    this.suppressed += 1;
    return null;
  }

  reset(): void {
    this.lastMessage = null;
    this.suppressed = 0;
  }
}
