import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { UsersModule } from '../users/users.module.js';
import { BotController } from './bot.controller.js';
import { BotService } from './bot.service.js';
import { TelegramAdminGuard } from './guards/telegram-admin.guard.js';
import { TelegramTransport } from './telegram.transport.js';

@Module({
  imports: [DatabaseModule, UsersModule],
  controllers: [BotController],
  providers: [BotService, TelegramAdminGuard, TelegramTransport],
  exports: [BotService],
})
export class BotModule {}
