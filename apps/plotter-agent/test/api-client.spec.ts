import { jest } from '@jest/globals';
import { AgentApiClient } from '../src/api/client.js';
import type { AgentConfig } from '../src/config.js';

const config = {
  backendUrl: new URL('https://backend.example.com'),
  credential: `agt_${'a'.repeat(43)}`,
  requestTimeoutMs: 1_000,
} as AgentConfig;

describe('AgentApiClient event retry', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('retries a lost response with the same idempotent event', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('network lost'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ accepted: true, duplicate: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    const client = new AgentApiClient(config);
    const body = {
      idempotencyKey: '00000000-0000-4000-8000-000000000001',
      type: 'PROGRESS_REPORTED',
    };

    await client.sendEvent(
      {
        assignmentId: 'assignment-1',
        leaseEpoch: 1,
        leaseToken: `lease_${'b'.repeat(43)}`,
      },
      body,
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstBody = fetchMock.mock.calls[0]?.[1]?.body;
    const secondBody = fetchMock.mock.calls[1]?.[1]?.body;
    if (typeof firstBody !== 'string') throw new Error('Expected JSON body');
    expect(firstBody).toBe(secondBody);
    expect(firstBody).toContain(body.idempotencyKey);
  });

  it('does not retry stable protocol errors', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{}', {
        status: 409,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const client = new AgentApiClient(config);

    await expect(
      client.sendEvent(
        {
          assignmentId: 'assignment-1',
          leaseEpoch: 1,
          leaseToken: `lease_${'b'.repeat(43)}`,
        },
        { idempotencyKey: '00000000-0000-4000-8000-000000000001' },
      ),
    ).rejects.toThrow('HTTP 409');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
