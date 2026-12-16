import { expect, test, type Page } from "@playwright/test";

const link = "/admin?section=management&tab=serverSync";
const server = { online: true, records: 20, build: "fixture", lastSeen: null };
const conflict = {
  id: 1, tableName: "bookings", syncId: "fixture-1", conflictType: "update_update",
  cloudData: JSON.stringify({ status: "confirmed", contact: "private-value" }),
  piData: JSON.stringify({ status: "pending", note: { text: "private-value" } }),
};

async function mockSync(page: Page, role = "admin") {
  const state = {
    statusError: false, conflictError: false, resolveError: false,
    conflicts: [conflict], requests: [] as { action: string; resolution?: string; conflictId?: number }[],
  };
  await page.route("**/api/**", async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/api/auth/session") {
      return route.fulfill({ json: { authenticated: true, username: "fixture", role, permissions: { canViewManagement: true } } });
    }
    if (path !== "/api/sync" || req.method() !== "POST") return route.fulfill({ json: {} });
    const body = req.postDataJSON();
    state.requests.push(body);
    if (body.action === "status") {
      if (state.statusError) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ json: { status: { cloudflare: server, pi: server, internetConnected: true,
        primaryServer: "cloudflare", recordsPulled: 0, recordsPushed: 0, conflicts: state.conflicts.length,
        lastSync: null, pendingChanges: 0, autoSync: false } } });
    }
    if (body.action === "getConflicts") {
      if (state.conflictError) return route.fulfill({ status: 500, json: {} });
      return route.fulfill({ json: { conflicts: state.conflicts } });
    }
    if (body.action === "resolveConflict" || body.action === "resolveAll") {
      if (state.resolveError) return route.fulfill({ status: 503, json: {} });
      state.conflicts = [];
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { logs: [] } });
  });
  return state;
}

for (const width of [390, 1440]) {
  test(`Server Sync renders serialized conflicts on open and refresh at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await mockSync(page);
    state.conflicts = Array.from({ length: 15 }, (_, i) => ({
      ...conflict, id: i + 1, syncId: "fixture-" + (i + 1), piData: i === 14 ? "invalid" : conflict.piData,
    }));
    await page.goto(link);
    await expect(page.getByText("15 unresolved")).toBeVisible();
    await page.reload();
    await expect(page.getByText("15 unresolved")).toBeVisible();
    await expect(page.getByText("confirmed", { exact: true })).toHaveCount(15);
    await expect(page.getByText(/Manual review required/)).toBeVisible();
    await expect(page.getByText(/private-value/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Use Pi", exact: true })).toHaveCount(14);
    await expect(page.getByText(/Resolve All:/)).toHaveCount(0);
    expect(state.requests.every(r => ["status", "getConflicts", "getSyncLog", "getFailoverStatus"].includes(r.action))).toBe(true);
  });
}

test("failed reads retry in place without displaying invented status or false success", async ({ page }) => {
  const state = await mockSync(page);
  state.statusError = state.conflictError = true;
  await page.goto(link);
  await expect(page.getByText(/Could not load server status/)).toBeVisible();
  await expect(page.getByText(/abc1234/)).toHaveCount(0);
  state.statusError = false;
  await page.getByRole("button", { name: "Retry status" }).click();
  await expect(page.getByText("Could not load conflicts.")).toBeVisible();
  await expect(page.getByText("No conflicts")).toHaveCount(0);
  state.conflictError = false;
  await page.getByRole("button", { name: "Retry conflicts" }).click();
  await expect(page.getByText("1 unresolved")).toBeVisible();
  await expect(page).toHaveURL(/tab=serverSync/);
});

test("resolution requires confirmation and reports failure without clearing conflicts", async ({ page }) => {
  const state = await mockSync(page);
  state.resolveError = true;
  await page.goto(link);
  const cloud = page.getByRole("button", { name: "Use Cloud", exact: true });
  page.once("dialog", d => d.dismiss());
  await cloud.click();
  expect(state.requests.some(r => r.action === "resolveConflict")).toBe(false);
  page.once("dialog", d => d.accept());
  await cloud.click();
  await expect(page.getByText(/Could not confirm resolution/)).toBeVisible();
  expect(state.requests.find(r => r.action === "resolveConflict")).toMatchObject({ conflictId: 1, resolution: "accept_cloud" });
  state.resolveError = false;
  page.once("dialog", d => d.accept());
  await page.getByRole("button", { name: "Resolve All: Use Pi" }).click();
  await expect(page.getByText("No conflicts")).toBeVisible();
  expect(state.requests.find(r => r.action === "resolveAll")?.resolution).toBe("accept_pi");
});

test("non-admin cannot open Server Sync by URL", async ({ page }) => {
  const state = await mockSync(page, "staff");
  await page.goto(link);
  await expect(page.getByRole("button", { name: "Management", exact: true })).toBeVisible();
  await expect(page.getByText("Connection Status")).toHaveCount(0);
  expect(state.requests.some(r => r.action === "getConflicts")).toBe(false);
});
