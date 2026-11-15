import { jest } from '@jest/globals';
import { CATALOG_BOOTSTRAP_MANIFEST } from './catalog-bootstrap.manifest.js';
import { CatalogBootstrapService } from './catalog-bootstrap.service.js';

function service(prisma: Record<string, unknown> = {}) {
  return new CatalogBootstrapService(
    prisma as never,
    { ensureSystemResources: jest.fn() } as never,
    {} as never,
    {} as never,
  );
}

describe('CatalogBootstrapService release identity', () => {
  it('uses the canonical versioned manifest without pricing environment values', () => {
    const identity = service().releaseIdentity();

    expect(identity.release).toBe(CATALOG_BOOTSTRAP_MANIFEST.release);
    expect(identity.manifestChecksum).toMatch(/^[a-f0-9]{64}$/u);
    expect(CATALOG_BOOTSTRAP_MANIFEST.tools).toHaveLength(1);
    expect(CATALOG_BOOTSTRAP_MANIFEST.media).toHaveLength(4);
  });

  it('does not mutate data when the release marker matches', async () => {
    const identity = service().releaseIdentity();
    const findUnique = jest.fn().mockResolvedValue({ value: identity });
    const bootstrap = service({
      systemMetadata: { findUnique },
    });

    await expect(bootstrap.reconcile(1n)).resolves.toEqual({
      changed: false,
      pricingPublished: false,
    });
    expect(findUnique).toHaveBeenCalledTimes(1);
  });
});
