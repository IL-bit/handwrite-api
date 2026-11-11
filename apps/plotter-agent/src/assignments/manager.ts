import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { AgentApi, LeaseIdentity } from '../api/client.js';
import { ArtifactDownloader } from '../artifacts/downloader.js';
import {
  ArtifactValidator,
  type ProfileConfiguration,
} from '../artifacts/validator.js';
import type { AgentConfig } from '../config.js';
import type { AgentJournal, AgentJournalData } from '../state/journal.js';

export interface ClaimedArtifact {
  id: string;
  kind: 'NC' | 'MANIFEST';
  sha256: string;
  sizeBytes: string;
  lineCount?: number;
}

export interface ClaimedOperation {
  id: string;
  sequenceNumber: number;
  pageNumber: number;
  toolId: string;
  artifactId: string;
}

export interface ClaimResponse extends LeaseIdentity {
  deviceId: string;
  manifestArtifactId: string;
  manifestChecksum: string;
  profile: {
    id: string;
    version: number;
    checksum: string;
    configuration: ProfileConfiguration;
  };
  artifacts: ClaimedArtifact[];
  operations: ClaimedOperation[];
}

export interface ValidatedAssignment {
  claim: ClaimResponse;
  artifactPaths: Map<string, string>;
  journal: AgentJournalData;
}

function parseClaim(value: unknown): ClaimResponse | null {
  if (value === null) return null;
  if (typeof value !== 'object') throw new Error('INVALID_CLAIM_RESPONSE');
  const claim = value as Partial<ClaimResponse>;
  const safeId = (id: unknown): id is string =>
    typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
  if (
    !safeId(claim.deviceId) ||
    !safeId(claim.assignmentId) ||
    !Number.isSafeInteger(claim.leaseEpoch) ||
    typeof claim.leaseToken !== 'string' ||
    !/^lease_[A-Za-z0-9_-]{43}$/.test(claim.leaseToken) ||
    !safeId(claim.manifestArtifactId) ||
    !/^[a-f0-9]{64}$/.test(claim.manifestChecksum ?? '') ||
    !Array.isArray(claim.artifacts) ||
    !Array.isArray(claim.operations) ||
    typeof claim.profile !== 'object' ||
    claim.profile === null ||
    !safeId(claim.profile.id) ||
    !Number.isSafeInteger(claim.profile.version) ||
    !/^[a-f0-9]{64}$/.test(claim.profile.checksum) ||
    claim.artifacts.some(
      (artifact) =>
        !safeId(artifact.id) ||
        !['NC', 'MANIFEST'].includes(artifact.kind) ||
        !/^[a-f0-9]{64}$/.test(artifact.sha256) ||
        !/^[1-9]\d*$/.test(artifact.sizeBytes),
    ) ||
    claim.operations.some(
      (operation) =>
        !safeId(operation.id) ||
        !safeId(operation.toolId) ||
        !safeId(operation.artifactId) ||
        !Number.isSafeInteger(operation.sequenceNumber) ||
        operation.sequenceNumber < 1 ||
        !Number.isSafeInteger(operation.pageNumber) ||
        operation.pageNumber < 1,
    )
  ) {
    throw new Error('INVALID_CLAIM_RESPONSE');
  }
  return claim as ClaimResponse;
}

export class AssignmentManager {
  private readonly downloader: ArtifactDownloader;
  private readonly validator = new ArtifactValidator();

  constructor(
    private readonly config: AgentConfig,
    private readonly api: AgentApi,
    private readonly journal: AgentJournal,
  ) {
    this.downloader = new ArtifactDownloader(config.dataDirectory);
  }

  async claimAndValidate(): Promise<ValidatedAssignment | null> {
    const claim = parseClaim(await this.api.claim());
    if (claim === null) return null;
    const baseJournal: AgentJournalData = {
      schemaVersion: 1,
      deviceId: claim.deviceId,
      activeAssignmentId: claim.assignmentId,
      leaseEpoch: claim.leaseEpoch,
      manifestChecksum: claim.manifestChecksum,
      artifactChecksums: claim.artifacts.map((artifact) => artifact.sha256),
      sessionState: 'CLAIMED',
      currentOperationId: null,
      lastSentLineIndex: 0,
      lastAcknowledgedLineIndex: 0,
      lastControllerState: null,
      eventSequence: 0,
      pendingEvents: [],
      updatedAt: new Date().toISOString(),
      completionReceipt: null,
    };
    await this.journal.save(baseJournal);
    await this.event(claim, baseJournal, 'ASSIGNMENT_CLAIMED', {});
    this.validator.validateProfile(
      claim.profile.configuration,
      claim.profile.checksum,
    );
    const manifestMetadata = claim.artifacts.find(
      (artifact) => artifact.id === claim.manifestArtifactId,
    );
    if (manifestMetadata?.kind !== 'MANIFEST') {
      throw new Error('MANIFEST_NOT_ASSIGNED');
    }
    const manifestPath = await this.download(
      claim,
      manifestMetadata,
      undefined,
    );
    const manifest = this.validator.validateManifest(
      await readFile(manifestPath),
      claim.manifestChecksum,
      claim.profile,
    );
    const artifactPaths = new Map<string, string>();
    for (const manifestArtifact of manifest.artifacts) {
      const metadata = claim.artifacts.find(
        (artifact) =>
          artifact.kind === 'NC' && artifact.sha256 === manifestArtifact.sha256,
      );
      if (metadata === undefined) throw new Error('ARTIFACT_NOT_ASSIGNED');
      const path = await this.download(claim, metadata, metadata.id);
      artifactPaths.set(metadata.id, path);
      this.validator.validateNc(
        await readFile(path),
        manifestArtifact,
        claim.profile.configuration,
        manifest.mediaPlacement,
      );
    }
    await this.event(claim, baseJournal, 'ARTIFACTS_DOWNLOADED', {
      manifestChecksum: claim.manifestChecksum,
    });
    await this.event(claim, baseJournal, 'VALIDATION_SUCCEEDED', {
      manifestChecksum: claim.manifestChecksum,
      profileChecksum: claim.profile.checksum,
    });
    const validated: AgentJournalData = {
      ...baseJournal,
      sessionState: 'AWAITING_OPERATOR',
      eventSequence: baseJournal.eventSequence,
      updatedAt: new Date().toISOString(),
    };
    await this.journal.save(validated);
    return { claim, artifactPaths, journal: validated };
  }

  private async download(
    claim: ClaimResponse,
    artifact: ClaimedArtifact,
    artifactId: string | undefined,
  ): Promise<string> {
    if (!/^[A-Za-z0-9_-]+$/.test(artifact.id)) {
      throw new Error('INVALID_ARTIFACT_ID');
    }
    const expectedSize = Number(artifact.sizeBytes);
    if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0) {
      throw new Error('INVALID_ARTIFACT_SIZE');
    }
    const response = await this.api.download(claim, artifactId);
    return this.downloader.save(
      response,
      claim.assignmentId,
      artifact.id,
      expectedSize,
      artifact.sha256,
    );
  }

  private async event(
    claim: ClaimResponse,
    journal: AgentJournalData,
    type: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const body = {
      protocolVersion: 1,
      assignmentId: claim.assignmentId,
      leaseEpoch: claim.leaseEpoch,
      sequenceNumber: journal.eventSequence + 1,
      idempotencyKey: randomUUID(),
      type,
      occurredAtAgent: new Date().toISOString(),
      payload,
      agentVersion: '0.1.0',
    };
    journal.eventSequence += 1;
    journal.pendingEvents = [body];
    journal.updatedAt = new Date().toISOString();
    await this.journal.save(journal);
    await this.api.sendEvent(claim, body);
    journal.pendingEvents = [];
    journal.updatedAt = new Date().toISOString();
    await this.journal.save(journal);
  }
}
