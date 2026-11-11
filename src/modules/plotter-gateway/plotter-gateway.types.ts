export const AGENT_PROTOCOL_VERSION = 1;

export const DEVICE_STATES = [
  'OFFLINE',
  'IDLE',
  'CLAIMED',
  'RUNNING',
  'PAUSED',
  'ALARM',
  'ERROR',
] as const;

export const EXECUTION_EVENT_TYPES = [
  'ASSIGNMENT_CLAIMED',
  'ARTIFACTS_DOWNLOADED',
  'VALIDATION_SUCCEEDED',
  'VALIDATION_FAILED',
  'OPERATOR_CONFIRMED',
  'GRBL_CONNECTED',
  'EXECUTION_START_REQUESTED',
  'EXECUTION_STARTED',
  'PROGRESS_REPORTED',
  'PAUSED',
  'RESUMED',
  'TOOL_CHANGE_REQUIRED',
  'OPERATION_COMPLETED',
  'GRBL_ERROR',
  'GRBL_ALARM',
  'TRANSPORT_DISCONNECTED',
  'EXECUTION_COMPLETED',
  'EXECUTION_FAILED',
  'EXECUTION_ABORTED',
  'RECONCILIATION_REQUIRED',
] as const;

export type DeviceState = (typeof DEVICE_STATES)[number];
export type ExecutionEventType = (typeof EXECUTION_EVENT_TYPES)[number];

export interface AuthenticatedDevice {
  id: string;
  code: string;
  status: 'ACTIVE';
  plotterProfileId: string;
  plotterProfileVersion: number;
  plotterProfileChecksum: string;
}

export interface AgentRequest {
  device?: AuthenticatedDevice;
}

export interface ArtifactAccess {
  id: string;
  storageKey: string;
  sha256: string;
  sizeBytes: bigint;
  mediaType: string;
}
