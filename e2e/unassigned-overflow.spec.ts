import { expect, test } from "@playwright/test";

for (const width of [390, 1280]) {
  test(`OTA booking can overflow two doubles into four singles at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 });
    let signedIn = false;
    let assigned: number[] | null = null;
    await page.route("**/api/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/auth/session") return route.fulfill(signedIn ? { json: { authenticated: true, role: "admin", username: "desk", permissions: {} } } : { status: 401, json: { authenticated: false } });
      if (url.pathname === "/api/auth/login") {
        signedIn = true;
        return route.fulfill({ json: { role: "admin", username: "desk", permissions: {} } });
      }
      const body = route.request().postDataJSON?.() as { action?: string; bedIds?: number[] } | undefined;
      if (url.pathname === "/api/admin/bookings" && body?.action === "auth") return route.fulfill({ json: { role: "admin", permissions: {} } });
      if (url.pathname === "/api/admin/bookings" && body?.action === "getCalendarData") return route.fulfill({ json: { bookings: [], assignments: [], dorms: [] } });
      if (url.pathname === "/api/admin/bookings" && body?.action === "getUnassigned") return route.fulfill({ json: { bookings: [{
        id: 42, guestName: "Raki Rakesh", platform: "Booking.com", source: "channel_manager",
        checkinDate: "2026-12-28", checkoutDate: "2026-12-29", persons: 4,
        roomType: "double-a, double-b", requestedBedCount: 4, requestedUnitCount: 2,
        requestedRoomCodes: ["double-a", "double-b"], requestedDormIds: [1, 2], requestedDormNames: ["Double A", "Double B"],
        requestedNeedLabels: "2 double rooms", requestedNeeds: [{ dormId: 1, count: 2, units: 1, name: "Double A" }, { dormId: 2, count: 2, units: 1, name: "Double B" }],
      }], pendingWebsiteReservations: [] } });
      if (url.pathname === "/api/admin/bookings" && body?.action === "getAvailableBeds") return route.fulfill({ json: { units: [11, 12, 13, 14].map((id) => ({
        key: `single:${id}`, label: `SINGLE ${id}`, dormId: 3, dormName: "Singles", type: "Single", capacity: 1, bedIds: [id], pool: "offline",
      })) } });
      if (url.pathname === "/api/admin/bookings" && body?.action === "assignBeds") {
        assigned = body.bedIds || [];
        return route.fulfill({ json: { success: true, assigned: ["Singles/SINGLE 11", "Singles/SINGLE 12", "Singles/SINGLE 13", "Singles/SINGLE 14"] } });
      }
      return route.fulfill({ json: {} });
    });

    await page.goto("/admin?section=bookings");
    await page.locator("#admin-user").fill("desk");
    await page.locator("#admin-pw").fill("test-only");
    await page.getByRole("button", { name: "Login" }).click();
    await page.getByRole("button", { name: /Unassigned/ }).click();
    await page.getByRole("button", { name: "Assign", exact: true }).click();
    for (const id of [11, 12, 13]) {
      await page.getByRole("button", { name: `SINGLE ${id} off` }).click();
      await expect(page.getByRole("button", { name: /Assign .*guest capacity/ })).toBeDisabled();
    }
    await page.getByRole("button", { name: "SINGLE 14 off" }).click();
    const assignButton = page.getByRole("button", { name: /Assign 4\/4 guest capacity/ });
    await expect(assignButton).toBeEnabled();
    await assignButton.click();
    await expect.poll(() => assigned).toEqual([11, 12, 13, 14]);
  });
}
