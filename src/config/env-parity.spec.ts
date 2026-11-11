import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AGENT_ENVIRONMENT_VARIABLE_NAMES } from '../../apps/plotter-agent/src/config.js';
import { ENVIRONMENT_VARIABLE_NAMES } from './env.validation.js';

function readExampleNames(path: string): string[] {
  return readFileSync(resolve(process.cwd(), path), 'utf8')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => line.split('=', 1)[0] ?? '')
    .sort();
}

describe('environment example parity', () => {
  it('keeps backend runtime schema and .env.example in sync', () => {
    expect(readExampleNames('.env.example')).toEqual(
      [...ENVIRONMENT_VARIABLE_NAMES].sort(),
    );
  });

  it('keeps agent runtime schema and .env.agent.example in sync', () => {
    expect(readExampleNames('.env.agent.example')).toEqual(
      [...AGENT_ENVIRONMENT_VARIABLE_NAMES].sort(),
    );
  });

  it('does not place secret examples in tracked env templates', () => {
    const backend = readFileSync(
      resolve(process.cwd(), '.env.example'),
      'utf8',
    );
    const agent = readFileSync(
      resolve(process.cwd(), '.env.agent.example'),
      'utf8',
    );
    for (const variable of [
      'TELEGRAM_BOT_TOKEN',
      'TELEGRAM_WEBHOOK_SECRET',
      'STORAGE_ACCESS_KEY_ID',
      'STORAGE_SECRET_ACCESS_KEY',
      'PAYMENT_CARD_NUMBER',
      'USDT_TRC20_WALLET',
    ]) {
      expect(backend).toMatch(new RegExp(`^${variable}=$`, 'mu'));
    }
    expect(agent).toMatch(/^PLOTTER_AGENT_CREDENTIAL=$/mu);
  });
});
