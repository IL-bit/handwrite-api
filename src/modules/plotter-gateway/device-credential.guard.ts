import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { PlotterGatewayService } from './plotter-gateway.service.js';
import type { AgentRequest } from './plotter-gateway.types.js';

@Injectable()
export class DeviceCredentialGuard implements CanActivate {
  constructor(private readonly gateway: PlotterGatewayService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & AgentRequest>();
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Device credential required');
    }
    request.device = await this.gateway.authenticate(
      authorization.slice('Bearer '.length),
    );
    return true;
  }
}
