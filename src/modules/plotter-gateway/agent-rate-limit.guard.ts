import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AgentRequest } from './plotter-gateway.types.js';

interface WindowCounter {
  startedAt: number;
  count: number;
}

@Injectable()
export class AgentRateLimitGuard implements CanActivate {
  private readonly counters = new Map<string, WindowCounter>();

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request & AgentRequest>();
    const enrollment = request.path.endsWith('/enroll');
    const key = enrollment
      ? `enroll:${request.ip}`
      : `device:${request.device?.id ?? 'unauthenticated'}`;
    const limit = enrollment ? 10 : 600;
    const now = Date.now();
    const current = this.counters.get(key);
    if (current === undefined || now - current.startedAt >= 60_000) {
      this.counters.set(key, { startedAt: now, count: 1 });
      this.cleanup(now);
      return true;
    }
    current.count += 1;
    if (current.count > limit) {
      throw new HttpException(
        'Agent request rate exceeded',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }

  private cleanup(now: number): void {
    if (this.counters.size < 1_000) return;
    for (const [key, counter] of this.counters) {
      if (now - counter.startedAt >= 60_000) this.counters.delete(key);
    }
  }
}
