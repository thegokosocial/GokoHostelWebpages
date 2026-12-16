import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:3000",
    browserName: "chromium",
  },
  webServer: {
    // Request-count assertions need production effects, without dev replays.
    command: process.env.GOKO_E2E_PREBUILT === "1"
      ? "npm run start -- --hostname 127.0.0.1"
      : "npm run build && npm run start -- --hostname 127.0.0.1",
    url: "http://127.0.0.1:3000/admin",
    reuseExistingServer: !process.env.CI,
    timeout: 240_000,
    env: { NEXT_PUBLIC_GOKO_RUNTIME: "cloudflare", GOKO_PLAYWRIGHT: "1" },
  },
});
