import { Injectable, Logger } from '@nestjs/common';
import { HandwritingAssetStatus } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { parseHandwritingAsset } from '../compiler/handwriting/handwriting-engine.js';
import { loadSystemHandwritingAsset } from '../compiler/handwriting/system-handwriting-assets.js';
import { customHandwritingCoefficient } from './handwriting-complexity.js';

const CACHE_LIMIT = 500;

/**
 * Coefficient of a client's own handwriting measured from its active stroke
 * asset. Assets never change once active, so results are cached by asset id.
 */
@Injectable()
export class HandwritingCoefficientService {
  private readonly logger = new Logger(HandwritingCoefficientService.name);
  private readonly cache = new Map<string, string | null>();

  constructor(private readonly prisma: PrismaService) {}

  /** Measured coefficients of the given profiles that have an active asset. */
  async forProfiles(
    profileIds: readonly string[],
    baseCoefficient: string,
  ): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    if (profileIds.length === 0) return result;
    const assets = await this.prisma.handwritingAsset.findMany({
      where: {
        profileId: { in: [...profileIds] },
        status: HandwritingAssetStatus.ACTIVE,
      },
      select: { id: true, profileId: true },
    });
    for (const asset of assets) {
      const value = await this.forAsset(asset.id, baseCoefficient);
      if (value !== null) result.set(asset.profileId, value);
    }
    return result;
  }

  async forProfile(
    profileId: string,
    baseCoefficient: string,
  ): Promise<string | undefined> {
    return (await this.forProfiles([profileId], baseCoefficient)).get(
      profileId,
    );
  }

  private async forAsset(
    assetId: string,
    baseCoefficient: string,
  ): Promise<string | null> {
    const key = `${assetId}:${baseCoefficient}`;
    if (this.cache.has(key)) return this.cache.get(key) ?? null;
    let value: string | null = null;
    try {
      const row = await this.prisma.handwritingAsset.findUnique({
        where: { id: assetId },
        select: { data: true },
      });
      if (row !== null) {
        value = customHandwritingCoefficient(
          parseHandwritingAsset(row.data),
          loadSystemHandwritingAsset('INTER').asset,
          baseCoefficient,
        );
      }
    } catch (error) {
      // An unreadable asset falls back to the published custom default.
      this.logger.warn(
        `handwriting asset ${assetId} not measured: ${String(error)}`,
      );
      value = null;
    }
    if (this.cache.size >= CACHE_LIMIT) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, value);
    return value;
  }
}
