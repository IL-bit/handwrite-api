import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentProcessLock } from '../src/process-lock.js';

describe('AgentProcessLock', () => {
  let directory: string;

  beforeEach(async () => {
    const testRoot = join(process.cwd(), 'tmp');
    await mkdir(testRoot, { recursive: true });
    directory = await mkdtemp(join(testRoot, 'plotter-lock-test-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('prevents two agent processes for one data directory', async () => {
    const first = new AgentProcessLock(directory);
    const second = new AgentProcessLock(directory);
    await first.acquire();

    await expect(second.acquire()).rejects.toThrow(
      'Another plotter agent process is already running',
    );
    await first.release();
  });

  it('recovers a stale lock without allowing two live owners', async () => {
    await writeFile(join(directory, 'agent.lock'), '999999999');
    const lock = new AgentProcessLock(directory);

    await expect(lock.acquire()).resolves.toBeUndefined();
    await lock.release();
  });
});
