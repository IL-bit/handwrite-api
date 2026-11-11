import { Injectable } from '@nestjs/common';
import { Readable } from 'node:stream';
import type { StoragePort, StoredObjectStat } from '../storage.port.js';

interface MemoryObject {
  body: Buffer;
  contentType: string;
}

@Injectable()
export class MemoryStorageAdapter implements StoragePort {
  private readonly objects = new Map<string, MemoryObject>();

  checkHealth(): Promise<void> {
    return Promise.resolve();
  }

  listKeys(): AsyncIterable<string> {
    return Readable.from([...this.objects.keys()].sort());
  }

  async put(
    stream: Readable,
    key: string,
    contentType: string,
    expectedSize?: number,
  ): Promise<void> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
      const value: unknown = chunk;
      if (!Buffer.isBuffer(value) && typeof value !== 'string') {
        throw new Error('STORAGE_INVALID_CHUNK');
      }
      const buffer = Buffer.from(value);
      size += buffer.length;
      if (expectedSize !== undefined && size > expectedSize) {
        throw new Error('STORAGE_SIZE_MISMATCH');
      }
      chunks.push(buffer);
    }
    if (expectedSize !== undefined && size !== expectedSize) {
      throw new Error('STORAGE_SIZE_MISMATCH');
    }
    this.objects.set(key, { body: Buffer.concat(chunks), contentType });
  }

  openReadStream(key: string): Promise<Readable> {
    const object = this.objects.get(key);
    if (object === undefined)
      return Promise.reject(new Error('STORAGE_OBJECT_NOT_FOUND'));
    return Promise.resolve(Readable.from(object.body));
  }

  readRange(key: string, start: number, length: number): Promise<Buffer> {
    const object = this.objects.get(key);
    if (object === undefined)
      return Promise.reject(new Error('STORAGE_OBJECT_NOT_FOUND'));
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(length) ||
      start < 0 ||
      length < 0 ||
      start + length > object.body.length
    ) {
      return Promise.reject(new Error('STORAGE_INVALID_RANGE'));
    }
    return Promise.resolve(object.body.subarray(start, start + length));
  }

  stat(key: string): Promise<StoredObjectStat | null> {
    const object = this.objects.get(key);
    return Promise.resolve(
      object === undefined
        ? null
        : { size: object.body.length, contentType: object.contentType },
    );
  }

  delete(key: string): Promise<void> {
    this.objects.delete(key);
    return Promise.resolve();
  }
}
