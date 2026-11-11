import { BadRequestException } from '@nestjs/common';
import type { ExecutionEventType } from './plotter-gateway.types.js';

const SHAPES: Record<ExecutionEventType, readonly string[]> = {
  ASSIGNMENT_CLAIMED: [],
  ARTIFACTS_DOWNLOADED: ['manifestChecksum'],
  VALIDATION_SUCCEEDED: ['manifestChecksum', 'profileChecksum'],
  VALIDATION_FAILED: ['code'],
  OPERATOR_CONFIRMED: ['operationId', 'artifactId'],
  GRBL_CONNECTED: ['firmwareIdentity'],
  EXECUTION_START_REQUESTED: ['operationId', 'artifactId', 'manifestChecksum'],
  EXECUTION_STARTED: ['operationId', 'artifactId', 'authorizationId'],
  PROGRESS_REPORTED: ['operationId', 'acknowledgedLines', 'totalLines'],
  PAUSED: ['reason'],
  RESUMED: [],
  TOOL_CHANGE_REQUIRED: ['operationId'],
  OPERATION_COMPLETED: ['operationId', 'acknowledgedLines'],
  GRBL_ERROR: ['code'],
  GRBL_ALARM: ['code'],
  TRANSPORT_DISCONNECTED: ['lastAcknowledgedLine'],
  EXECUTION_COMPLETED: [],
  EXECUTION_FAILED: ['code'],
  EXECUTION_ABORTED: ['reason'],
  RECONCILIATION_REQUIRED: ['reason', 'lastAcknowledgedLine'],
};

export function validateEventPayload(
  type: ExecutionEventType,
  payload: Record<string, unknown>,
): void {
  const required = SHAPES[type];
  const keys = Object.keys(payload);
  if (
    keys.some((key) => !required.includes(key)) ||
    required.some((key) => !(key in payload))
  ) {
    throw new BadRequestException({
      code: 'INVALID_EVENT_PAYLOAD',
      message: `Invalid payload for ${type}`,
    });
  }

  for (const [key, value] of Object.entries(payload)) {
    const numeric = [
      'acknowledgedLines',
      'totalLines',
      'lastAcknowledgedLine',
    ].includes(key);
    if (
      (numeric &&
        (typeof value !== 'number' ||
          !Number.isSafeInteger(value) ||
          value < 0)) ||
      (!numeric &&
        (typeof value !== 'string' || value.length === 0 || value.length > 128))
    ) {
      throw new BadRequestException({
        code: 'INVALID_EVENT_PAYLOAD',
        message: `Invalid ${key}`,
      });
    }
  }
}
