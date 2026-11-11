import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { ArtifactDownloader } from '../src/artifacts/downloader.js';

describe('ArtifactDownloader', () => {
  let directory: string;

  beforeEach(async () => {
    const testRoot = join(process.cwd(), 'tmp');
    await mkdir(testRoot, { recursive: true });
    directory = await mkdtemp(join(testRoot, 'plotter-download-test-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('atomically publishes only checksum-verified content', async () => {
    const body = Buffer.from('G21\n');
    const checksum = createHash('sha256').update(body).digest('hex');
    const downloader = new ArtifactDownloader(directory);
    const response = new Response(body);

    const path = await downloader.save(
      response,
      'assignment-1',
      'artifact-1',
      body.length,
      checksum,
    );

    await expect(readFile(path)).resolves.toEqual(body);
  });

  it('deletes partial content after checksum mismatch', async () => {
    const body = Buffer.from('G21\n');
    const downloader = new ArtifactDownloader(directory);

    await expect(
      downloader.save(
        new Response(body),
        'assignment-1',
        'artifact-1',
        body.length,
        '0'.repeat(64),
      ),
    ).rejects.toThrow('ARTIFACT_CHECKSUM_MISMATCH');
    await expect(
      readdir(join(directory, 'cache', 'assignment-1')),
    ).resolves.toEqual([]);
  });
});
