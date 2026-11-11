import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { AgentApi } from '../api/client.js';
import type { AgentConfig } from '../config.js';
import { GrblSimulatorTransport } from '../grbl/simulator.js';
import { GrblSendResponseStreamer } from '../grbl/streamer.js';
import { LocalSafetyController } from '../safety/local-safety-controller.js';
import type { AgentJournal, AgentJournalData } from '../state/journal.js';
import { transition } from '../state/session-state.js';
import type { OperatorPort } from '../ui/operator-cli.js';
import type { ClaimedOperation, ValidatedAssignment } from './manager.js';

interface AssignmentStatus {
  status: string;
  operations: Array<ClaimedOperation & { status: string }>;
}

interface StartAuthorization {
  authorizationId: string;
  authorizationExpiresAt: string;
}

export class SimulatorAssignmentRunner {
  private readonly transport = new GrblSimulatorTransport({
    fragmentResponses: true,
  });
  private readonly streamer: GrblSendResponseStreamer;
  private readonly safety: LocalSafetyController;
  private state: AgentJournalData;
  private eventLock: Promise<void> = Promise.resolve();

  constructor(
    private readonly config: AgentConfig,
    private readonly api: AgentApi,
    private readonly journal: AgentJournal,
    private readonly operator: OperatorPort,
    private readonly assignment: ValidatedAssignment,
  ) {
    this.state = assignment.journal;
    this.streamer = new GrblSendResponseStreamer(
      this.transport,
      config.ackTimeoutMs,
    );
    this.safety = new LocalSafetyController(this.streamer);
  }

  async run(): Promise<void> {
    const stopSafetyCommands = this.operator.watchSafetyCommands(
      async (command) => {
        if (command === 'pause') await this.pause();
        else if (command === 'resume') await this.resume();
        else if (command === 'abort') await this.abort();
        else if (command === 'reset') await this.emergencyReset();
        else process.stdout.write(`Local state: ${this.localStatus()}\n`);
      },
    );
    this.state.sessionState = transition(
      this.state.sessionState,
      'CONNECTING_GRBL',
    );
    await this.persist();
    await this.transport.open();
    try {
      await this.streamer.handshake();
      const identity = await this.transport.getIdentity();
      await this.emit('GRBL_CONNECTED', {
        firmwareIdentity: identity.firmware,
      });
      this.state.sessionState = transition(
        this.state.sessionState,
        'READY_TO_START',
      );
      await this.persist();

      for (const operation of this.assignment.claim.operations) {
        await this.runOperation(operation);
      }
      const result = await this.emit('EXECUTION_COMPLETED', {});
      this.state.sessionState = 'COMPLETED';
      this.state.completionReceipt = this.readCompletionReceipt(result);
      await this.persist();
      await this.journal.clearAfterReceipt(this.config.dataDirectory);
    } catch (error) {
      await this.handleFailure(error);
      throw error;
    } finally {
      stopSafetyCommands();
      await this.transport.close();
      this.operator.close();
    }
  }

  async pause(): Promise<void> {
    await this.safety.pause();
    await this.emit('PAUSED', { reason: 'LOCAL_OPERATOR' }, 'PAUSED');
  }

  async resume(): Promise<void> {
    await this.safety.resume();
    await this.emit('RESUMED', {}, 'STREAMING');
  }

  async abort(): Promise<void> {
    const confirmed = await this.operator.confirmAbort('ABORT');
    await this.safety.abort(confirmed);
    await this.emit(
      'EXECUTION_ABORTED',
      { reason: 'LOCAL_OPERATOR' },
      'ABORTED',
    );
  }

  async emergencyReset(): Promise<void> {
    const confirmed = await this.operator.confirmAbort('RESET');
    await this.safety.emergencyReset(confirmed);
    await this.emit(
      'RECONCILIATION_REQUIRED',
      {
        reason: 'LOCAL_EMERGENCY_RESET',
        lastAcknowledgedLine: this.state.lastAcknowledgedLineIndex,
      },
      'RECONCILIATION_REQUIRED',
    );
  }

  localStatus(): string {
    return this.safety.status();
  }

  private async runOperation(operation: ClaimedOperation): Promise<void> {
    const artifact = this.assignment.claim.artifacts.find(
      (candidate) => candidate.id === operation.artifactId,
    );
    const path = this.assignment.artifactPaths.get(operation.artifactId);
    if (artifact === undefined || path === undefined) {
      throw new Error('VALIDATED_ARTIFACT_MISSING');
    }
    if (this.state.sessionState === 'PAUSED_FOR_TOOL_CHANGE') {
      this.state.sessionState = transition(
        this.state.sessionState,
        'AWAITING_OPERATOR',
      );
    }
    await this.operator.confirmOperation(operation, artifact.sha256);
    await this.emit(
      'OPERATOR_CONFIRMED',
      { operationId: operation.id, artifactId: operation.artifactId },
      'READY_TO_START',
    );
    await this.waitUntilArmed(operation.id);
    const authorization = await this.emit(
      'EXECUTION_START_REQUESTED',
      {
        operationId: operation.id,
        artifactId: operation.artifactId,
        manifestChecksum: this.assignment.claim.manifestChecksum,
      },
      'START_AUTHORIZED',
    );
    const start = this.readAuthorization(authorization);
    if (new Date(start.authorizationExpiresAt).getTime() <= Date.now()) {
      throw new Error('START_AUTHORIZATION_EXPIRED');
    }
    await this.emit(
      'EXECUTION_STARTED',
      {
        operationId: operation.id,
        artifactId: operation.artifactId,
        authorizationId: start.authorizationId,
      },
      'STREAMING',
    );
    this.safety.markStreaming();
    const body = await readFile(path);
    await this.streamer.stream(body, async (progress) => {
      this.state.lastSentLineIndex = progress.acknowledgedLines;
      this.state.lastAcknowledgedLineIndex = progress.acknowledgedLines;
      await this.persist();
      if (
        progress.acknowledgedLines === progress.totalLines ||
        progress.acknowledgedLines % 100 === 0
      ) {
        await this.api.renew(this.assignment.claim);
        await this.heartbeat();
        await this.emit('PROGRESS_REPORTED', {
          operationId: operation.id,
          acknowledgedLines: progress.acknowledgedLines,
          totalLines: progress.totalLines,
        });
      }
    });
    this.safety.markReady();
    this.state.sessionState = 'WAITING_FOR_IDLE';
    await this.persist();
    await this.emit('OPERATION_COMPLETED', {
      operationId: operation.id,
      acknowledgedLines: this.state.lastAcknowledgedLineIndex,
    });
    const last =
      operation.sequenceNumber === this.assignment.claim.operations.length;
    if (!last) {
      this.state.sessionState = 'PAUSED_FOR_TOOL_CHANGE';
      await this.persist();
    }
  }

  private async waitUntilArmed(operationId: string): Promise<void> {
    while (true) {
      await this.api.renew(this.assignment.claim);
      await this.heartbeat();
      const value = await this.api.assignmentStatus(this.assignment.claim);
      const status = this.parseStatus(value);
      if (status.status === 'ARMED') return;
      if (
        ['RECONCILIATION_REQUIRED', 'FAILED', 'ABORTED'].includes(status.status)
      ) {
        throw new Error(`BACKEND_ASSIGNMENT_${status.status}`);
      }
      const operation = status.operations.find(
        (candidate) => candidate.id === operationId,
      );
      if (operation?.status !== 'READY') {
        throw new Error('BACKEND_OPERATION_NOT_READY');
      }
      await new Promise<void>((resolve) =>
        setTimeout(resolve, this.config.pollIntervalMs),
      );
    }
  }

  private async emit(
    type: string,
    payload: Record<string, unknown>,
    state?: AgentJournalData['sessionState'],
  ): Promise<unknown> {
    const previous = this.eventLock;
    let release: () => void = () => undefined;
    this.eventLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await this.emitLocked(type, payload, state);
    } finally {
      release();
    }
  }

  private async emitLocked(
    type: string,
    payload: Record<string, unknown>,
    state?: AgentJournalData['sessionState'],
  ): Promise<unknown> {
    const sequenceNumber = this.state.eventSequence + 1;
    const body = {
      protocolVersion: 1,
      assignmentId: this.assignment.claim.assignmentId,
      leaseEpoch: this.assignment.claim.leaseEpoch,
      sequenceNumber,
      idempotencyKey: randomUUID(),
      type,
      occurredAtAgent: new Date().toISOString(),
      payload,
      agentVersion: '0.1.0',
    };
    this.state.eventSequence = sequenceNumber;
    this.state.pendingEvents = [body];
    if (state !== undefined) this.state.sessionState = state;
    await this.persist();
    const result = await this.api.sendEvent(this.assignment.claim, body);
    this.state.pendingEvents = [];
    await this.persist();
    return result;
  }

  private async handleFailure(error: unknown): Promise<void> {
    if (
      this.state.sessionState === 'ABORTED' ||
      (this.state.sessionState === 'RECONCILIATION_REQUIRED' &&
        this.safety.status() === 'RECONCILIATION_REQUIRED')
    ) {
      await this.persist();
      return;
    }
    const message = error instanceof Error ? error.message : 'UNKNOWN_FAILURE';
    const type = message.startsWith('GRBL_ALARM_')
      ? 'GRBL_ALARM'
      : message.startsWith('GRBL_ERROR_')
        ? 'GRBL_ERROR'
        : 'RECONCILIATION_REQUIRED';
    const payload =
      type === 'RECONCILIATION_REQUIRED'
        ? {
            reason: message.slice(0, 128),
            lastAcknowledgedLine: this.state.lastAcknowledgedLineIndex,
          }
        : { code: message.slice(0, 128) };
    this.state.sessionState = 'RECONCILIATION_REQUIRED';
    await this.persist();
    if (this.state.pendingEvents.length > 0) return;
    try {
      await this.emit(type, payload);
    } catch {
      // Pending event remains in the journal for explicit reconciliation.
    }
  }

  private parseStatus(value: unknown): AssignmentStatus {
    if (
      value === null ||
      typeof value !== 'object' ||
      typeof (value as Partial<AssignmentStatus>).status !== 'string' ||
      !Array.isArray((value as Partial<AssignmentStatus>).operations)
    ) {
      throw new Error('INVALID_ASSIGNMENT_STATUS');
    }
    return value as AssignmentStatus;
  }

  private readAuthorization(value: unknown): StartAuthorization {
    if (
      value === null ||
      typeof value !== 'object' ||
      typeof (value as Partial<StartAuthorization>).authorizationId !==
        'string' ||
      typeof (value as Partial<StartAuthorization>).authorizationExpiresAt !==
        'string'
    ) {
      throw new Error('INVALID_START_AUTHORIZATION');
    }
    return value as StartAuthorization;
  }

  private readCompletionReceipt(value: unknown): unknown {
    if (
      value === null ||
      typeof value !== 'object' ||
      typeof (value as { completionReceipt?: unknown }).completionReceipt !==
        'object'
    ) {
      throw new Error('MISSING_COMPLETION_RECEIPT');
    }
    return (value as { completionReceipt: unknown }).completionReceipt;
  }

  private async persist(): Promise<void> {
    this.state.updatedAt = new Date().toISOString();
    await this.journal.save(this.state);
  }

  private async heartbeat(): Promise<void> {
    await this.api.heartbeat({
      protocolVersion: 1,
      agentVersion: '0.1.0',
      state:
        this.state.sessionState === 'PAUSED' ||
        this.state.sessionState === 'PAUSED_FOR_TOOL_CHANGE'
          ? 'PAUSED'
          : this.state.sessionState === 'STREAMING'
            ? 'RUNNING'
            : 'CLAIMED',
      activeAssignmentId: this.assignment.claim.assignmentId,
      leaseEpoch: this.assignment.claim.leaseEpoch,
      transportKind: 'simulator',
      profileChecksum: this.config.profileChecksum,
      lastLocalEventSequence: this.state.eventSequence,
      health: ['stage-9a-simulator'],
      sentAt: new Date().toISOString(),
    });
  }
}
