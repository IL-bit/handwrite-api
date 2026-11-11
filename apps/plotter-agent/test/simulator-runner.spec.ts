import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentApi, LeaseIdentity } from '../src/api/client.js';
import type { AgentConfig } from '../src/config.js';
import { SimulatorAssignmentRunner } from '../src/assignments/simulator-runner.js';
import type { ValidatedAssignment } from '../src/assignments/manager.js';
import { AgentJournal, type AgentJournalData } from '../src/state/journal.js';
import type { OperatorPort } from '../src/ui/operator-cli.js';

class FakeApi implements AgentApi {
  readonly events: Array<Record<string, unknown>> = [];

  heartbeat(): Promise<void> {
    return Promise.resolve();
  }

  claim(): Promise<unknown> {
    return Promise.resolve(null);
  }

  sendEvent(
    _lease: LeaseIdentity,
    body: Record<string, unknown>,
  ): Promise<unknown> {
    this.events.push(body);
    if (body.type === 'EXECUTION_START_REQUESTED') {
      return Promise.resolve({
        authorizationId: `authorization-${String(body.sequenceNumber)}`,
        authorizationExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
    }
    if (body.type === 'EXECUTION_COMPLETED') {
      return Promise.resolve({
        completionReceipt: {
          assignmentId: 'assignment-1',
          finalSequence: body.sequenceNumber,
          terminalState: 'COMPLETED',
        },
      });
    }
    return Promise.resolve({ accepted: true });
  }

  renew(): Promise<unknown> {
    return Promise.resolve({ leaseExpiresAt: new Date(Date.now() + 90_000) });
  }

  assignmentStatus(): Promise<unknown> {
    return Promise.resolve({
      status: 'ARMED',
      operations: [
        { id: 'operation-1', status: 'READY' },
        { id: 'operation-2', status: 'READY' },
      ],
    });
  }

  completionReceipt(): Promise<unknown> {
    return Promise.resolve({ terminalState: 'COMPLETED' });
  }

  download(): Promise<Response> {
    throw new Error('Not used by runner');
  }
}

class ConfirmingOperator implements OperatorPort {
  readonly confirmations: string[] = [];

  confirmOperation(operation: { id: string }): Promise<void> {
    this.confirmations.push(operation.id);
    return Promise.resolve();
  }

  confirmAbort(): Promise<boolean> {
    return Promise.resolve(true);
  }

  watchSafetyCommands(): () => void {
    return () => undefined;
  }

  close(): void {}
}

describe('SimulatorAssignmentRunner', () => {
  let directory: string;

  beforeEach(async () => {
    const testRoot = join(process.cwd(), 'tmp');
    await mkdir(testRoot, { recursive: true });
    directory = await mkdtemp(join(testRoot, 'plotter-runner-test-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('requires every local confirmation and persists a terminal receipt', async () => {
    const body = Buffer.from('G21\nG90\n');
    const firstPath = join(directory, 'first.nc');
    const secondPath = join(directory, 'second.nc');
    await Promise.all([
      writeFile(firstPath, body),
      writeFile(secondPath, body),
    ]);
    const checksum = createHash('sha256').update(body).digest('hex');
    const journal = new AgentJournal(directory);
    const state: AgentJournalData = {
      schemaVersion: 1,
      deviceId: 'device-1',
      activeAssignmentId: 'assignment-1',
      leaseEpoch: 1,
      manifestChecksum: 'a'.repeat(64),
      artifactChecksums: [checksum],
      sessionState: 'AWAITING_OPERATOR',
      currentOperationId: null,
      lastSentLineIndex: 0,
      lastAcknowledgedLineIndex: 0,
      lastControllerState: null,
      eventSequence: 3,
      pendingEvents: [],
      updatedAt: new Date().toISOString(),
      completionReceipt: null,
    };
    await journal.save(state);
    const assignment: ValidatedAssignment = {
      claim: {
        deviceId: 'device-1',
        assignmentId: 'assignment-1',
        leaseEpoch: 1,
        leaseToken: `lease_${'a'.repeat(43)}`,
        manifestArtifactId: 'manifest-1',
        manifestChecksum: 'a'.repeat(64),
        profile: {
          id: 'profile-1',
          version: 1,
          checksum: 'b'.repeat(64),
          configuration: {} as never,
        },
        artifacts: [
          { id: 'artifact-1', kind: 'NC', sha256: checksum, sizeBytes: '8' },
          { id: 'artifact-2', kind: 'NC', sha256: checksum, sizeBytes: '8' },
        ],
        operations: [
          {
            id: 'operation-1',
            sequenceNumber: 1,
            pageNumber: 1,
            toolId: 'tool-1',
            artifactId: 'artifact-1',
          },
          {
            id: 'operation-2',
            sequenceNumber: 2,
            pageNumber: 2,
            toolId: 'tool-2',
            artifactId: 'artifact-2',
          },
        ],
      },
      artifactPaths: new Map([
        ['artifact-1', firstPath],
        ['artifact-2', secondPath],
      ]),
      journal: state,
    };
    const config = {
      dataDirectory: directory,
      ackTimeoutMs: 500,
      pollIntervalMs: 1,
    } as AgentConfig;
    const api = new FakeApi();
    const operator = new ConfirmingOperator();
    const runner = new SimulatorAssignmentRunner(
      config,
      api,
      journal,
      operator,
      assignment,
    );

    await runner.run();

    expect(operator.confirmations).toEqual(['operation-1', 'operation-2']);
    expect(api.events.map((event) => event.type)).toEqual([
      'GRBL_CONNECTED',
      'OPERATOR_CONFIRMED',
      'EXECUTION_START_REQUESTED',
      'EXECUTION_STARTED',
      'PROGRESS_REPORTED',
      'OPERATION_COMPLETED',
      'OPERATOR_CONFIRMED',
      'EXECUTION_START_REQUESTED',
      'EXECUTION_STARTED',
      'PROGRESS_REPORTED',
      'OPERATION_COMPLETED',
      'EXECUTION_COMPLETED',
    ]);
    await expect(journal.load()).resolves.toMatchObject({
      sessionState: 'COMPLETED',
      completionReceipt: { terminalState: 'COMPLETED' },
      pendingEvents: [],
    });
  });
});
