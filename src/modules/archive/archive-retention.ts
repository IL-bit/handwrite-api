export function calculateDeleteAfter(
  firstDownloadedAt: Date,
  retentionHours: number,
): Date {
  if (!Number.isSafeInteger(retentionHours) || retentionHours !== 48) {
    throw new Error('ARCHIVE_INVALID_RETENTION_POLICY');
  }
  return new Date(firstDownloadedAt.getTime() + retentionHours * 3_600_000);
}

export function isDeleteEligible(input: {
  firstDownloadedAt: Date | null;
  deleteAfter: Date | null;
  now: Date;
  activeDownloads: number;
}): boolean {
  return (
    input.firstDownloadedAt !== null &&
    input.deleteAfter !== null &&
    input.deleteAfter.getTime() <= input.now.getTime() &&
    input.activeDownloads === 0
  );
}
