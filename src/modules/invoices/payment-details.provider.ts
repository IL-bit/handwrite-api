import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/app.config.js';

export interface BankCardDetailsSnapshot {
  method: 'BANK_CARD';
  cardNumber: string;
  recipient?: string;
  instructionVersion: 1;
}

export interface UsdtDetailsSnapshot {
  method: 'USDT_TRC20';
  network: 'TRC20';
  walletAddress: string;
  instructionVersion: 1;
}

@Injectable()
export class PaymentDetailsProvider {
  constructor(
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  getBankCard(): BankCardDetailsSnapshot {
    const cardNumber = this.config.get('PAYMENT_CARD_NUMBER', { infer: true });
    if (cardNumber === undefined) {
      throw new ServiceUnavailableException('Bank payment is not configured');
    }
    const recipient = this.config.get('PAYMENT_CARD_RECIPIENT', {
      infer: true,
    });
    return {
      method: 'BANK_CARD',
      cardNumber,
      ...(recipient === undefined ? {} : { recipient }),
      instructionVersion: 1,
    };
  }

  getUsdt(): UsdtDetailsSnapshot {
    const walletAddress = this.config.get('USDT_TRC20_WALLET', {
      infer: true,
    });
    if (walletAddress === undefined) {
      throw new ServiceUnavailableException('USDT payment is not configured');
    }
    return {
      method: 'USDT_TRC20',
      network: 'TRC20',
      walletAddress,
      instructionVersion: 1,
    };
  }
}
