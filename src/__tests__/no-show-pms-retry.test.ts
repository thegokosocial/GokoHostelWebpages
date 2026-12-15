import { describe, expect, it } from "vitest";
import { MAX_NO_SHOW_PMS_ATTEMPTS, isRetryableNoShowPmsFailure, nextNoShowPmsRetryAt } from "@/lib/noShowPmsRetry";

describe("Aiosell no-show retry policy", () => {
  it("retries transient provider failures with bounded backoff", () => {
    const attemptedAt = new Date("2026-10-14T10:00:00.000Z");
    expect(isRetryableNoShowPmsFailure(500)).toBe(true);
    expect(isRetryableNoShowPmsFailure(0)).toBe(true);
    expect(nextNoShowPmsRetryAt(1, 500, attemptedAt)).toBe("2026-10-14T10:15:00.000Z");
    expect(nextNoShowPmsRetryAt(2, 500, attemptedAt)).toBe("2026-10-14T11:00:00.000Z");
    expect(nextNoShowPmsRetryAt(MAX_NO_SHOW_PMS_ATTEMPTS, 500, attemptedAt)).toBe("");
  });

  it("leaves permanent provider and configuration failures for manual review", () => {
    const attemptedAt = new Date("2026-10-14T10:00:00.000Z");
    expect(isRetryableNoShowPmsFailure(400)).toBe(false);
    expect(isRetryableNoShowPmsFailure(undefined)).toBe(false);
    expect(nextNoShowPmsRetryAt(1, 400, attemptedAt)).toBe("");
  });
});
