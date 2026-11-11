import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';

@Injectable()
export class PlotterTokenService {
  issue(prefix: 'enr' | 'agt' | 'lease'): {
    token: string;
    hash: string;
    tokenPrefix: string;
  } {
    const token = `${prefix}_${randomBytes(32).toString('base64url')}`;
    return {
      token,
      hash: this.hash(token),
      tokenPrefix: token.slice(0, 12),
    };
  }

  hash(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
  }

  matches(token: string, expectedHash: string): boolean {
    const actual = Buffer.from(this.hash(token), 'hex');
    const expected = Buffer.from(expectedHash, 'hex');
    return (
      actual.length === expected.length && timingSafeEqual(actual, expected)
    );
  }
}
