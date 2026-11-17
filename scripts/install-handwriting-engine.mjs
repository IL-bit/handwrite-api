// Installs the Python handwriting engine into handwriting-engine/.venv during
// the Railway build. The backend picks this interpreter up automatically
// (see HANDWRITING_PYTHON_PATH in src/config/env.validation.ts).
//
// Python itself comes from railpack.json (`packages.python`). Set
// HANDWRITING_BUILD_PYTHON to use another interpreter for the venv.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const enabled = (process.env.HANDWRITING_ENGINE_ENABLED ?? 'true')
  .trim()
  .toLowerCase();
if (enabled === 'false') {
  console.log(
    'HANDWRITING_ENGINE_ENABLED=false: skipping the handwriting engine install.',
  );
  process.exit(0);
}

const engine = resolve('handwriting-engine');
const venv = resolve(engine, '.venv');
const venvPython =
  process.platform === 'win32'
    ? resolve(venv, 'Scripts', 'python.exe')
    : resolve(venv, 'bin', 'python');

function run(command, args) {
  console.log(`> ${command} ${args.join(' ')}`);
  execFileSync(command, args, { stdio: 'inherit' });
}

function findPython() {
  const candidates = [process.env.HANDWRITING_BUILD_PYTHON, 'python3', 'python']
    .map((value) => value?.trim())
    .filter((value) => value !== undefined && value !== '');
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error(
    'Python is not available for the handwriting engine. Add it to railpack.json packages or set HANDWRITING_ENGINE_ENABLED=false.',
  );
}

try {
  if (!existsSync(venvPython)) {
    run(findPython(), ['-m', 'venv', venv]);
  }
  run(venvPython, [
    '-m',
    'pip',
    'install',
    '--disable-pip-version-check',
    '--no-cache-dir',
    '-r',
    resolve(engine, 'requirements.txt'),
  ]);
  // Same check as /health/ready: dependencies import and the template font exists.
  run(venvPython, [resolve(engine, 'worker.py'), 'health']);
  console.log(`Handwriting engine installed: ${venvPython}`);
} catch (error) {
  console.error(
    `Handwriting engine install failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}
