export const USDT_EVIDENCE_POLICY = Symbol('USDT_EVIDENCE_POLICY');

export interface UsdtEvidencePolicy {
  requireTransactionHash: true;
  requireScreenshot: true;
}

/** Owner decision 15.11.2026: TXID and a transfer screenshot, both required. */
export const APPROVED_USDT_EVIDENCE_POLICY: UsdtEvidencePolicy = {
  requireTransactionHash: true,
  requireScreenshot: true,
};
