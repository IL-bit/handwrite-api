import { AgentApiClient } from './api/client.js';
import { AssignmentManager } from './assignments/manager.js';
import { SimulatorAssignmentRunner } from './assignments/simulator-runner.js';
import { readAgentConfig } from './config.js';
import { AgentProcessLock } from './process-lock.js';
import { AgentJournal } from './state/journal.js';
import { OperatorCli } from './ui/operator-cli.js';

async function main(): Promise<void> {
  const config = readAgentConfig();
  const lock = new AgentProcessLock(config.dataDirectory);
  await lock.acquire();
  let stopping = false;
  process.once('SIGINT', () => {
    stopping = true;
  });
  process.once('SIGTERM', () => {
    stopping = true;
  });

  try {
    const journal = new AgentJournal(config.dataDirectory);
    const client = new AgentApiClient(config);
    const recovered = await journal.load();
    if (
      recovered !== null &&
      recovered.activeAssignmentId !== null &&
      recovered.pendingEvents.length === 1
    ) {
      const pending = recovered.pendingEvents[0];
      if (
        pending !== null &&
        typeof pending === 'object' &&
        (pending as { type?: unknown }).type === 'EXECUTION_COMPLETED' &&
        typeof (pending as { idempotencyKey?: unknown }).idempotencyKey ===
          'string'
      ) {
        try {
          const receipt = await client.completionReceipt(
            recovered.activeAssignmentId,
            (pending as { idempotencyKey: string }).idempotencyKey,
          );
          recovered.sessionState = 'COMPLETED';
          recovered.pendingEvents = [];
          recovered.completionReceipt = receipt;
          recovered.updatedAt = new Date().toISOString();
          await journal.save(recovered);
          await journal.clearAfterReceipt(config.dataDirectory);
          process.stdout.write(
            'Recovered durable completion receipt; physical execution was not repeated.\n',
          );
          return;
        } catch {
          process.stdout.write(
            'Completion receipt is not durable yet; reconciliation is required.\n',
          );
        }
      }
    }
    if (recovered?.sessionState === 'RECONCILIATION_REQUIRED') {
      process.stdout.write(
        'Active journal found. Reconciliation is required; automatic resume is disabled.\n',
      );
      return;
    }
    const manager = new AssignmentManager(config, client, journal);
    while (!stopping) {
      await client.heartbeat({
        protocolVersion: 1,
        agentVersion: '0.1.0',
        state: 'IDLE',
        transportKind: 'simulator',
        profileChecksum: config.profileChecksum,
        lastLocalEventSequence: recovered?.eventSequence ?? 0,
        health: ['stage-9a-simulator'],
        sentAt: new Date().toISOString(),
      });
      const assignment = await manager.claimAndValidate();
      if (assignment !== null) {
        process.stdout.write(
          `Assignment ${assignment.claim.assignmentId} validated. Waiting for local checklist and backend ARMED authorization.\n`,
        );
        const runner = new SimulatorAssignmentRunner(
          config,
          client,
          journal,
          new OperatorCli(),
          assignment,
        );
        await runner.run();
        return;
      }
      process.stdout.write('No assignment offered; polling continues.\n');
      await new Promise<void>((resolve) =>
        setTimeout(resolve, config.pollIntervalMs),
      );
    }
  } finally {
    await lock.release();
  }
}

void main().catch((error: unknown) => {
  const message =
    error instanceof Error ? error.message : 'Unknown agent error';
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
