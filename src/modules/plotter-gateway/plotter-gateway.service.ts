import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../generated/prisma/client.js';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { PrismaService } from '../../database/prisma.service.js';
import type {
  EnrollAgentDto,
  ExecutionEventDto,
  HeartbeatDto,
  LeaseDto,
} from './dto/protocol.dto.js';
import { validateEventPayload } from './event-payload.validation.js';
import type {
  ArtifactAccess,
  AuthenticatedDevice,
} from './plotter-gateway.types.js';
import { PlotterTokenService } from './token.service.js';

interface CredentialRow {
  id: string;
  token_hash: string;
  device_id: string;
  code: string;
  device_status: string;
  plotter_profile_id: string;
  plotter_profile_version: number;
  plotter_profile_checksum: string;
}

interface EnrollmentRow {
  token_id: string;
  token_hash: string;
  device_id: string;
  status: string;
}

interface AssignmentRow {
  id: string;
  production_run_id: string;
  status: string;
  lease_epoch: number;
  lease_token_hash: string | null;
  lease_expires_at: Date | null;
  execution_lock_at: Date | null;
  manifest_artifact_id: string;
  manifest_checksum: string;
  plotter_profile_id: string;
  plotter_profile_version: number;
  plotter_profile_checksum: string;
  last_sequence_number: number;
  armed_expires_at: Date | null;
  start_authorization_id: string | null;
  start_authorization_expires_at: Date | null;
}

interface DuplicateEventRow {
  id: string;
  assignment_id: string;
  device_id: string;
  lease_epoch: number;
  sequence_number: number;
  type: string;
}

@Injectable()
export class PlotterGatewayService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: PlotterTokenService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  async enroll(input: EnrollAgentDto): Promise<{
    deviceId: string;
    credential: string;
    protocolVersion: number;
  }> {
    this.assertEnabled();
    const tokenHash = this.tokens.hash(input.enrollmentToken);
    const credential = this.tokens.issue('agt');
    const credentialId = randomUUID();
    return this.prisma.$transaction(
      async (transaction) => {
        const rows = await transaction.$queryRaw<EnrollmentRow[]>(Prisma.sql`
          SELECT t."id" AS "token_id", t."token_hash", d."id" AS "device_id", d."status"::text
          FROM "plotter_enrollment_tokens" t
          JOIN "plotter_devices" d ON d."id" = t."device_id"
          WHERE d."code" = ${input.deviceCode}
            AND t."token_hash" = ${tokenHash}
            AND t."used_at" IS NULL
            AND t."expires_at" > NOW()
          FOR UPDATE
        `);
        const row = rows[0];
        if (
          row === undefined ||
          row.status !== 'ENROLLING' ||
          !this.tokens.matches(input.enrollmentToken, row.token_hash)
        ) {
          throw new UnauthorizedException('Invalid enrollment');
        }
        await transaction.$executeRaw(Prisma.sql`
          UPDATE "plotter_enrollment_tokens"
          SET "used_at" = NOW()
          WHERE "id" = ${row.token_id} AND "used_at" IS NULL
        `);
        await transaction.$executeRaw(Prisma.sql`
          INSERT INTO "agent_credentials" (
            "id", "device_id", "token_hash", "token_prefix"
          ) VALUES (
            ${credentialId}, ${row.device_id}, ${credential.hash}, ${credential.tokenPrefix}
          )
        `);
        await transaction.$executeRaw(Prisma.sql`
          UPDATE "plotter_devices"
          SET "status" = 'ACTIVE', "agent_version" = ${input.agentVersion},
              "capabilities" = ${JSON.stringify(input.capabilities)}::jsonb,
              "updated_at" = NOW()
          WHERE "id" = ${row.device_id}
        `);
        return {
          deviceId: row.device_id,
          credential: credential.token,
          protocolVersion: 1,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async authenticate(token: string): Promise<AuthenticatedDevice> {
    this.assertEnabled();
    if (token.length < 40 || token.length > 256) {
      throw new UnauthorizedException('Invalid device credential');
    }
    const hash = this.tokens.hash(token);
    const rows = await this.prisma.$queryRaw<CredentialRow[]>(Prisma.sql`
      SELECT c."id", c."token_hash", c."device_id", d."code",
             d."status"::text AS "device_status", d."plotter_profile_id",
             d."plotter_profile_version",
             p."configuration_checksum" AS "plotter_profile_checksum"
      FROM "agent_credentials" c
      JOIN "plotter_devices" d ON d."id" = c."device_id"
      JOIN "plotter_profiles" p ON p."id" = d."plotter_profile_id"
      WHERE c."token_hash" = ${hash}
        AND c."status" = 'ACTIVE'
        AND (c."expires_at" IS NULL OR c."expires_at" > NOW())
    `);
    const row = rows[0];
    if (
      row === undefined ||
      row.device_status !== 'ACTIVE' ||
      !this.tokens.matches(token, row.token_hash)
    ) {
      throw new UnauthorizedException('Invalid device credential');
    }
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "agent_credentials" SET "last_used_at" = NOW()
      WHERE "id" = ${row.id}
    `);
    return {
      id: row.device_id,
      code: row.code,
      status: 'ACTIVE',
      plotterProfileId: row.plotter_profile_id,
      plotterProfileVersion: row.plotter_profile_version,
      plotterProfileChecksum: row.plotter_profile_checksum,
    };
  }

  async heartbeat(
    device: AuthenticatedDevice,
    input: HeartbeatDto,
  ): Promise<{ receivedAt: string; nextHeartbeatSeconds: number }> {
    this.assertProtocol(input.protocolVersion);
    if (input.profileChecksum !== device.plotterProfileChecksum) {
      await this.prisma.$executeRaw(Prisma.sql`
        UPDATE "plotter_devices"
        SET "last_seen_at" = NOW(), "last_state" = 'ERROR', "updated_at" = NOW()
        WHERE "id" = ${device.id}
      `);
      throw new ConflictException({
        code: 'PROFILE_CHECKSUM_MISMATCH',
        message: 'Agent profile checksum does not match enrolled device',
      });
    }
    const activeAssignmentId = input.activeAssignmentId ?? null;
    if (activeAssignmentId !== null) {
      const owned = await this.prisma.$queryRaw<
        { found: boolean }[]
      >(Prisma.sql`
        SELECT EXISTS(
          SELECT 1 FROM "plotter_assignments"
          WHERE "id" = ${activeAssignmentId} AND "device_id" = ${device.id}
        ) AS "found"
      `);
      if (!owned[0]?.found) {
        throw new ForbiddenException('Assignment does not belong to device');
      }
    }
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "plotter_devices"
      SET "last_seen_at" = NOW(), "last_state" = ${input.state}::"PlotterDeviceState",
          "agent_version" = ${input.agentVersion}, "updated_at" = NOW()
      WHERE "id" = ${device.id} AND "status" = 'ACTIVE'
    `);
    return {
      receivedAt: new Date().toISOString(),
      nextHeartbeatSeconds: this.config.get(
        'PLOTTER_AGENT_HEARTBEAT_INTERVAL_SECONDS',
        { infer: true },
      ),
    };
  }

  async claim(
    device: AuthenticatedDevice,
  ): Promise<Record<string, unknown> | null> {
    const lease = this.tokens.issue('lease');
    const expiresAt = new Date(
      Date.now() +
        this.config.get('PLOTTER_ASSIGNMENT_LEASE_SECONDS', { infer: true }) *
          1_000,
    );
    return this.prisma.$transaction(
      async (transaction) => {
        const rows = await transaction.$queryRaw<AssignmentRow[]>(Prisma.sql`
          SELECT * FROM "plotter_assignments"
          WHERE "device_id" = ${device.id}
            AND (
              "status" = 'OFFERED'
              OR (
                "status" IN ('CLAIMED', 'DOWNLOADED', 'AWAITING_OPERATOR', 'ARMED')
                AND "lease_expires_at" < NOW()
                AND "execution_lock_at" IS NULL
              )
            )
          ORDER BY "created_at" ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        `);
        const assignment = rows[0];
        if (assignment === undefined) return null;
        const nextEpoch = assignment.lease_epoch + 1;
        const artifacts = await transaction.$queryRaw<
          Array<{
            id: string;
            kind: string;
            pageNumber: number | null;
            toolId: string | null;
            sha256: string;
            sizeBytes: bigint;
            lineCount: number;
          }>
        >(Prisma.sql`
          SELECT a."id", a."kind"::text, a."page_number" AS "pageNumber",
                 a."tool_id" AS "toolId", a."sha256",
                 a."size_bytes" AS "sizeBytes", a."line_count" AS "lineCount"
          FROM "production_runs" r
          JOIN "production_artifacts" a
            ON a."production_job_id" = r."production_job_id"
          WHERE r."id" = ${assignment.production_run_id}
          ORDER BY a."kind", a."page_number", a."tool_id"
        `);
        const profileRows = await transaction.$queryRaw<
          Array<{ configuration: Prisma.JsonValue }>
        >(Prisma.sql`
          SELECT "configuration" FROM "plotter_profiles"
          WHERE "id" = ${assignment.plotter_profile_id}
            AND "version" = ${assignment.plotter_profile_version}
            AND "configuration_checksum" = ${assignment.plotter_profile_checksum}
        `);
        if (profileRows[0] === undefined) {
          throw new ConflictException('Assignment profile changed');
        }
        const operations = await transaction.$queryRaw<
          Array<{
            id: string;
            sequenceNumber: number;
            pageNumber: number;
            toolId: string;
            artifactId: string;
          }>
        >(Prisma.sql`
          SELECT o."id", o."sequence_number" AS "sequenceNumber",
                 o."page_number" AS "pageNumber", o."tool_id" AS "toolId",
                 o."nc_artifact_id" AS "artifactId"
          FROM "production_operations" o
          WHERE o."production_run_id" = ${assignment.production_run_id}
          ORDER BY o."sequence_number"
        `);
        await transaction.$executeRaw(Prisma.sql`
          UPDATE "plotter_assignments"
          SET "status" = 'CLAIMED', "lease_epoch" = ${nextEpoch},
              "lease_token_hash" = ${lease.hash}, "lease_expires_at" = ${expiresAt},
              "claimed_at" = COALESCE("claimed_at", NOW()),
              "version" = "version" + 1, "updated_at" = NOW()
          WHERE "id" = ${assignment.id}
        `);
        return {
          deviceId: device.id,
          assignmentId: assignment.id,
          productionRunId: assignment.production_run_id,
          leaseEpoch: nextEpoch,
          leaseToken: lease.token,
          leaseExpiresAt: expiresAt.toISOString(),
          manifestArtifactId: assignment.manifest_artifact_id,
          manifestChecksum: assignment.manifest_checksum,
          profile: {
            id: assignment.plotter_profile_id,
            version: assignment.plotter_profile_version,
            checksum: assignment.plotter_profile_checksum,
            configuration: profileRows[0].configuration,
          },
          artifacts: artifacts.map((artifact) => ({
            ...artifact,
            sizeBytes: artifact.sizeBytes.toString(),
          })),
          operations,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async renew(
    device: AuthenticatedDevice,
    assignmentId: string,
    lease: LeaseDto,
  ): Promise<{ leaseExpiresAt: string }> {
    await this.requireLease(device, assignmentId, lease);
    const expiresAt = new Date(
      Date.now() +
        this.config.get('PLOTTER_ASSIGNMENT_LEASE_SECONDS', { infer: true }) *
          1_000,
    );
    const updated = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "plotter_assignments"
      SET "lease_expires_at" = ${expiresAt}, "updated_at" = NOW()
      WHERE "id" = ${assignmentId} AND "device_id" = ${device.id}
        AND "lease_epoch" = ${lease.leaseEpoch}
        AND "lease_expires_at" > NOW()
    `);
    if (updated !== 1) throw new ConflictException('Lease expired');
    return { leaseExpiresAt: expiresAt.toISOString() };
  }

  async release(
    device: AuthenticatedDevice,
    assignmentId: string,
    lease: LeaseDto,
  ): Promise<void> {
    const assignment = await this.requireLease(device, assignmentId, lease);
    if (assignment.execution_lock_at !== null) {
      throw new ConflictException('Started assignment cannot be released');
    }
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "plotter_assignments"
      SET "status" = 'OFFERED', "lease_token_hash" = NULL,
          "lease_expires_at" = NULL, "armed_at" = NULL,
          "armed_expires_at" = NULL, "version" = "version" + 1,
          "updated_at" = NOW()
      WHERE "id" = ${assignment.id}
    `);
  }

  async artifact(
    device: AuthenticatedDevice,
    assignmentId: string,
    artifactId: string,
    lease: LeaseDto,
  ): Promise<ArtifactAccess> {
    await this.requireLease(device, assignmentId, lease);
    const rows = await this.prisma.$queryRaw<ArtifactAccess[]>(Prisma.sql`
      SELECT a."id", a."storage_key" AS "storageKey", a."sha256",
             a."size_bytes" AS "sizeBytes", a."media_type" AS "mediaType"
      FROM "plotter_assignments" x
      JOIN "production_runs" r ON r."id" = x."production_run_id"
      JOIN "production_artifacts" a
        ON a."production_job_id" = r."production_job_id"
      WHERE x."id" = ${assignmentId} AND x."device_id" = ${device.id}
        AND a."id" = ${artifactId}
    `);
    const artifact = rows[0];
    if (artifact === undefined)
      throw new NotFoundException('Artifact not found');
    return artifact;
  }

  async manifest(
    device: AuthenticatedDevice,
    assignmentId: string,
    lease: LeaseDto,
  ): Promise<ArtifactAccess> {
    const assignment = await this.requireLease(device, assignmentId, lease);
    return this.artifact(
      device,
      assignmentId,
      assignment.manifest_artifact_id,
      lease,
    );
  }

  async assignmentStatus(
    device: AuthenticatedDevice,
    assignmentId: string,
    lease: LeaseDto,
  ): Promise<Record<string, unknown>> {
    const assignment = await this.requireLease(device, assignmentId, lease);
    const operations = await this.prisma.$queryRaw<
      Array<{
        id: string;
        sequenceNumber: number;
        pageNumber: number;
        toolId: string;
        artifactId: string;
        status: string;
      }>
    >(Prisma.sql`
      SELECT "id", "sequence_number" AS "sequenceNumber",
             "page_number" AS "pageNumber", "tool_id" AS "toolId",
             "nc_artifact_id" AS "artifactId", "status"::text
      FROM "production_operations"
      WHERE "production_run_id" = ${assignment.production_run_id}
      ORDER BY "sequence_number"
    `);
    return {
      assignmentId: assignment.id,
      status: assignment.status,
      leaseEpoch: assignment.lease_epoch,
      leaseExpiresAt: assignment.lease_expires_at?.toISOString(),
      armedExpiresAt: assignment.armed_expires_at?.toISOString(),
      executionLocked: assignment.execution_lock_at !== null,
      lastSequenceNumber: assignment.last_sequence_number,
      operations,
    };
  }

  async completionReceipt(
    device: AuthenticatedDevice,
    assignmentId: string,
    idempotencyKey: string,
  ): Promise<Record<string, unknown>> {
    const rows = await this.prisma.$queryRaw<
      Array<{ sequenceNumber: number; receivedAt: Date }>
    >(Prisma.sql`
      SELECT e."sequence_number" AS "sequenceNumber",
             e."received_at_backend" AS "receivedAt"
      FROM "plotter_execution_events" e
      JOIN "plotter_assignments" a ON a."id" = e."assignment_id"
      WHERE a."id" = ${assignmentId} AND a."device_id" = ${device.id}
        AND a."status" = 'COMPLETED'
        AND e."idempotency_key" = ${idempotencyKey}
        AND e."type" = 'EXECUTION_COMPLETED'
    `);
    const event = rows[0];
    if (event === undefined) {
      throw new NotFoundException('Completion receipt not found');
    }
    return {
      assignmentId,
      finalSequence: event.sequenceNumber,
      terminalState: 'COMPLETED',
      receivedAt: event.receivedAt.toISOString(),
    };
  }

  async recordEvent(
    device: AuthenticatedDevice,
    input: ExecutionEventDto,
  ): Promise<Record<string, unknown>> {
    this.assertProtocol(input.protocolVersion);
    this.assertEventSize(input);
    validateEventPayload(input.type, input.payload);
    const result = await this.prisma.$transaction(
      async (transaction) => {
        const duplicate = await transaction.$queryRaw<
          DuplicateEventRow[]
        >(Prisma.sql`
          SELECT "id", "assignment_id", "device_id", "lease_epoch",
                 "sequence_number", "type"
          FROM "plotter_execution_events"
          WHERE "idempotency_key" = ${input.idempotencyKey}
        `);
        const previous = duplicate[0];
        if (previous !== undefined) {
          if (
            previous.assignment_id !== input.assignmentId ||
            previous.device_id !== device.id ||
            previous.lease_epoch !== input.leaseEpoch ||
            previous.sequence_number !== input.sequenceNumber ||
            previous.type !== input.type
          ) {
            throw new ConflictException({
              code: 'IDEMPOTENCY_KEY_REUSED',
              message: 'Idempotency key belongs to another event',
            });
          }
          if (previous.type === 'EXECUTION_START_REQUESTED') {
            const authorizations = await transaction.$queryRaw<
              Array<{
                authorizationId: string | null;
                authorizationExpiresAt: Date | null;
              }>
            >(Prisma.sql`
              SELECT "start_authorization_id" AS "authorizationId",
                     "start_authorization_expires_at" AS "authorizationExpiresAt"
              FROM "plotter_assignments" WHERE "id" = ${input.assignmentId}
            `);
            const authorization = authorizations[0];
            return {
              accepted: true,
              duplicate: true,
              sequenceNumber: previous.sequence_number,
              authorizationId: authorization?.authorizationId,
              authorizationExpiresAt:
                authorization?.authorizationExpiresAt?.toISOString(),
              operationId: input.payload.operationId,
              artifactId: input.payload.artifactId,
            };
          }
          if (previous.type === 'EXECUTION_COMPLETED') {
            return {
              accepted: true,
              duplicate: true,
              sequenceNumber: previous.sequence_number,
              completionReceipt: {
                assignmentId: input.assignmentId,
                finalSequence: previous.sequence_number,
                terminalState: 'COMPLETED',
              },
            };
          }
          return {
            accepted: true,
            duplicate: true,
            sequenceNumber: previous.sequence_number,
          };
        }
        const rows = await transaction.$queryRaw<AssignmentRow[]>(Prisma.sql`
          SELECT * FROM "plotter_assignments"
          WHERE "id" = ${input.assignmentId} AND "device_id" = ${device.id}
          FOR UPDATE
        `);
        const assignment = rows[0];
        this.assertLease(assignment, input);
        if (input.sequenceNumber !== assignment.last_sequence_number + 1) {
          await transaction.$executeRaw(Prisma.sql`
            UPDATE "plotter_assignments"
            SET "status" = 'RECONCILIATION_REQUIRED',
                "reconciliation_required_at" = NOW(), "updated_at" = NOW()
            WHERE "id" = ${input.assignmentId}
          `);
          return { accepted: false, sequenceGap: true };
        }
        const result = await this.applyEvent(transaction, assignment, input);
        await transaction.$executeRaw(Prisma.sql`
          INSERT INTO "plotter_execution_events" (
            "id", "assignment_id", "device_id", "lease_epoch",
            "sequence_number", "type", "payload", "occurred_at_agent",
            "idempotency_key"
          ) VALUES (
            ${randomUUID()}, ${input.assignmentId}, ${device.id}, ${input.leaseEpoch},
            ${input.sequenceNumber}, ${input.type},
            ${JSON.stringify(input.payload)}::jsonb, ${new Date(input.occurredAtAgent)},
            ${input.idempotencyKey}
          )
        `);
        await transaction.$executeRaw(Prisma.sql`
          UPDATE "plotter_assignments"
          SET "last_sequence_number" = ${input.sequenceNumber},
              "version" = "version" + 1, "updated_at" = NOW()
          WHERE "id" = ${input.assignmentId}
        `);
        return { accepted: true, duplicate: false, ...result };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    if (result.sequenceGap === true) {
      throw new ConflictException({
        code: 'EVENT_SEQUENCE_GAP',
        message: 'Event sequence requires reconciliation',
      });
    }
    return result;
  }

  private async applyEvent(
    transaction: Prisma.TransactionClient,
    assignment: AssignmentRow,
    input: ExecutionEventDto,
  ): Promise<Record<string, unknown>> {
    const statusByEvent: Partial<Record<ExecutionEventDto['type'], string>> = {
      ARTIFACTS_DOWNLOADED: 'DOWNLOADED',
      VALIDATION_SUCCEEDED: 'AWAITING_OPERATOR',
      PAUSED: 'PAUSED',
      TOOL_CHANGE_REQUIRED: 'PAUSED',
      RESUMED: 'EXECUTING',
      VALIDATION_FAILED: 'FAILED',
      EXECUTION_FAILED: 'FAILED',
      EXECUTION_ABORTED: 'ABORTED',
      GRBL_ERROR: 'RECONCILIATION_REQUIRED',
      GRBL_ALARM: 'RECONCILIATION_REQUIRED',
      TRANSPORT_DISCONNECTED: 'RECONCILIATION_REQUIRED',
      RECONCILIATION_REQUIRED: 'RECONCILIATION_REQUIRED',
    };
    if (input.type === 'EXECUTION_START_REQUESTED') {
      return this.authorizeStart(transaction, assignment, input);
    }
    if (input.type === 'EXECUTION_STARTED') {
      await this.markStarted(transaction, assignment, input);
      return {};
    }
    if (input.type === 'OPERATION_COMPLETED') {
      const operationId = String(input.payload.operationId);
      const updated = await transaction.$executeRaw(Prisma.sql`
        UPDATE "production_operations"
        SET "status" = 'COMPLETED', "completed_at" = NOW()
        WHERE "id" = ${operationId}
          AND "production_run_id" = ${assignment.production_run_id}
          AND "status" = 'RUNNING'
      `);
      if (updated !== 1) throw new ConflictException('Invalid operation state');
      await transaction.$executeRaw(Prisma.sql`
        UPDATE "production_operations"
        SET "status" = 'READY'
        WHERE "production_run_id" = ${assignment.production_run_id}
          AND "status" = 'PENDING'
          AND "sequence_number" = (
            SELECT MIN("sequence_number") FROM "production_operations"
            WHERE "production_run_id" = ${assignment.production_run_id}
              AND "status" = 'PENDING'
          )
      `);
      await transaction.$executeRaw(Prisma.sql`
        UPDATE "plotter_assignments"
        SET "status" = 'AWAITING_OPERATOR', "armed_at" = NULL,
            "armed_expires_at" = NULL, "start_authorization_id" = NULL,
            "start_authorization_expires_at" = NULL, "updated_at" = NOW()
        WHERE "id" = ${assignment.id}
      `);
      return {};
    }
    if (input.type === 'EXECUTION_COMPLETED') {
      return this.completeExecution(
        transaction,
        assignment,
        input.sequenceNumber,
      );
    }
    const nextStatus = statusByEvent[input.type];
    if (nextStatus !== undefined) {
      const reconciliation = nextStatus === 'RECONCILIATION_REQUIRED';
      await transaction.$executeRaw(Prisma.sql`
        UPDATE "plotter_assignments"
        SET "status" = ${nextStatus}::"PlotterAssignmentStatus",
            "reconciliation_required_at" = ${reconciliation ? new Date() : null},
            "completed_at" = ${['FAILED', 'ABORTED'].includes(nextStatus) ? new Date() : null},
            "updated_at" = NOW()
        WHERE "id" = ${assignment.id}
      `);
      if (
        assignment.execution_lock_at !== null &&
        ['FAILED', 'ABORTED'].includes(nextStatus)
      ) {
        await transaction.$executeRaw(Prisma.sql`
          UPDATE "production_runs"
          SET "status" = ${nextStatus}::"ProductionRunStatus",
              "completed_at" = NOW(), "failure_code" = ${input.type}
          WHERE "id" = ${assignment.production_run_id}
            AND "status" IN ('READY', 'RUNNING', 'PAUSED')
        `);
        await transaction.$executeRaw(Prisma.sql`
          UPDATE "production_jobs" j
          SET "status" = 'FAILED', "failure_code" = ${input.type},
              "version" = "version" + 1, "updated_at" = NOW()
          FROM "production_runs" r
          WHERE r."id" = ${assignment.production_run_id}
            AND j."id" = r."production_job_id"
            AND j."status" IN ('READY_TO_PRINT', 'PRINTING')
        `);
      }
    }
    return {};
  }

  private async authorizeStart(
    transaction: Prisma.TransactionClient,
    assignment: AssignmentRow,
    input: ExecutionEventDto,
  ): Promise<Record<string, unknown>> {
    if (
      assignment.status !== 'ARMED' ||
      assignment.armed_expires_at === null ||
      assignment.armed_expires_at.getTime() <= Date.now() ||
      input.payload.manifestChecksum !== assignment.manifest_checksum
    ) {
      throw new ConflictException({
        code: 'START_NOT_ARMED',
        message: 'Valid backend arm authorization is required',
      });
    }
    const operationId = String(input.payload.operationId);
    const artifactId = String(input.payload.artifactId);
    const valid = await transaction.$queryRaw<{ found: boolean }[]>(Prisma.sql`
      SELECT EXISTS(
        SELECT 1 FROM "production_operations" o
        WHERE o."id" = ${operationId}
          AND o."production_run_id" = ${assignment.production_run_id}
          AND o."nc_artifact_id" = ${artifactId}
          AND o."status" = 'READY'
          AND EXISTS (
            SELECT 1 FROM "plotter_execution_events" e
            WHERE e."assignment_id" = ${assignment.id}
              AND e."lease_epoch" = ${input.leaseEpoch}
              AND e."type" = 'OPERATOR_CONFIRMED'
              AND e."payload"->>'operationId' = ${operationId}
              AND e."payload"->>'artifactId' = ${artifactId}
          )
      ) AS "found"
    `);
    if (!valid[0]?.found) {
      throw new ConflictException(
        'Matching local operator confirmation is required',
      );
    }
    const authorizationId = randomUUID();
    const expiresAt = new Date(Date.now() + 60_000);
    const updatedAssignment = await transaction.$executeRaw(Prisma.sql`
      UPDATE "plotter_assignments"
      SET "status" = 'START_AUTHORIZED',
          "execution_lock_at" = COALESCE("execution_lock_at", NOW()),
          "start_authorization_id" = ${authorizationId},
          "start_authorization_expires_at" = ${expiresAt}, "updated_at" = NOW()
      WHERE "id" = ${assignment.id} AND "status" = 'ARMED'
    `);
    if (updatedAssignment !== 1) {
      throw new ConflictException('Assignment authorization state changed');
    }
    return {
      authorizationId,
      authorizationExpiresAt: expiresAt.toISOString(),
      operationId,
      artifactId,
    };
  }

  private async markStarted(
    transaction: Prisma.TransactionClient,
    assignment: AssignmentRow,
    input: ExecutionEventDto,
  ): Promise<void> {
    if (
      assignment.status !== 'START_AUTHORIZED' ||
      assignment.start_authorization_id !== input.payload.authorizationId ||
      assignment.start_authorization_expires_at === null ||
      assignment.start_authorization_expires_at.getTime() <= Date.now()
    ) {
      throw new ConflictException('Start authorization expired');
    }
    const operationId = String(input.payload.operationId);
    const updated = await transaction.$executeRaw(Prisma.sql`
      UPDATE "production_operations"
      SET "status" = 'RUNNING', "started_at" = NOW()
      WHERE "id" = ${operationId}
        AND "production_run_id" = ${assignment.production_run_id}
        AND "nc_artifact_id" = ${String(input.payload.artifactId)}
        AND "status" = 'READY'
    `);
    if (updated !== 1) throw new ConflictException('Operation cannot start');
    const startedAssignment = await transaction.$executeRaw(Prisma.sql`
      UPDATE "plotter_assignments"
      SET "status" = 'EXECUTING',
          "execution_started_at" = COALESCE("execution_started_at", NOW()),
          "updated_at" = NOW()
      WHERE "id" = ${assignment.id} AND "status" = 'START_AUTHORIZED'
    `);
    if (startedAssignment !== 1) {
      throw new ConflictException('Assignment start state changed');
    }
    await transaction.$executeRaw(Prisma.sql`
      UPDATE "production_runs" SET "status" = 'RUNNING'
      WHERE "id" = ${assignment.production_run_id} AND "status" = 'READY'
    `);
    await transaction.$executeRaw(Prisma.sql`
      UPDATE "production_jobs" j
      SET "status" = 'PRINTING', "started_at" = COALESCE("started_at", NOW()),
          "version" = "version" + 1, "updated_at" = NOW()
      FROM "production_runs" r
      WHERE r."id" = ${assignment.production_run_id}
        AND j."id" = r."production_job_id"
        AND j."status" = 'READY_TO_PRINT'
    `);
    await transaction.$executeRaw(Prisma.sql`
      UPDATE "orders" o
      SET "status" = 'IN_PRODUCTION', "version" = "version" + 1,
          "updated_at" = NOW()
      FROM "production_runs" r
      JOIN "production_jobs" j ON j."id" = r."production_job_id"
      WHERE r."id" = ${assignment.production_run_id}
        AND o."id" = j."order_id" AND o."status" = 'QUEUED'
    `);
  }

  private async completeExecution(
    transaction: Prisma.TransactionClient,
    assignment: AssignmentRow,
    finalSequence: number,
  ): Promise<Record<string, unknown>> {
    const incomplete = await transaction.$queryRaw<
      { count: bigint }[]
    >(Prisma.sql`
      SELECT COUNT(*) AS "count" FROM "production_operations"
      WHERE "production_run_id" = ${assignment.production_run_id}
        AND "status" <> 'COMPLETED'
    `);
    if (incomplete[0]?.count !== 0n) {
      throw new ConflictException('All operations must be completed');
    }
    const completedAssignment = await transaction.$executeRaw(Prisma.sql`
      UPDATE "plotter_assignments"
      SET "status" = 'COMPLETED', "completed_at" = NOW(), "updated_at" = NOW()
      WHERE "id" = ${assignment.id} AND "execution_lock_at" IS NOT NULL
    `);
    const completedRun = await transaction.$executeRaw(Prisma.sql`
      UPDATE "production_runs" SET "status" = 'COMPLETED', "completed_at" = NOW()
      WHERE "id" = ${assignment.production_run_id} AND "status" = 'RUNNING'
    `);
    const completedJob = await transaction.$executeRaw(Prisma.sql`
      UPDATE "production_jobs" j
      SET "status" = 'FINISHED', "completed_at" = NOW(),
          "version" = "version" + 1, "updated_at" = NOW()
      FROM "production_runs" r
      WHERE r."id" = ${assignment.production_run_id}
        AND j."id" = r."production_job_id" AND j."status" = 'PRINTING'
    `);
    if (completedAssignment !== 1 || completedRun !== 1 || completedJob !== 1) {
      throw new ConflictException('Production completion state changed');
    }
    const jobs = await transaction.$queryRaw<
      Array<{ productionJobId: string; orderId: string }>
    >(Prisma.sql`
      SELECT j."id" AS "productionJobId", j."order_id" AS "orderId"
      FROM "production_runs" r
      JOIN "production_jobs" j ON j."id" = r."production_job_id"
      WHERE r."id" = ${assignment.production_run_id}
    `);
    const job = jobs[0];
    if (job === undefined)
      throw new ConflictException('Production job missing');
    const unfinished = await transaction.$queryRaw<
      { count: bigint }[]
    >(Prisma.sql`
      SELECT COUNT(*) AS "count" FROM "production_jobs"
      WHERE "order_id" = ${job.orderId} AND "is_mandatory" = true
        AND "status" <> 'FINISHED'
    `);
    if (unfinished[0]?.count === 0n) {
      await transaction.$executeRaw(Prisma.sql`
        UPDATE "orders"
        SET "status" = 'READY', "version" = "version" + 1,
            "updated_at" = NOW()
        WHERE "id" = ${job.orderId} AND "status" = 'IN_PRODUCTION'
      `);
      await transaction.$executeRaw(Prisma.sql`
        INSERT INTO "outbox_messages" (
          "id", "event_type", "aggregate_type", "aggregate_id", "payload",
          "idempotency_key"
        ) VALUES (
          ${randomUUID()}, 'delivery.ready.v1', 'Order', ${job.orderId},
          ${JSON.stringify({ orderId: job.orderId })}::jsonb,
          ${`outbox:delivery:${job.orderId}:ready`}
        ) ON CONFLICT ("idempotency_key") DO NOTHING
      `);
    }
    await transaction.$executeRaw(Prisma.sql`
      INSERT INTO "order_events" (
        "id", "order_id", "type", "actor_kind", "idempotency_key", "metadata"
      ) VALUES (
        ${randomUUID()}, ${job.orderId}, 'PRODUCTION_COMPLETED', 'SYSTEM',
        ${`production:${job.productionJobId}:completed`},
        ${JSON.stringify({
          productionJobId: job.productionJobId,
          productionRunId: assignment.production_run_id,
          assignmentId: assignment.id,
        })}::jsonb
      ) ON CONFLICT ("idempotency_key") DO NOTHING
    `);
    await transaction.$executeRaw(Prisma.sql`
      INSERT INTO "outbox_messages" (
        "id", "event_type", "aggregate_type", "aggregate_id", "payload",
        "idempotency_key"
      ) VALUES (
        ${randomUUID()}, 'production.completed.v1', 'ProductionJob',
        ${job.productionJobId}, ${JSON.stringify({
          productionJobId: job.productionJobId,
          orderId: job.orderId,
        })}::jsonb, ${`outbox:production:${job.productionJobId}:completed`}
      ) ON CONFLICT ("idempotency_key") DO NOTHING
    `);
    return {
      completionReceipt: {
        assignmentId: assignment.id,
        finalSequence,
        terminalState: 'COMPLETED',
        receivedAt: new Date().toISOString(),
      },
    };
  }

  private async requireLease(
    device: AuthenticatedDevice,
    assignmentId: string,
    lease: LeaseDto,
  ): Promise<AssignmentRow> {
    const rows = await this.prisma.$queryRaw<AssignmentRow[]>(Prisma.sql`
      SELECT * FROM "plotter_assignments"
      WHERE "id" = ${assignmentId} AND "device_id" = ${device.id}
    `);
    const assignment = rows[0];
    this.assertLease(assignment, lease);
    return assignment;
  }

  private assertLease(
    assignment: AssignmentRow | undefined,
    lease: LeaseDto,
  ): asserts assignment is AssignmentRow {
    if (
      assignment === undefined ||
      assignment.lease_epoch !== lease.leaseEpoch ||
      assignment.lease_token_hash === null ||
      assignment.lease_expires_at === null ||
      assignment.lease_expires_at.getTime() <= Date.now() ||
      !this.tokens.matches(lease.leaseToken, assignment.lease_token_hash)
    ) {
      throw new ConflictException({
        code: 'STALE_OR_EXPIRED_LEASE',
        message: 'Lease is stale or expired',
      });
    }
  }

  private assertEventSize(input: ExecutionEventDto): void {
    const size = Buffer.byteLength(JSON.stringify(input), 'utf8');
    if (
      size >
      this.config.get('PLOTTER_AGENT_EVENT_MAX_SIZE_BYTES', { infer: true })
    ) {
      throw new ConflictException('Event payload is too large');
    }
  }

  private assertEnabled(): void {
    if (!this.config.get('PLOTTER_GATEWAY_ENABLED', { infer: true })) {
      throw new ServiceUnavailableException('Plotter gateway is disabled');
    }
  }

  private assertProtocol(version: number): void {
    if (
      version !==
      this.config.get('PLOTTER_AGENT_PROTOCOL_VERSION', { infer: true })
    ) {
      throw new ConflictException({
        code: 'UNSUPPORTED_PROTOCOL_VERSION',
        message: 'Unsupported agent protocol version',
      });
    }
  }
}
