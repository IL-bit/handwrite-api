import type {
  ProductionJobStatus,
  ProductionOperationStatus,
  ProductionRunStatus,
} from '../../generated/prisma/enums.js';

const JOB_TRANSITIONS: Record<ProductionJobStatus, ProductionJobStatus[]> = {
  QUEUED: ['COMPILING', 'CANCELLED'],
  COMPILING: ['READY_TO_PRINT', 'FAILED', 'CANCELLED'],
  READY_TO_PRINT: ['PRINTING', 'FAILED', 'CANCELLED'],
  // Printing is cancelled only by the forced clearing of production.
  PRINTING: ['FINISHED', 'FAILED', 'CANCELLED'],
  FINISHED: [],
  // Only a generation failure (no run started) may return to the queue.
  FAILED: ['QUEUED', 'CANCELLED'],
  // An administrator returns a cleared job to the step it can continue from.
  CANCELLED: ['QUEUED', 'COMPILING', 'READY_TO_PRINT'],
};

const RUN_TRANSITIONS: Record<ProductionRunStatus, ProductionRunStatus[]> = {
  READY: ['RUNNING', 'ABORTED'],
  RUNNING: ['PAUSED', 'COMPLETED', 'FAILED', 'ABORTED'],
  PAUSED: ['RUNNING', 'FAILED', 'ABORTED'],
  COMPLETED: [],
  FAILED: [],
  ABORTED: [],
};

const OPERATION_TRANSITIONS: Record<
  ProductionOperationStatus,
  ProductionOperationStatus[]
> = {
  PENDING: ['READY', 'SKIPPED'],
  READY: ['RUNNING', 'SKIPPED'],
  RUNNING: ['COMPLETED', 'FAILED'],
  COMPLETED: [],
  FAILED: [],
  SKIPPED: [],
};

export function canTransitionJob(
  from: ProductionJobStatus,
  to: ProductionJobStatus,
): boolean {
  return from === to || JOB_TRANSITIONS[from].includes(to);
}

export function canTransitionRun(
  from: ProductionRunStatus,
  to: ProductionRunStatus,
): boolean {
  return from === to || RUN_TRANSITIONS[from].includes(to);
}

export function canTransitionOperation(
  from: ProductionOperationStatus,
  to: ProductionOperationStatus,
): boolean {
  return from === to || OPERATION_TRANSITIONS[from].includes(to);
}
