import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  NotFound,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';
import type { EnvironmentVariables } from '../../../config/app.config.js';
import type { StoragePort, StoredObjectStat } from '../storage.port.js';

@Injectable()
export class S3StorageAdapter implements StoragePort {
  private readonly client: S3Client;
  private readonly bucket?: string;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    const region = config.get('STORAGE_REGION', { infer: true });
    const bucket = config.get('STORAGE_BUCKET', { infer: true });
    this.bucket = bucket;
    const accessKeyId = config.get('STORAGE_ACCESS_KEY_ID', { infer: true });
    const secretAccessKey = config.get('STORAGE_SECRET_ACCESS_KEY', {
      infer: true,
    });
    this.client = new S3Client({
      region: region ?? 'us-east-1',
      endpoint: config.get('STORAGE_ENDPOINT', { infer: true }),
      forcePathStyle: config.get('STORAGE_FORCE_PATH_STYLE', { infer: true }),
      ...(accessKeyId !== undefined && secretAccessKey !== undefined
        ? { credentials: { accessKeyId, secretAccessKey } }
        : {}),
    });
  }

  async checkHealth(): Promise<void> {
    const abortController = new AbortController();
    const timeout = setTimeout(() => abortController.abort(), 3_000);
    timeout.unref();
    try {
      await this.client.send(
        new HeadBucketCommand({ Bucket: this.requireBucket() }),
        { abortSignal: abortController.signal },
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  async *listKeys(): AsyncIterable<string> {
    const bucket = this.requireBucket();
    let continuationToken: string | undefined;
    do {
      const result = await this.client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          ContinuationToken: continuationToken,
        }),
      );
      for (const object of result.Contents ?? []) {
        if (object.Key !== undefined) yield object.Key;
      }
      continuationToken = result.IsTruncated
        ? result.NextContinuationToken
        : undefined;
    } while (continuationToken !== undefined);
  }

  async put(
    stream: Readable,
    key: string,
    contentType: string,
    expectedSize?: number,
  ): Promise<void> {
    const bucket = this.requireBucket();
    // S3 rejects a stream body without a known length («Stream of unknown
    // length»). Streams built on the fly (the order ZIP) are buffered first.
    let body: Readable | Buffer = stream;
    let contentLength = expectedSize;
    if (contentLength === undefined) {
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(
          Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array),
        );
      }
      body = Buffer.concat(chunks);
      contentLength = body.length;
    }
    await this.client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentLength: contentLength,
      }),
    );
  }

  async openReadStream(key: string): Promise<Readable> {
    const bucket = this.requireBucket();
    const result = await this.client.send(
      new GetObjectCommand({ Bucket: bucket, Key: key }),
    );
    if (result.Body === undefined) throw new Error('STORAGE_OBJECT_NOT_FOUND');
    return result.Body as Readable;
  }

  async readRange(key: string, start: number, length: number): Promise<Buffer> {
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(length) ||
      start < 0 ||
      length < 0
    ) {
      throw new Error('STORAGE_INVALID_RANGE');
    }
    if (length === 0) return Buffer.alloc(0);
    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: this.requireBucket(),
        Key: key,
        Range: `bytes=${start}-${start + length - 1}`,
      }),
    );
    if (result.Body === undefined) throw new Error('STORAGE_OBJECT_NOT_FOUND');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of result.Body as Readable) {
      const buffer = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk as Uint8Array);
      size += buffer.length;
      if (size > length) throw new Error('STORAGE_INVALID_RANGE_RESPONSE');
      chunks.push(buffer);
    }
    if (size !== length) throw new Error('STORAGE_INVALID_RANGE_RESPONSE');
    return Buffer.concat(chunks, size);
  }

  async stat(key: string): Promise<StoredObjectStat | null> {
    const bucket = this.requireBucket();
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: bucket, Key: key }),
      );
      return {
        size: result.ContentLength ?? 0,
        ...(result.ContentType === undefined
          ? {}
          : { contentType: result.ContentType }),
      };
    } catch (error) {
      if (error instanceof NotFound) return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    const bucket = this.requireBucket();
    await this.client.send(
      new DeleteObjectCommand({ Bucket: bucket, Key: key }),
    );
  }

  private requireBucket(): string {
    if (this.bucket === undefined)
      throw new Error('S3 storage is not configured');
    return this.bucket;
  }
}
