import { Readable } from 'node:stream';
import { MemoryStorageAdapter } from './memory-storage.adapter.js';

describe('MemoryStorageAdapter contract', () => {
  it('streams, stats, reads and idempotently deletes an object', async () => {
    const storage = new MemoryStorageAdapter();
    await storage.put(
      Readable.from('docx'),
      'orders/1/source/1.docx',
      'test/type',
      4,
    );

    await expect(storage.stat('orders/1/source/1.docx')).resolves.toEqual({
      size: 4,
      contentType: 'test/type',
    });
    const chunks: Buffer[] = [];
    for await (const chunk of await storage.openReadStream(
      'orders/1/source/1.docx',
    )) {
      chunks.push(Buffer.from(chunk as Uint8Array));
    }
    expect(Buffer.concat(chunks).toString()).toBe('docx');
    await expect(
      storage.readRange('orders/1/source/1.docx', 1, 2),
    ).resolves.toEqual(Buffer.from('oc'));

    await storage.delete('orders/1/source/1.docx');
    await storage.delete('orders/1/source/1.docx');
    await expect(storage.stat('orders/1/source/1.docx')).resolves.toBeNull();
  });
});
