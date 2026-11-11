import type { AgentConfig } from '../config.js';

export interface LeaseIdentity {
  assignmentId: string;
  leaseEpoch: number;
  leaseToken: string;
}

export interface AgentApi {
  heartbeat(body: Record<string, unknown>): Promise<void>;
  claim(): Promise<unknown>;
  sendEvent(
    lease: LeaseIdentity,
    body: Record<string, unknown>,
  ): Promise<unknown>;
  renew(lease: LeaseIdentity): Promise<unknown>;
  assignmentStatus(lease: LeaseIdentity): Promise<unknown>;
  completionReceipt(
    assignmentId: string,
    idempotencyKey: string,
  ): Promise<unknown>;
  download(lease: LeaseIdentity, artifactId?: string): Promise<Response>;
}

export class AgentApiClient implements AgentApi {
  constructor(private readonly config: AgentConfig) {}

  async heartbeat(body: Record<string, unknown>): Promise<void> {
    await this.request('/agent/v1/heartbeat', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async claim(): Promise<unknown> {
    const response = await this.request('/agent/v1/assignments/claim', {
      method: 'POST',
    });
    return response.json();
  }

  async sendEvent(
    lease: LeaseIdentity,
    body: Record<string, unknown>,
  ): Promise<unknown> {
    const path = `/agent/v1/assignments/${encodeURIComponent(lease.assignmentId)}/events`;
    const request = {
      method: 'POST',
      body: JSON.stringify({
        ...body,
        leaseEpoch: lease.leaseEpoch,
        leaseToken: lease.leaseToken,
      }),
    } satisfies RequestInit;
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await this.request(path, request);
        return response.json();
      } catch (error) {
        lastError = error;
        if (
          error instanceof Error &&
          error.message.startsWith('Backend request failed with HTTP')
        ) {
          throw error;
        }
        if (attempt < 2) {
          await new Promise<void>((resolve) =>
            setTimeout(
              resolve,
              100 * 2 ** attempt + Math.floor(Math.random() * 50),
            ),
          );
        }
      }
    }
    throw lastError;
  }

  async renew(lease: LeaseIdentity): Promise<unknown> {
    const response = await this.request(
      `/agent/v1/assignments/${encodeURIComponent(lease.assignmentId)}/renew`,
      {
        method: 'POST',
        body: JSON.stringify({
          leaseEpoch: lease.leaseEpoch,
          leaseToken: lease.leaseToken,
        }),
      },
    );
    return response.json();
  }

  async assignmentStatus(lease: LeaseIdentity): Promise<unknown> {
    const response = await this.request(
      `/agent/v1/assignments/${encodeURIComponent(lease.assignmentId)}/status`,
      {
        method: 'GET',
        headers: {
          'x-lease-epoch': String(lease.leaseEpoch),
          'x-lease-token': lease.leaseToken,
        },
      },
    );
    return response.json();
  }

  async completionReceipt(
    assignmentId: string,
    idempotencyKey: string,
  ): Promise<unknown> {
    const query = new URLSearchParams({ idempotencyKey });
    const response = await this.request(
      `/agent/v1/assignments/${encodeURIComponent(assignmentId)}/completion-receipt?${query.toString()}`,
      { method: 'GET' },
    );
    return response.json();
  }

  async download(lease: LeaseIdentity, artifactId?: string): Promise<Response> {
    const suffix = artifactId
      ? `artifacts/${encodeURIComponent(artifactId)}`
      : 'manifest';
    return this.request(
      `/agent/v1/assignments/${encodeURIComponent(lease.assignmentId)}/${suffix}`,
      {
        method: 'GET',
        headers: {
          'x-lease-epoch': String(lease.leaseEpoch),
          'x-lease-token': lease.leaseToken,
        },
      },
    );
  }

  private async request(path: string, init: RequestInit): Promise<Response> {
    const url = new URL(path, this.config.backendUrl);
    if (url.origin !== this.config.backendUrl.origin) {
      throw new Error('Request host is not allowlisted');
    }
    const response = await fetch(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(this.config.requestTimeoutMs),
      headers: {
        authorization: `Bearer ${this.config.credential}`,
        accept: 'application/json',
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...init.headers,
      },
    });
    if (!response.ok) {
      throw new Error(`Backend request failed with HTTP ${response.status}`);
    }
    return response;
  }
}
