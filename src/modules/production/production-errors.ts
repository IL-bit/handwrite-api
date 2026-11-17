import { HttpException } from '@nestjs/common';

const CODE_PATTERN = /^[A-Z0-9_]{1,64}$/;

/**
 * Stable, operator-visible code for a production/compilation failure:
 * an explicit `{ code }` response wins, then an already-coded message
 * (`WORKSPACE_OUT_OF_BOUNDS`), otherwise the message is turned into
 * UPPER_SNAKE (`Tool mapping is required for MAIN_TEXT` →
 * `TOOL_MAPPING_IS_REQUIRED_FOR_MAIN_TEXT`).
 */
export function productionErrorCode(error: unknown): string {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    if (
      typeof response === 'object' &&
      response !== null &&
      'code' in response &&
      typeof response.code === 'string' &&
      CODE_PATTERN.test(response.code)
    ) {
      return response.code;
    }
  }
  if (!(error instanceof Error)) return 'PRODUCTION_FAILED';
  if (CODE_PATTERN.test(error.message)) return error.message;
  const head = error.message.split(':')[0] ?? error.message;
  const slug = head
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase()
    .slice(0, 64)
    .replace(/_+$/g, '');
  return slug.length === 0 ? 'PRODUCTION_FAILED' : slug;
}

/** Human-readable detail (message after the code), safe to show to admins. */
export function productionErrorDetail(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  if (CODE_PATTERN.test(error.message)) return null;
  return error.message.slice(0, 500);
}

/**
 * Precondition failures (bad order/catalog state) are not retried: they
 * will not resolve by themselves and need an administrator.
 */
export function isPreconditionFailure(error: unknown): boolean {
  return error instanceof HttpException && error.getStatus() < 500;
}
