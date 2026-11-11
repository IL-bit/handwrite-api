import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentJournal, type AgentJournalData } from '../src/state/journal.js';

describe('AgentJournal', () => {
  let directory: string;

  beforeEach(async () => {
    const testRoot = join(process.cwd(), 'tmp');
    await mkdir(testRoot, { recursive: true });
    directory = await mkdtemp(join(testRoot, 'plotter-agent-test-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('persists checksummed state and forces active recovery to reconciliation', async () => {
    const journal = new AgentJournal(directory);
    const data: AgentJournalData = {
      schemaVersion: 1,
      deviceId: 'device-1',
      activeAssignmentId: 'assignment-1',
      leaseEpoch: 1,
      manifestChecksum: 'a'.repeat(64),
      artifactChecksums: ['b'.repeat(64)],
      sessionState: 'STREAMING',
      currentOperationId: 'operation-1',
      lastSentLineIndex: 5,
      lastAcknowledgedLineIndex: 4,
      lastControllerState: 'Run',
      eventSequence: 3,
      pendingEvents: [],
      updatedAt: new Date().toISOString(),
      completionReceipt: null,
    };

    await journal.save(data);
    await expect(journal.load()).resolves.toMatchObject({
      sessionState: 'RECONCILIATION_REQUIRED',
      lastAcknowledgedLineIndex: 4,
    });
  });

  it('detects corruption', async () => {
    const journal = new AgentJournal(directory);
    const path = join(directory, 'state', 'journal-v1.json');
    await journal.save({
      schemaVersion: 1,
      deviceId: 'device-1',
      activeAssignmentId: null,
      leaseEpoch: null,
      manifestChecksum: null,
      artifactChecksums: [],
      sessionState: 'IDLE',
      currentOperationId: null,
      lastSentLineIndex: 0,
      lastAcknowledgedLineIndex: 0,
      lastControllerState: null,
      eventSequence: 0,
      pendingEvents: [],
      updatedAt: new Date().toISOString(),
      completionReceipt: null,
    });
    const content = await readFile(path, 'utf8');
    await import('node:fs/promises').then(({ writeFile }) =>
      writeFile(path, content.replace('device-1', 'device-2')),
    );

    await expect(journal.load()).rejects.toThrow('checksum mismatch');
  });
});
