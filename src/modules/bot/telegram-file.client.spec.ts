import { jest } from '@jest/globals';
import {
  networkErrorCode,
  TelegramFileClient,
  TelegramFileUnavailableError,
} from './telegram-file.client.js';

function fetchFailed(code: string): Error {
  return new TypeError('fetch failed', {
    cause: new AggregateError([Object.assign(new Error('x'), { code })]),
  });
}

const metadata = () =>
  new Response(JSON.stringify({ ok: true, result: { file_path: 'a/b.pdf' } }));

describe('TelegramFileClient', () => {
  const original = globalThis.fetch;
  const fetchMock = jest.fn<typeof fetch>();
  const client = new TelegramFileClient({ get: () => 'token' } as never);

  beforeEach(() => {
    fetchMock.mockReset();
    globalThis.fetch = fetchMock;
  });
  afterAll(() => {
    globalThis.fetch = original;
  });

  async function read(): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of await client.download('file-1')) {
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  it('repeats the download after a failed connection', async () => {
    fetchMock
      .mockRejectedValueOnce(fetchFailed('ETIMEDOUT'))
      .mockResolvedValueOnce(metadata())
      .mockResolvedValueOnce(new Response('%PDF-1.7'));

    await expect(read()).resolves.toBe('%PDF-1.7');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('repeats the download when the connection is lost inside the body', async () => {
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new TypeError('terminated'));
      },
    });
    fetchMock
      .mockResolvedValueOnce(metadata())
      .mockResolvedValueOnce(new Response(broken))
      .mockResolvedValueOnce(metadata())
      .mockResolvedValueOnce(new Response('%PDF-1.7'));

    await expect(read()).resolves.toBe('%PDF-1.7');
  });

  it('gives up after three attempts and names the network code', async () => {
    fetchMock.mockRejectedValue(fetchFailed('ECONNRESET'));

    const error = await client.download('file-1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TelegramFileUnavailableError);
    expect((error as TelegramFileUnavailableError).code).toBe('ECONNRESET');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not repeat a request Telegram refused', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 400 }));

    await expect(client.download('file-1')).rejects.toThrow(
      'TELEGRAM_FILE_METADATA_FAILED',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('finds no code in an ordinary error', () => {
    expect(networkErrorCode(new Error('boom'))).toBeNull();
  });
});
