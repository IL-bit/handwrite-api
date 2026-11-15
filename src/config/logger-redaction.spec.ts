import pino from 'pino';
import { LOGGER_REDACT_PATHS } from './app.config.js';

describe('logger redaction', () => {
  it('redacts configured secret fields', () => {
    let output = '';
    const destination = {
      write(chunk: string) {
        output += chunk;
      },
    };
    const logger = pino(
      {
        redact: {
          paths: [...LOGGER_REDACT_PATHS],
          censor: '[REDACTED]',
        },
      },
      destination,
    );

    logger.info({
      password: 'top-secret-password',
      DATABASE_URL: 'postgresql://secret-database',
      TELEGRAM_BOT_TOKEN: 'telegram-bot-secret',
      TELEGRAM_WEBHOOK_SECRET: 'telegram-webhook-secret',
      credential: 'secret-agent-credential',
      PAYMENT_CARD_NUMBER: '4111111111111111',
      invoice: {
        paymentDetailsSnapshot: {
          cardNumber: '5555555555554444',
          walletAddress: 'TWalletInSnapshot000000000000000000',
        },
      },
      cardNumber: '4000056655665556',
      walletAddress: 'TTopLevelWallet0000000000000000000',
      card_number: '2223003122003222',
      wallet_address: 'TSnakeCaseWallet000000000000000000',
      patch: {
        cardNumber: '6011111111111117',
        walletAddress: 'TPatchWallet000000000000000000000',
      },
      req: {
        headers: {
          authorization: 'Bearer secret-token',
          cookie: 'session=secret-cookie',
        },
        body: {
          accessToken: 'secret-access-token',
          enrollmentToken: 'secret-enrollment-token',
          leaseToken: 'secret-lease-token',
        },
      },
    });

    expect(output).toContain('[REDACTED]');
    expect(output).not.toContain('top-secret-password');
    expect(output).not.toContain('secret-database');
    expect(output).not.toContain('secret-token');
    expect(output).not.toContain('secret-cookie');
    expect(output).not.toContain('secret-access-token');
    expect(output).not.toContain('secret-enrollment-token');
    expect(output).not.toContain('secret-lease-token');
    expect(output).not.toContain('telegram-bot-secret');
    expect(output).not.toContain('telegram-webhook-secret');
    expect(output).not.toContain('secret-agent-credential');
    expect(output).not.toContain('4111111111111111');
    expect(output).not.toContain('5555555555554444');
    for (const secret of [
      'TWalletInSnapshot',
      '4000056655665556',
      'TTopLevelWallet',
      '2223003122003222',
      'TSnakeCaseWallet',
      '6011111111111117',
      'TPatchWallet',
    ]) {
      expect(output).not.toContain(secret);
    }
  });
});
