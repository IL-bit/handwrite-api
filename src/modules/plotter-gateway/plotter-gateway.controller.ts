import { pipeline } from 'node:stream/promises';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { STORAGE_PORT, type StoragePort } from '../storage/storage.port.js';
import { AgentRateLimitGuard } from './agent-rate-limit.guard.js';
import { DeviceCredentialGuard } from './device-credential.guard.js';
import {
  EnrollAgentDto,
  ExecutionEventDto,
  HeartbeatDto,
  LeaseDto,
  ReleaseAssignmentDto,
} from './dto/protocol.dto.js';
import { PlotterGatewayService } from './plotter-gateway.service.js';
import type {
  AgentRequest,
  ArtifactAccess,
  AuthenticatedDevice,
} from './plotter-gateway.types.js';

@Controller('agent/v1')
export class PlotterGatewayController {
  constructor(
    private readonly gateway: PlotterGatewayService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
  ) {}

  @Post('enroll')
  @UseGuards(AgentRateLimitGuard)
  enroll(@Body() input: EnrollAgentDto) {
    return this.gateway.enroll(input);
  }

  @Post('heartbeat')
  @UseGuards(DeviceCredentialGuard, AgentRateLimitGuard)
  heartbeat(
    @Req() request: Request & AgentRequest,
    @Body() input: HeartbeatDto,
  ) {
    return this.gateway.heartbeat(this.device(request), input);
  }

  @Post('assignments/claim')
  @UseGuards(DeviceCredentialGuard, AgentRateLimitGuard)
  claim(@Req() request: Request & AgentRequest) {
    return this.gateway.claim(this.device(request));
  }

  @Post('assignments/:id/renew')
  @UseGuards(DeviceCredentialGuard, AgentRateLimitGuard)
  renew(
    @Req() request: Request & AgentRequest,
    @Param('id') assignmentId: string,
    @Body() input: LeaseDto,
  ) {
    return this.gateway.renew(this.device(request), assignmentId, input);
  }

  @Post('assignments/:id/release')
  @UseGuards(DeviceCredentialGuard, AgentRateLimitGuard)
  async release(
    @Req() request: Request & AgentRequest,
    @Param('id') assignmentId: string,
    @Body() input: ReleaseAssignmentDto,
  ): Promise<{ released: true }> {
    await this.gateway.release(this.device(request), assignmentId, input);
    return { released: true };
  }

  @Post('assignments/:id/events')
  @UseGuards(DeviceCredentialGuard, AgentRateLimitGuard)
  event(
    @Req() request: Request & AgentRequest,
    @Param('id') assignmentId: string,
    @Body() input: ExecutionEventDto,
  ) {
    if (assignmentId !== input.assignmentId) {
      throw new BadRequestException('Assignment path mismatch');
    }
    return this.gateway.recordEvent(this.device(request), input);
  }

  @Get('assignments/:id/manifest')
  @UseGuards(DeviceCredentialGuard, AgentRateLimitGuard)
  async manifest(
    @Req() request: Request & AgentRequest,
    @Param('id') assignmentId: string,
    @Headers('x-lease-epoch') leaseEpochHeader: string | undefined,
    @Headers('x-lease-token') leaseToken: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    const lease = this.leaseFromHeaders(leaseEpochHeader, leaseToken);
    const artifact = await this.gateway.manifest(
      this.device(request),
      assignmentId,
      lease,
    );
    await this.streamArtifact(response, artifact);
  }

  @Get('assignments/:id/status')
  @UseGuards(DeviceCredentialGuard, AgentRateLimitGuard)
  status(
    @Req() request: Request & AgentRequest,
    @Param('id') assignmentId: string,
    @Headers('x-lease-epoch') leaseEpochHeader: string | undefined,
    @Headers('x-lease-token') leaseToken: string | undefined,
  ) {
    return this.gateway.assignmentStatus(
      this.device(request),
      assignmentId,
      this.leaseFromHeaders(leaseEpochHeader, leaseToken),
    );
  }

  @Get('assignments/:id/completion-receipt')
  @UseGuards(DeviceCredentialGuard, AgentRateLimitGuard)
  completionReceipt(
    @Req() request: Request & AgentRequest,
    @Param('id') assignmentId: string,
    @Query('idempotencyKey') idempotencyKey: string | undefined,
  ) {
    if (
      idempotencyKey === undefined ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        idempotencyKey,
      )
    ) {
      throw new BadRequestException('Valid idempotency key is required');
    }
    return this.gateway.completionReceipt(
      this.device(request),
      assignmentId,
      idempotencyKey,
    );
  }

  @Get('assignments/:id/artifacts/:artifactId')
  @UseGuards(DeviceCredentialGuard, AgentRateLimitGuard)
  async artifact(
    @Req() request: Request & AgentRequest,
    @Param('id') assignmentId: string,
    @Param('artifactId') artifactId: string,
    @Headers('x-lease-epoch') leaseEpochHeader: string | undefined,
    @Headers('x-lease-token') leaseToken: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    const lease = this.leaseFromHeaders(leaseEpochHeader, leaseToken);
    const artifact = await this.gateway.artifact(
      this.device(request),
      assignmentId,
      artifactId,
      lease,
    );
    await this.streamArtifact(response, artifact);
  }

  private device(request: AgentRequest): AuthenticatedDevice {
    if (request.device === undefined) throw new Error('Missing device context');
    return request.device;
  }

  private leaseFromHeaders(
    epoch: string | undefined,
    token: string | undefined,
  ): LeaseDto {
    const parsedEpoch = epoch === undefined ? Number.NaN : Number(epoch);
    if (
      epoch === undefined ||
      !/^[1-9]\d*$/.test(epoch) ||
      !Number.isSafeInteger(parsedEpoch) ||
      token === undefined ||
      token.length < 40 ||
      token.length > 256
    ) {
      throw new BadRequestException('Valid lease headers are required');
    }
    return { leaseEpoch: parsedEpoch, leaseToken: token };
  }

  private async streamArtifact(
    response: Response,
    artifact: ArtifactAccess,
  ): Promise<void> {
    response.status(200);
    response.setHeader('content-type', artifact.mediaType);
    response.setHeader('content-length', artifact.sizeBytes.toString());
    response.setHeader('x-content-sha256', artifact.sha256);
    response.setHeader('cache-control', 'private, no-store');
    await pipeline(
      await this.storage.openReadStream(artifact.storageKey),
      response,
    );
  }
}
