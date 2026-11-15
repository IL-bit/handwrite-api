import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PaymentMethod } from '../../generated/prisma/enums.js';
import type { PrismaService } from '../../database/prisma.service.js';
import {
  PaymentMethodConfigService,
  TRC20_NETWORK,
  hasRequiredDetails,
} from '../payments/settings/payment-method-config.service.js';

/** Legacy env-based snapshot (invoices issued before the admin settings). */
export interface BankCardDetailsSnapshotV1 {
  method: 'BANK_CARD';
  cardNumber: string;
  recipient?: string;
  instructionVersion: 1;
}

export interface UsdtDetailsSnapshotV1 {
  method: 'USDT_TRC20';
  network: 'TRC20';
  walletAddress: string;
  instructionVersion: 1;
}

export interface BankCardDetailsSnapshot {
  method: 'BANK_CARD';
  cardNumber: string;
  recipient?: string;
  bankName?: string;
  clientNote?: string;
  configId: string;
  configVersion: number;
  instructionVersion: 2;
}

export interface UsdtDetailsSnapshot {
  method: 'USDT_TRC20';
  network: 'TRC20';
  walletAddress: string;
  clientNote?: string;
  configId: string;
  configVersion: number;
  instructionVersion: 2;
}

/** Normalized view of a v1 or v2 snapshot for client and admin screens. */
export interface PaymentDetailsView {
  method: PaymentMethod | null;
  instructionVersion: 1 | 2 | null;
  cardNumber: string | null;
  recipient: string | null;
  bankName: string | null;
  walletAddress: string | null;
  network: string | null;
  clientNote: string | null;
  configId: string | null;
  configVersion: number | null;
}

type Client = Prisma.TransactionClient | PrismaService;

function readString(record: Record<string, unknown>, key: string) {
  const value = record[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Reads both `instructionVersion: 1` (env) and `2` (versioned config). */
export function readPaymentDetailsSnapshot(value: unknown): PaymentDetailsView {
  const record =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const method =
    record.method === PaymentMethod.BANK_CARD ||
    record.method === PaymentMethod.USDT_TRC20
      ? record.method
      : null;
  const instructionVersion =
    record.instructionVersion === 1 || record.instructionVersion === 2
      ? record.instructionVersion
      : null;
  return {
    method,
    instructionVersion,
    cardNumber: readString(record, 'cardNumber'),
    recipient: readString(record, 'recipient'),
    bankName: readString(record, 'bankName'),
    walletAddress: readString(record, 'walletAddress'),
    network: readString(record, 'network'),
    clientNote: readString(record, 'clientNote'),
    configId: readString(record, 'configId'),
    configVersion:
      typeof record.configVersion === 'number' &&
      Number.isSafeInteger(record.configVersion)
        ? record.configVersion
        : null,
  };
}

@Injectable()
export class PaymentDetailsProvider {
  constructor(private readonly configs: PaymentMethodConfigService) {}

  /**
   * Reads the ACTIVE version through `client`, so the snapshot is taken in
   * the same transaction that moves the invoice DRAFT → ISSUED.
   */
  async getBankCard(client?: Client): Promise<BankCardDetailsSnapshot> {
    const config = await this.configs.getActive(
      PaymentMethod.BANK_CARD,
      client,
    );
    if (
      config === null ||
      !config.enabled ||
      !hasRequiredDetails(config) ||
      config.cardNumber === null ||
      !this.configs.isBankFlowTechnicallyAllowed()
    ) {
      throw new ServiceUnavailableException('Bank payment is not configured');
    }
    return {
      method: 'BANK_CARD',
      cardNumber: config.cardNumber,
      ...(config.cardRecipient === null
        ? {}
        : { recipient: config.cardRecipient }),
      ...(config.cardBankName === null
        ? {}
        : { bankName: config.cardBankName }),
      ...(config.clientNote === null ? {} : { clientNote: config.clientNote }),
      configId: config.id,
      configVersion: config.version,
      instructionVersion: 2,
    };
  }

  async getUsdt(client?: Client): Promise<UsdtDetailsSnapshot> {
    const config = await this.configs.getActive(
      PaymentMethod.USDT_TRC20,
      client,
    );
    if (
      config === null ||
      !config.enabled ||
      !hasRequiredDetails(config) ||
      config.walletAddress === null
    ) {
      throw new ServiceUnavailableException('USDT payment is not configured');
    }
    return {
      method: 'USDT_TRC20',
      network: TRC20_NETWORK,
      walletAddress: config.walletAddress,
      ...(config.clientNote === null ? {} : { clientNote: config.clientNote }),
      configId: config.id,
      configVersion: config.version,
      instructionVersion: 2,
    };
  }
}
