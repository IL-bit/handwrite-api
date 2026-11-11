import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const signatures = [
  ['Telegram bot token', /\b\d{8,12}:[A-Za-z0-9_-]{35}\b/u],
  ['AWS access key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/u],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/u],
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u],
];

function containsSecret(content) {
  return signatures.find(([, pattern]) => pattern.test(content))?.[0];
}

const files = execFileSync('git', ['ls-files', '-z'], {
  encoding: 'utf8',
})
  .split('\0')
  .filter(Boolean);

const findings = [];
for (const file of files) {
  if (!existsSync(file)) continue;
  const content = readFileSync(file);
  if (content.includes(0)) continue;
  const signature = containsSecret(content.toString('utf8'));
  if (signature !== undefined) findings.push(`${file}: ${signature}`);
}

const history = execFileSync(
  'git',
  ['log', '--all', '--full-history', '-p', '--no-ext-diff', '--', '.'],
  { encoding: 'utf8', maxBuffer: 200 * 1024 * 1024 },
);
const historySignature = containsSecret(history);
if (historySignature !== undefined)
  findings.push(`Git history: ${historySignature}`);

if (findings.length > 0) {
  process.stderr.write(`Potential secrets found:\n${findings.join('\n')}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write('No supported secret signatures found\n');
}
