import { Type } from 'class-transformer';
import {
  IsArray,
  ArrayMaxSize,
  IsDateString,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  DEVICE_STATES,
  EXECUTION_EVENT_TYPES,
} from '../plotter-gateway.types.js';

export class AgentCapabilitiesDto {
  @IsIn(['simulator'])
  transportKind: 'simulator';

  @IsIn(['send-response'])
  streamingMode: 'send-response';

  @IsOptional()
  @IsString()
  @MaxLength(64)
  firmwareIdentity?: string;
}

export class EnrollAgentDto {
  @IsString()
  @Length(1, 64)
  deviceCode: string;

  @IsString()
  @Length(40, 256)
  enrollmentToken: string;

  @IsString()
  @Length(1, 64)
  agentVersion: string;

  @ValidateNested()
  @Type(() => AgentCapabilitiesDto)
  capabilities: AgentCapabilitiesDto;
}

export class HeartbeatDto {
  @IsInt()
  @Min(1)
  @Max(1)
  protocolVersion: number;

  @IsString()
  @Length(1, 64)
  agentVersion: string;

  @IsIn(DEVICE_STATES)
  state: (typeof DEVICE_STATES)[number];

  @IsOptional()
  @IsString()
  @Length(1, 64)
  activeAssignmentId?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  leaseEpoch?: number;

  @IsIn(['simulator'])
  transportKind: 'simulator';

  @IsString()
  @Length(64, 64)
  profileChecksum: string;

  @IsInt()
  @Min(0)
  lastLocalEventSequence: number;

  @IsArray()
  @ArrayMaxSize(16)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  health: string[];

  @IsDateString({ strict: true })
  sentAt: string;
}

export class LeaseDto {
  @IsInt()
  @Min(1)
  leaseEpoch: number;

  @IsString()
  @Length(40, 256)
  leaseToken: string;
}

export class ReleaseAssignmentDto extends LeaseDto {
  @IsString()
  @Length(1, 500)
  reason: string;
}

export class ExecutionEventDto extends LeaseDto {
  @IsInt()
  @Min(1)
  @Max(1)
  protocolVersion: number;

  @IsString()
  @Length(1, 64)
  assignmentId: string;

  @IsInt()
  @Min(1)
  sequenceNumber: number;

  @IsUUID()
  idempotencyKey: string;

  @IsIn(EXECUTION_EVENT_TYPES)
  type: (typeof EXECUTION_EVENT_TYPES)[number];

  @IsDateString({ strict: true })
  occurredAtAgent: string;

  @IsObject()
  payload: Record<string, unknown>;

  @IsString()
  @Length(1, 64)
  agentVersion: string;
}
