import { expect, test } from "@playwright/test";

for (const width of [390, 1280]) {
  test(`daily inventory pools at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const user = { role: "staff", username: "inventory", permissions: { canManageInventory: true } };
    let allBlocked = false;
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === "/api/auth/session") return route.fulfill({ status: 401, json: { authenticated: false } });
      if (path === "/api/auth/login" || path === "/api/admin/checkins") return route.fulfill({ json: user });
      if (path !== "/api/admin/inventory") return route.fulfill({ json: {} });
      const { action, startDate, endDate } = request.postDataJSON();
      expect(request.method()).toBe("POST");
      expect(action).toBe("getInventoryGrid");
      const days = (Date.parse(endDate) - Date.parse(startDate)) / 86400000 + 1;
      expect([15, 30]).toContain(days);
      await route.fulfill({ json: {
        dorms: [{ id: 1, name: "North" }, { id: 2, name: "South" }],
        beds: Array.from({ length: 20 }, (_, id) => ({ id, dormId: id < 10 ? 1 : 2, bedId: String(id), type: "Single" })),
        blocks: allBlocked
          ? Array.from({ length: 20 }, (_, bedId) => ({ bedId, dormId: bedId < 10 ? 1 : 2, startDate, endDate }))
          : [{ dormId: 2, bedId: 12, startDate, endDate }],
        overrides: [{ dormId: 1, date: startDate, onlineAvailable: 6, channelId: null }],
        unassignedOta: allBlocked ? [] : [{ dormId: 1, date: startDate, rooms: 1 }],
        assignments: [], roomMappings: [], rates: [], ratePlans: [], bedConfigs: [],
      } });
    });
    await page.goto("/admin?section=inventory");
    await page.locator("#admin-user").fill(user.username);
    await page.locator("#admin-pw").fill("e2e-only-password");
    await page.getByRole("button", { name: "Login" }).click();
    const pools = page.getByText("OTA / Walk-in / Blocked", { exact: true }).locator("..").getByRole("img");
    await expect(pools).toHaveCount(15);
    await expect(pools.first()).toHaveText("14/4/1");
    await expect(pools.nth(1)).toHaveText("19/0/1");
    await expect(pools.last()).toHaveText("20/0/0");
    await page.getByRole("button", { name: "30d", exact: true }).click();
    await expect(pools).toHaveCount(30);
    await expect(pools.nth(14)).toHaveText("19/0/1");
    await expect(pools.first()).toHaveText("14/4/1");

    const available = page.getByText("Available", { exact: true }).locator("..").locator(":scope > div").nth(1);
    await expect(available).toHaveText("18");
    const refresh = page.getByRole("button", { name: "Refresh inventory" });
    allBlocked = true;
    await refresh.click();
    await expect(pools.first()).toHaveText("0/0/20");
    await expect(available).toHaveText("0");
    await expect(page.getByText("Booked / held", { exact: true })).toHaveCount(0);
    allBlocked = false;
    await refresh.click();
    await expect(pools.first()).toHaveText("14/4/1");
    await expect(available).toHaveText("18");
  });
}
