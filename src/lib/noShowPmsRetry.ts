export const MAX_NO_SHOW_PMS_ATTEMPTS = 5;

const RETRY_DELAYS_MS = [15 * 60_000, 60 * 60_000, 4 * 60 * 60_000, 24 * 60 * 60_000];

/** Aiosell's no-show endpoint is idempotent for a matching reservation. */
export function isRetryableNoShowPmsFailure(httpStatus?: number): boolean {
  return httpStatus === 0 || httpStatus === 408 || httpStatus === 429 || (httpStatus != null && httpStatus >= 500);
}

export function nextNoShowPmsRetryAt(attemptCount: number, httpStatus: number | undefined, attemptedAt: Date): string {
  if (!isRetryableNoShowPmsFailure(httpStatus) || attemptCount >= MAX_NO_SHOW_PMS_ATTEMPTS) return "";
  const delay = RETRY_DELAYS_MS[attemptCount - 1];
  return new Date(attemptedAt.getTime() + delay).toISOString();
}
