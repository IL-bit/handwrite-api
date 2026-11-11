import { createInterface, type Interface } from 'node:readline/promises';
import type { Readable, Writable } from 'node:stream';
import type { ClaimedOperation } from '../assignments/manager.js';

export interface OperatorPort {
  confirmOperation(
    operation: ClaimedOperation,
    artifactChecksum: string,
  ): Promise<void>;
  confirmAbort(action: 'ABORT' | 'RESET'): Promise<boolean>;
  watchSafetyCommands(
    handler: (
      command: 'pause' | 'resume' | 'abort' | 'reset' | 'status',
    ) => Promise<void> | void,
  ): () => void;
  close(): void;
}

export class OperatorCli implements OperatorPort {
  private readonly terminal: Interface;

  constructor(
    input: Readable = process.stdin,
    output: Writable = process.stdout,
  ) {
    this.terminal = createInterface({ input, output });
  }

  async confirmOperation(
    operation: ClaimedOperation,
    artifactChecksum: string,
  ): Promise<void> {
    process.stdout.write(
      [
        `Page: ${operation.pageNumber}`,
        `Tool: ${operation.toolId}`,
        `Artifact: ${operation.artifactId}`,
        `SHA-256: ${artifactChecksum}`,
        'Verify profile, secured sheet, clear clamps, correct tool, origin/homing, pen-up state and physical emergency stop.',
      ].join('\n') + '\n',
    );
    const answer = await this.terminal.question(
      `Type START ${operation.sequenceNumber} to confirm this operation locally: `,
    );
    if (answer.trim() !== `START ${operation.sequenceNumber}`) {
      throw new Error('LOCAL_OPERATOR_DID_NOT_CONFIRM');
    }
  }

  async confirmAbort(action: 'ABORT' | 'RESET'): Promise<boolean> {
    const answer = await this.terminal.question(
      `Type ${action} YES to confirm the local safety action: `,
    );
    return answer.trim() === `${action} YES`;
  }

  watchSafetyCommands(
    handler: (
      command: 'pause' | 'resume' | 'abort' | 'reset' | 'status',
    ) => Promise<void> | void,
  ): () => void {
    const listener = (line: string): void => {
      const command = line.trim().toLowerCase();
      if (!['pause', 'resume', 'abort', 'reset', 'status'].includes(command)) {
        return;
      }
      void Promise.resolve(
        handler(command as 'pause' | 'resume' | 'abort' | 'reset' | 'status'),
      ).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : 'Safety error';
        process.stderr.write(`${message}\n`);
      });
    };
    this.terminal.on('line', listener);
    process.stdout.write(
      'Local controls: pause, resume, abort, reset, status. Physical emergency stop always has priority.\n',
    );
    return () => this.terminal.off('line', listener);
  }

  close(): void {
    this.terminal.close();
  }
}
