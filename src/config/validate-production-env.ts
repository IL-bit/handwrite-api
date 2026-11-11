import { validateEnvironment } from './env.validation.js';

try {
  const config = validateEnvironment(process.env);
  if (config.NODE_ENV !== 'production') {
    throw new Error('NODE_ENV must be production');
  }
  process.stdout.write('Production environment is valid\n');
} catch (error) {
  const message = error instanceof Error ? error.message : 'Unknown error';
  process.stderr.write(`Production environment is invalid: ${message}\n`);
  process.exitCode = 1;
}
