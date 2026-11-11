import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { SessionState } from './session-state.js';

export interface AgentJournalData {
  schemaVersion: 1;
  deviceId: string;
  activeAssignmentId: string | null;
  leaseEpoch: number | null;
  manifestChecksum: string | null;
  artifactChecksums: string[];
  sessionState: SessionState;
  currentOperationId: string | null;
  lastSentLineIndex: number;
  lastAcknowledgedLineIndex: number;
  lastControllerState: string | null;
  eventSequence: number;
  pendingEvents: unknown[];
  updatedAt: string;
  completionReceipt: unknown;
}

interface JournalEnvelope {
  checksum: string;
  data: AgentJournalData;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function checksum(data: AgentJournalData): string {
  return createHash('sha256').update(stableJson(data)).digest('hex');
}

export class AgentJournal {
  private readonly path: string;

  constructor(dataDirectory: string) {
    const directory = resolve(dataDirectory);
    this.path = join(directory, 'state', 'journal-v1.json');
  }

  async load(): Promise<AgentJournalData | null> {
    try {
      const parsed = JSON.parse(
        await readFile(this.path, 'utf8'),
      ) as JournalEnvelope;
      if (
        parsed.data.schemaVersion !== 1 ||
        parsed.checksum !== checksum(parsed.data)
      ) {
        throw new Error('Agent journal checksum mismatch');
      }
      if (
        !['IDLE', 'COMPLETED', 'FAILED', 'ABORTED', 'OFFLINE'].includes(
          parsed.data.sessionState,
        )
      ) {
        parsed.data.sessionState = 'RECONCILIATION_REQUIRED';
      }
      return parsed.data;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async save(data: AgentJournalData): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const temporary = `${this.path}.tmp`;
    const envelope: JournalEnvelope = { checksum: checksum(data), data };
    const file = await open(temporary, 'w', 0o600);
    try {
      await file.writeFile(`${stableJson(envelope)}\n`, 'utf8');
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, this.path);
    try {
      const directory = await open(dirname(this.path), 'r');
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } catch (error) {
      if (
        !['EISDIR', 'EPERM'].includes(
          (error as NodeJS.ErrnoException).code ?? '',
        )
      ) {
        throw error;
      }
    }
  }

  async clearAfterReceipt(dataDirectory: string): Promise<void> {
    const target = resolve(dataDirectory, 'cache');
    const base = resolve(dataDirectory);
    if (!target.startsWith(`${base}\\`) && !target.startsWith(`${base}/`)) {
      throw new Error('Unsafe cache path');
    }
    await rm(target, { recursive: true, force: true });
  }
}
