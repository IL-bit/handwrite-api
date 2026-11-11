import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type User } from '../../generated/prisma/client.js';
import { UserRole } from '../../generated/prisma/enums.js';
import type { EnvironmentVariables } from '../../config/app.config.js';
import { PrismaService } from '../../database/prisma.service.js';
import { ProductionApplicationService } from '../production/production-application.service.js';
import { PlotterTokenService } from './token.service.js';

interface ProfileRow {
  id: string;
  version: number;
  configuration_checksum: string;
}

export type ReconciliationDecision =
  | 'MARK_OPERATION_COMPLETED'
  | 'MARK_FAILED'
  | 'ABORT_AND_REPRINT_PAGE'
  | 'ABORT_AND_REPRINT_FULL'
  | 'RELEASE_BEFORE_START';

interface ReconciliationRow {
  runId: string;
  productionJobId: string;
  executionLocked: boolean;
}

@Injectable()
export class PlotterGatewayAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: PlotterTokenService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly production: ProductionApplicationService,
  ) {}

  async registerDevice(
    admin: User,
    input: { code: string; displayName: string; plotterProfileId: string },
  ): Promise<{ deviceId: string; enrollmentToken: string; expiresAt: Date }> {
    this.assertAdmin(admin);
    const code = input.code.trim();
    const displayName = input.displayName.trim();
    if (!/^[A-Za-z0-9_-]{2,64}$/.test(code) || displayName.length > 100) {
      throw new ConflictException('Invalid device identity');
    }
    const profile = await this.prisma.$queryRaw<ProfileRow[]>(Prisma.sql`
      SELECT "id", "version", "configuration_checksum"
      FROM "plotter_profiles"
      WHERE "id" = ${input.plotterProfileId} AND "status" = 'VERIFIED'
    `);
    const selected = profile[0];
    if (selected === undefined) {
      throw new ConflictException('Verified plotter profile is required');
    }
    const issued = this.tokens.issue('enr');
    const deviceId = randomUUID();
    const tokenId = randomUUID();
    const expiresAt = new Date(
      Date.now() +
        this.config.get('PLOTTER_ENROLLMENT_TOKEN_TTL_SECONDS', {
          infer: true,
        }) *
          1_000,
    );
    await this.prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw(Prisma.sql`
        INSERT INTO "plotter_devices" (
          "id", "code", "display_name", "plotter_profile_id",
          "plotter_profile_version", "capabilities", "updated_at"
        ) VALUES (
          ${deviceId}, ${code}, ${displayName}, ${selected.id},
          ${selected.version}, '{}'::jsonb, NOW()
        )
      `);
      await transaction.$executeRaw(Prisma.sql`
        INSERT INTO "plotter_enrollment_tokens" (
          "id", "device_id", "token_hash", "token_prefix", "expires_at"
        ) VALUES (
          ${tokenId}, ${deviceId}, ${issued.hash}, ${issued.tokenPrefix}, ${expiresAt}
        )
      `);
    });
    return { deviceId, enrollmentToken: issued.token, expiresAt };
  }

  async offerAssignment(
    admin: User,
    deviceId: string,
    productionJobId: string,
  ): Promise<string> {
    this.assertAdmin(admin);
    const assignmentId = randomUUID();
    return this.prisma.$transaction(
      async (transaction) => {
        const candidates = await transaction.$queryRaw<
          Array<{
            profileId: string;
            profileVersion: number;
            profileChecksum: string;
            manifestId: string;
            manifestChecksum: string;
            attemptNumber: number;
          }>
        >(Prisma.sql`
          SELECT p."id" AS "profileId", p."version" AS "profileVersion",
                 p."configuration_checksum" AS "profileChecksum",
                 m."id" AS "manifestId", m."sha256" AS "manifestChecksum",
                 (
                   SELECT COALESCE(MAX(existing."attempt_number"), 0)::integer + 1
                   FROM "production_runs" existing
                   WHERE existing."production_job_id" = j."id"
                 ) AS "attemptNumber"
          FROM "production_jobs" j
          JOIN "plotter_profiles" p ON p."id" = j."plotter_profile_id"
          JOIN "plotter_devices" d ON d."id" = ${deviceId}
          JOIN "production_artifacts" m
            ON m."production_job_id" = j."id" AND m."kind" = 'MANIFEST'
          WHERE j."id" = ${productionJobId}
            AND j."status" = 'READY_TO_PRINT'
            AND d."status" = 'ACTIVE'
            AND d."plotter_profile_id" = p."id"
            AND d."plotter_profile_version" = p."version"
            AND p."status" = 'VERIFIED'
            AND NOT EXISTS (
              SELECT 1 FROM "production_runs" active
              WHERE active."production_job_id" = j."id"
                AND active."status" IN ('READY', 'RUNNING', 'PAUSED')
            )
          FOR UPDATE OF j
        `);
        const candidate = candidates[0];
        if (candidate === undefined) {
          throw new ConflictException(
            'Compatible ready job and active device are required',
          );
        }
        const runId = randomUUID();
        await transaction.$executeRaw(Prisma.sql`
          INSERT INTO "production_runs" (
            "id", "production_job_id", "attempt_number", "status",
            "checklist_snapshot", "plotter_profile_checksum",
            "started_by_user_id", "started_at"
          ) VALUES (
            ${runId}, ${productionJobId}, ${candidate.attemptNumber}, 'READY',
            '{"mode":"LOCAL_AGENT","localConfirmationRequired":true}'::jsonb,
            ${candidate.profileChecksum}, ${admin.id}, NOW()
          )
        `);
        const artifacts = await transaction.$queryRaw<
          Array<{ id: string; pageNumber: number; toolId: string }>
        >(Prisma.sql`
          SELECT "id", "page_number" AS "pageNumber", "tool_id" AS "toolId"
          FROM "production_artifacts"
          WHERE "production_job_id" = ${productionJobId} AND "kind" = 'NC'
          ORDER BY "page_number", "storage_key"
        `);
        if (artifacts.length === 0) {
          throw new ConflictException('Validated NC artifacts are required');
        }
        for (const [index, artifact] of artifacts.entries()) {
          await transaction.$executeRaw(Prisma.sql`
            INSERT INTO "production_operations" (
              "id", "production_run_id", "sequence_number", "page_number",
              "tool_id", "nc_artifact_id", "status"
            ) VALUES (
              ${randomUUID()}, ${runId}, ${index + 1}, ${artifact.pageNumber},
              ${artifact.toolId}, ${artifact.id},
              ${index === 0 ? 'READY' : 'PENDING'}::"ProductionOperationStatus"
            )
          `);
        }
        await transaction.$executeRaw(Prisma.sql`
          INSERT INTO "plotter_assignments" (
            "id", "production_run_id", "device_id", "manifest_artifact_id",
            "manifest_checksum", "plotter_profile_id", "plotter_profile_version",
            "plotter_profile_checksum", "updated_at"
          ) VALUES (
            ${assignmentId}, ${runId}, ${deviceId}, ${candidate.manifestId},
            ${candidate.manifestChecksum}, ${candidate.profileId},
            ${candidate.profileVersion}, ${candidate.profileChecksum}, NOW()
          )
        `);
        return assignmentId;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async armAssignment(admin: User, assignmentId: string): Promise<Date> {
    this.assertAdmin(admin);
    const expiresAt = new Date(
      Date.now() +
        this.config.get('PLOTTER_RUN_ARM_TTL_SECONDS', { infer: true }) * 1_000,
    );
    const updated = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "plotter_assignments"
      SET "status" = 'ARMED', "armed_at" = NOW(),
          "armed_expires_at" = ${expiresAt}, "version" = "version" + 1,
          "updated_at" = NOW()
      WHERE "id" = ${assignmentId}
        AND "status" = 'AWAITING_OPERATOR'
    `);
    if (updated !== 1) {
      throw new ConflictException('Assignment is not ready to arm');
    }
    return expiresAt;
  }

  async revokeCredential(admin: User, credentialId: string): Promise<void> {
    this.assertAdmin(admin);
    const updated = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "agent_credentials"
      SET "status" = 'REVOKED', "revoked_at" = NOW()
      WHERE "id" = ${credentialId} AND "status" = 'ACTIVE'
    `);
    if (updated !== 1) throw new NotFoundException('Credential not found');
  }

  async rotateCredential(
    admin: User,
    credentialId: string,
  ): Promise<{ credential: string }> {
    this.assertAdmin(admin);
    const issued = this.tokens.issue('agt');
    const newCredentialId = randomUUID();
    await this.prisma.$transaction(
      async (transaction) => {
        const credentials = await transaction.$queryRaw<
          Array<{ deviceId: string }>
        >(Prisma.sql`
          SELECT "device_id" AS "deviceId" FROM "agent_credentials"
          WHERE "id" = ${credentialId} AND "status" = 'ACTIVE'
          FOR UPDATE
        `);
        const current = credentials[0];
        if (current === undefined) {
          throw new NotFoundException('Credential not found');
        }
        await transaction.$executeRaw(Prisma.sql`
          INSERT INTO "agent_credentials" (
            "id", "device_id", "token_hash", "token_prefix", "rotated_from_id"
          ) VALUES (
            ${newCredentialId}, ${current.deviceId}, ${issued.hash},
            ${issued.tokenPrefix}, ${credentialId}
          )
        `);
        await transaction.$executeRaw(Prisma.sql`
          UPDATE "agent_credentials"
          SET "status" = 'REVOKED', "revoked_at" = NOW()
          WHERE "id" = ${credentialId}
        `);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    return { credential: issued.token };
  }

  async reconcile(
    admin: User,
    assignmentId: string,
    input: {
      decision: ReconciliationDecision;
      reason: string;
      operationId?: string;
      pageNumber?: number;
    },
  ): Promise<{ reprintJobId?: string }> {
    this.assertAdmin(admin);
    const reason = input.reason.trim();
    if (reason.length === 0 || reason.length > 500) {
      throw new ConflictException('Reconciliation reason is required');
    }
    const pageReprint = input.decision === 'ABORT_AND_REPRINT_PAGE';
    if (
      pageReprint &&
      (!Number.isSafeInteger(input.pageNumber) || !input.pageNumber)
    ) {
      throw new ConflictException('Reprint page number is required');
    }
    const context = await this.prisma.$transaction(
      async (transaction) => {
        const rows = await transaction.$queryRaw<
          ReconciliationRow[]
        >(Prisma.sql`
          SELECT a."production_run_id" AS "runId",
                 r."production_job_id" AS "productionJobId",
                 (a."execution_lock_at" IS NOT NULL) AS "executionLocked"
          FROM "plotter_assignments" a
          JOIN "production_runs" r ON r."id" = a."production_run_id"
          WHERE a."id" = ${assignmentId}
            AND a."status" = 'RECONCILIATION_REQUIRED'
          FOR UPDATE OF a, r
        `);
        const row = rows[0];
        if (row === undefined) {
          throw new ConflictException(
            'Assignment does not require reconciliation',
          );
        }
        if (input.decision === 'RELEASE_BEFORE_START') {
          if (row.executionLocked) {
            throw new ConflictException(
              'Started assignment cannot be released',
            );
          }
          await transaction.$executeRaw(Prisma.sql`
            UPDATE "plotter_assignments"
            SET "status" = 'OFFERED', "lease_token_hash" = NULL,
                "lease_expires_at" = NULL, "reconciliation_required_at" = NULL,
                "version" = "version" + 1, "updated_at" = NOW()
            WHERE "id" = ${assignmentId}
          `);
        } else if (input.decision === 'MARK_OPERATION_COMPLETED') {
          if (!row.executionLocked || input.operationId === undefined) {
            throw new ConflictException('Locked operation is required');
          }
          const updated = await transaction.$executeRaw(Prisma.sql`
            UPDATE "production_operations"
            SET "status" = 'COMPLETED', "completed_at" = NOW(),
                "confirmed_by_user_id" = ${admin.id}
            WHERE "id" = ${input.operationId}
              AND "production_run_id" = ${row.runId}
              AND "status" IN ('READY', 'RUNNING')
          `);
          if (updated !== 1) {
            throw new ConflictException('Operation cannot be reconciled');
          }
          await transaction.$executeRaw(Prisma.sql`
            UPDATE "production_operations"
            SET "status" = 'READY'
            WHERE "production_run_id" = ${row.runId} AND "status" = 'PENDING'
              AND "sequence_number" = (
                SELECT MIN("sequence_number") FROM "production_operations"
                WHERE "production_run_id" = ${row.runId} AND "status" = 'PENDING'
              )
          `);
          await transaction.$executeRaw(Prisma.sql`
            UPDATE "plotter_assignments"
            SET "status" = CASE
                  WHEN EXISTS (
                    SELECT 1 FROM "production_operations"
                    WHERE "production_run_id" = ${row.runId}
                      AND "status" <> 'COMPLETED'
                  ) THEN 'AWAITING_OPERATOR'::"PlotterAssignmentStatus"
                  ELSE 'EXECUTING'::"PlotterAssignmentStatus"
                END,
                "reconciliation_required_at" = NULL, "updated_at" = NOW()
            WHERE "id" = ${assignmentId}
          `);
        } else {
          const aborted = input.decision.startsWith('ABORT_');
          await transaction.$executeRaw(Prisma.sql`
            UPDATE "plotter_assignments"
            SET "status" = ${aborted ? 'ABORTED' : 'FAILED'}::"PlotterAssignmentStatus",
                "completed_at" = NOW(), "updated_at" = NOW()
            WHERE "id" = ${assignmentId}
          `);
          await transaction.$executeRaw(Prisma.sql`
            UPDATE "production_runs"
            SET "status" = ${aborted ? 'ABORTED' : 'FAILED'}::"ProductionRunStatus",
                "completed_at" = NOW(), "failure_code" = 'RECONCILIATION_REQUIRED',
                "failure_note" = ${reason}
            WHERE "id" = ${row.runId}
          `);
          await transaction.$executeRaw(Prisma.sql`
            UPDATE "production_jobs"
            SET "status" = 'FAILED', "failure_code" = 'RECONCILIATION_REQUIRED',
                "failure_reason" = ${reason}, "version" = "version" + 1,
                "updated_at" = NOW()
            WHERE "id" = ${row.productionJobId}
          `);
        }
        await transaction.$executeRaw(Prisma.sql`
          INSERT INTO "admin_audit_events" (
            "id", "actor_user_id", "action", "entity_type", "entity_id", "metadata"
          ) VALUES (
            ${randomUUID()}, ${admin.id}, 'RECONCILE_PLOTTER_ASSIGNMENT',
            'PlotterAssignment', ${assignmentId}, ${JSON.stringify({
              decision: input.decision,
              reason,
              operationId: input.operationId,
              pageNumber: input.pageNumber,
            })}::jsonb
          )
        `);
        return row;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    if (!input.decision.startsWith('ABORT_AND_REPRINT')) return {};
    const reprint = await this.production.createReprint(
      admin,
      context.productionJobId,
      {
        kind: pageReprint ? 'REPRINT_PAGE' : 'REPRINT_FULL',
        pageNumber: pageReprint ? input.pageNumber : undefined,
        reason,
        idempotencyKey: `reconcile:${assignmentId}:${input.decision}`,
      },
    );
    return { reprintJobId: reprint.id };
  }

  private assertAdmin(user: User): void {
    if (user.role !== UserRole.ADMIN || user.isBlocked) {
      throw new ForbiddenException('Administrator access required');
    }
  }
}
