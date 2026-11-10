import { Readable } from 'node:stream';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/app.config.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

@Injectable()
export class TelegramFileClient {
  private readonly token?: string;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    this.token = config.get('TELEGRAM_BOT_TOKEN', { infer: true });
  }

  async download(fileId: string): Promise<Readable> {
    if (this.token === undefined) throw new Error('TELEGRAM_FILE_API_DISABLED');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60_000);
    timeout.unref();
    try {
      const metadataResponse = await fetch(
        `https://api.telegram.org/bot${this.token}/getFile`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ file_id: fileId }),
          signal: controller.signal,
        },
      );
      const metadata: unknown = await metadataResponse.json();
      if (
        !metadataResponse.ok ||
        !isRecord(metadata) ||
        !isRecord(metadata.result) ||
        typeof metadata.result.file_path !== 'string'
      ) {
        throw new Error('TELEGRAM_FILE_METADATA_FAILED');
      }
      const fileResponse = await fetch(
        `https://api.telegram.org/file/bot${this.token}/${metadata.result.file_path}`,
        { signal: controller.signal },
      );
      if (!fileResponse.ok || fileResponse.body === null) {
        throw new Error('TELEGRAM_FILE_DOWNLOAD_FAILED');
      }
      const stream = Readable.fromWeb(fileResponse.body as never);
      stream.once('close', () => clearTimeout(timeout));
      stream.once('error', () => clearTimeout(timeout));
      return stream;
    } catch (error) {
      clearTimeout(timeout);
      throw error;
    }
  }
}
