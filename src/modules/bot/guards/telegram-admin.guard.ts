import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UserRole } from '../../../generated/prisma/enums.js';
import type { EnvironmentVariables } from '../../../config/app.config.js';
import { UsersService } from '../../users/users.service.js';

@Injectable()
export class TelegramAdminGuard {
  private readonly configuredAdminId?: bigint;

  constructor(
    private readonly users: UsersService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    const adminId = config.get('TELEGRAM_ADMIN_ID', { infer: true });
    this.configuredAdminId =
      adminId === undefined ? undefined : BigInt(adminId);
  }

  async canActivate(telegramId: bigint): Promise<boolean> {
    if (telegramId !== this.configuredAdminId) {
      return false;
    }

    const user = await this.users.findByTelegramId(telegramId);

    return user?.role === UserRole.ADMIN && !user.isBlocked;
  }
}
