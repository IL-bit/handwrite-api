import { PlotterTokenService } from './token.service.js';

describe('PlotterTokenService', () => {
  const service = new PlotterTokenService();

  it('issues high entropy tokens and stores only deterministic hashes', () => {
    const first = service.issue('agt');
    const second = service.issue('agt');

    expect(first.token).toMatch(/^agt_[A-Za-z0-9_-]{43}$/);
    expect(first.token).not.toBe(second.token);
    expect(first.hash).toHaveLength(64);
    expect(service.matches(first.token, first.hash)).toBe(true);
    expect(service.matches(second.token, first.hash)).toBe(false);
  });
});
