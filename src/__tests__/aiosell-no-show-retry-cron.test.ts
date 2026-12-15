import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const retryFailedNoShowPmsSyncs = vi.hoisted(() => vi.fn());
vi.mock("@/lib/autoNoShow", () => ({ retryFailedNoShowPmsSyncs }));

import { POST } from "@/app/api/cron/aiosell-no-show-retries/route";

describe("scheduled Aiosell no-show retries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = "test-secret";
    retryFailedNoShowPmsSyncs.mockResolvedValue({ scanned: 1, attempted: 1, sent: 1, rescheduled: 0, exhausted: 0 });
  });

  it("rejects an unauthenticated schedule invocation", async () => {
    expect((await POST(new NextRequest("http://localhost/api/cron/aiosell-no-show-retries"))).status).toBe(401);
    expect(retryFailedNoShowPmsSyncs).not.toHaveBeenCalled();
  });

  it("runs the due retry queue with the cron secret", async () => {
    const response = await POST(new NextRequest("http://localhost/api/cron/aiosell-no-show-retries", {
      headers: { authorization: "Bearer test-secret" },
    }));
    expect(await response.json()).toEqual({ success: true, retries: { scanned: 1, attempted: 1, sent: 1, rescheduled: 0, exhausted: 0 } });
  });
});
