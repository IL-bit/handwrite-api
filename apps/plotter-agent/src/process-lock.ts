import { mkdir, open, readFile, rm, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';

export class AgentProcessLock {
  private handle: FileHandle | null = null;
  private readonly path: string;

  constructor(dataDirectory: string) {
    this.path = join(dataDirectory, 'agent.lock');
  }

  async acquire(): Promise<void> {
    await mkdir(join(this.path, '..'), { recursive: true, mode: 0o700 });
    try {
      await this.create();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        const owner = Number(
          await readFile(this.path, 'utf8').catch(() => '0'),
        );
        if (Number.isSafeInteger(owner) && owner > 0 && this.isAlive(owner)) {
          throw new Error('Another plotter agent process is already running');
        }
        await rm(this.path, { force: true });
        await this.create();
        return;
      }
      throw error;
    }
  }

  async release(): Promise<void> {
    await this.handle?.close();
    this.handle = null;
    await rm(this.path, { force: true });
  }

  private async create(): Promise<void> {
    this.handle = await open(this.path, 'wx', 0o600);
    await this.handle.writeFile(String(process.pid));
    await this.handle.sync();
  }

  private isAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  }
}
