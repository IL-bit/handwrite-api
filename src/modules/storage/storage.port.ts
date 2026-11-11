import type { Readable } from 'node:stream';

export const STORAGE_PORT = Symbol('STORAGE_PORT');

export interface StoredObjectStat {
  size: number;
  contentType?: string;
}

export interface StoragePort {
  checkHealth(): Promise<void>;
  listKeys(): AsyncIterable<string>;
  put(
    stream: Readable,
    key: string,
    contentType: string,
    expectedSize?: number,
  ): Promise<void>;
  openReadStream(key: string): Promise<Readable>;
  readRange(key: string, start: number, length: number): Promise<Buffer>;
  stat(key: string): Promise<StoredObjectStat | null>;
  delete(key: string): Promise<void>;
}
