import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  HandwritingAssetStatus,
  HandwritingProfileStatus,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { parseHandwritingAsset } from '../compiler/handwriting/handwriting-engine.js';
import { sha256, stableJson } from '../compiler/compiler-configuration.js';

@Injectable()
export class HandwritingFontProvider {
  constructor(private readonly prisma: PrismaService) {}

  async getActive(
    fontId: string,
    database: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const asset = await database.handwritingAsset.findFirst({
      where: {
        profileId: fontId,
        status: HandwritingAssetStatus.ACTIVE,
        profile: { status: HandwritingProfileStatus.ACTIVE },
      },
      orderBy: { version: 'desc' },
    });
    if (asset === null)
      throw new NotFoundException('Ready handwriting font not found');
    const parsedAsset = parseHandwritingAsset(asset.data);
    if (sha256(stableJson(parsedAsset)) !== asset.sha256) {
      throw new ConflictException('Handwriting asset checksum mismatch');
    }
    return {
      id: asset.id,
      profileId: asset.profileId,
      version: asset.version,
      checksum: asset.sha256,
      asset: parsedAsset,
    };
  }
}
