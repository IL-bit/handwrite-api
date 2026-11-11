import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export class ArtifactDownloader {
  constructor(private readonly dataDirectory: string) {}

  async save(
    response: Response,
    assignmentId: string,
    artifactId: string,
    expectedSize: number,
    expectedChecksum: string,
  ): Promise<string> {
    if (response.body === null) throw new Error('EMPTY_ARTIFACT_RESPONSE');
    const base = resolve(this.dataDirectory, 'cache', assignmentId);
    const target = resolve(base, artifactId);
    if (!target.startsWith(`${base}\\`) && !target.startsWith(`${base}/`)) {
      throw new Error('UNSAFE_ARTIFACT_PATH');
    }
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    const temporary = `${target}.${randomUUID()}.partial`;
    const file = await open(temporary, 'wx', 0o600);
    const hash = createHash('sha256');
    let size = 0;
    try {
      for await (const chunk of response.body) {
        const buffer = Buffer.from(chunk);
        size += buffer.length;
        if (size > expectedSize) throw new Error('ARTIFACT_SIZE_LIMIT');
        hash.update(buffer);
        await file.write(buffer);
      }
      await file.sync();
      if (size !== expectedSize || hash.digest('hex') !== expectedChecksum) {
        throw new Error('ARTIFACT_CHECKSUM_MISMATCH');
      }
    } catch (error) {
      await file.close();
      await rm(temporary, { force: true });
      throw error;
    }
    await file.close();
    await rename(temporary, target);
    return target;
  }
}
