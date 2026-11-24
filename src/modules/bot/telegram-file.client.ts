import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/app.config.js';

/** Telegram does not serve bots files over 20 MB through getFile. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** Pauses before the 2nd and 3rd attempts. */
const RETRY_DELAYS_MS = [500, 1_500];
/**
 * All attempts together. Telegram repeats a webhook that is not answered
 * within about a minute, so the client must get a screen before that.
 */
const DOWNLOAD_BUDGET_MS = 50_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Low-level network code (ETIMEDOUT, ECONNRESET, UND_ERR_*) of a failed
 * request. `fetch` hides it in `cause` behind a bare «fetch failed»; a failed
 * connection to several addresses adds an AggregateError. Only the code is
 * taken: messages may contain the URL with the bot token.
 */
export function networkErrorCode(error: unknown, depth = 0): string | null {
  if (!isRecord(error) || depth > 4) return null;
  if (typeof error.code === 'string' && /^[A-Z0-9_]{3,64}$/u.test(error.code)) {
    return error.code;
  }
  if (error.name === 'AbortError' || error.name === 'TimeoutError') {
    return 'TIMEOUT';
  }
  const nested: unknown[] = [
    error.cause,
    ...(Array.isArray(error.errors) ? (error.errors as unknown[]) : []),
  ];
  for (const item of nested) {
    const code = networkErrorCode(item, depth + 1);
    if (code !== null) return code;
  }
  return null;
}

/** Telegram could not be reached: the client may simply send the file again. */
export class TelegramFileUnavailableError extends Error {
  readonly code: string;

  constructor(cause: unknown) {
    super('TELEGRAM_FILE_UNAVAILABLE');
    this.name = 'TelegramFileUnavailableError';
    this.code = networkErrorCode(cause) ?? 'UNKNOWN';
  }
}

/** Telegram answered: the same request would be refused again. */
class TelegramFileRejectedError extends Error {}

@Injectable()
export class TelegramFileClient {
  private readonly token?: string;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    this.token = config.get('TELEGRAM_BOT_TOKEN', { infer: true });
  }

  /**
   * The whole file is read before it is returned, so a connection lost in
   * the middle of the body is repeated like any other network failure.
   */
  async download(fileId: string): Promise<Readable> {
    if (this.token === undefined) throw new Error('TELEGRAM_FILE_API_DISABLED');
    const signal = AbortSignal.timeout(DOWNLOAD_BUDGET_MS);
    for (let attempt = 0; ; attempt += 1) {
      try {
        return Readable.from([await this.fetchFile(fileId, signal)]);
      } catch (error) {
        if (error instanceof TelegramFileRejectedError) throw error;
        const pause = RETRY_DELAYS_MS[attempt];
        if (pause === undefined || signal.aborted) {
          throw new TelegramFileUnavailableError(error);
        }
        await delay(pause);
      }
    }
  }

  private async fetchFile(
    fileId: string,
    signal: AbortSignal,
  ): Promise<Buffer> {
    const metadataResponse = await fetch(
      `https://api.telegram.org/bot${this.token}/getFile`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ file_id: fileId }),
        signal,
      },
    );
    this.assertAnswered(metadataResponse, 'TELEGRAM_FILE_METADATA_FAILED');
    const metadata: unknown = await metadataResponse.json();
    if (
      !isRecord(metadata) ||
      !isRecord(metadata.result) ||
      typeof metadata.result.file_path !== 'string'
    ) {
      throw new TelegramFileRejectedError('TELEGRAM_FILE_METADATA_FAILED');
    }
    const fileResponse = await fetch(
      `https://api.telegram.org/file/bot${this.token}/${metadata.result.file_path}`,
      { signal },
    );
    this.assertAnswered(fileResponse, 'TELEGRAM_FILE_DOWNLOAD_FAILED');
    if (fileResponse.body === null) {
      throw new TelegramFileRejectedError('TELEGRAM_FILE_DOWNLOAD_FAILED');
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of fileResponse.body as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > MAX_FILE_BYTES) {
        throw new TelegramFileRejectedError('TELEGRAM_FILE_TOO_LARGE');
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  /** 429 and 5xx are temporary; any other refusal is final. */
  private assertAnswered(response: Response, code: string): void {
    if (response.ok) return;
    if (response.status === 429 || response.status >= 500) {
      throw Object.assign(new Error(code), { code: `HTTP_${response.status}` });
    }
    throw new TelegramFileRejectedError(code);
  }
}
