import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db/queries", () => ({ getSetting: vi.fn().mockResolvedValue("") }));

const originalEnv = { ...process.env };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  process.env = { ...originalEnv };
});

describe("Drive upload sharing", () => {
  it("shares one OAuth refresh across concurrent Drive uploads", async () => {
    process.env.GOOGLE_OAUTH_CLIENT_ID = "client";
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = "secret";
    process.env.GOOGLE_OAUTH_REFRESH_TOKEN = "refresh";
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "token" }), { status: 200 });
      }
      if (url.includes("upload/drive")) return new Response(JSON.stringify({ id: "file-id" }), { status: 200 });
      if (url.includes("/permissions")) return new Response(null, { status: 200 });
      throw new Error(`Unexpected request: ${url}`);
    }));

    const { driveUploadFile } = await import("@/lib/googleApiFetch");
    await Promise.all(Array.from({ length: 5 }, (_, index) => driveUploadFile(`id-${index}.jpg`, "image/jpeg", new ArrayBuffer(1))));
    expect(fetch).toHaveBeenCalledTimes(11);
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === "https://oauth2.googleapis.com/token")).toHaveLength(1);
  });

  it("fails instead of returning a private link when public sharing is rejected", async () => {
    process.env.GOOGLE_OAUTH_CLIENT_ID = "client";
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = "secret";
    process.env.GOOGLE_OAUTH_REFRESH_TOKEN = "refresh";
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "token" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "file-id" }), { status: 200 }))
      .mockResolvedValueOnce(new Response("blocked", { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 })));

    const { driveUploadFile } = await import("@/lib/googleApiFetch");
    await expect(driveUploadFile("id.jpg", "image/jpeg", new ArrayBuffer(1))).rejects.toThrow("Drive sharing failed (403)");
    expect(fetch).toHaveBeenLastCalledWith(expect.stringContaining("/files/file-id"), expect.objectContaining({ method: "DELETE" }));
  });
});
