import { expect, test } from "@playwright/test";
import { mockBluetoothTicketPrinter, readMockBluetoothTicketPrinter } from "./helpers/foodMocks";

test("authorized kitchen station connects, enables auto-print, and prints one claimed ticket", async ({ page }) => {
  await mockBluetoothTicketPrinter(page);
  let enabled = false;
  let claimed = false;
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/session") {
      await route.fulfill({ json: { authenticated: true, role: "staff", displayName: "Reception", username: "reception", permissions: { canManageKitchenAutoPrint: true } } });
      return;
    }
    if (url.pathname === "/api/food/kitchen") {
      const body = JSON.parse(route.request().postData() || "{}") as Record<string, unknown>;
      if (body.action === "listOrders") { await route.fulfill({ json: { success: true, data: { orders: [], isBusy: false } } }); return; }
      if (body.action === "getMenuItems") { await route.fulfill({ json: { success: true, data: { items: [], categories: [], kannadaPrint: false, kannadaDisplay: false, approvalInKitchen: false } } }); return; }
      if (body.action === "getAutoPrintStatus" || body.action === "enableAutoPrint") {
        await route.fulfill({ json: { success: true, data: { station: enabled || body.action === "enableAutoPrint" ? { state: "active", deviceLabel: "Chrome on test", printerName: "E2E Kitchen Printer", ownerDisplayName: "Reception", leaseVersion: 1, isCurrentDevice: true, pausedReason: "" } : null, handoff: null, reviewCount: 0 } } });
        if (body.action === "enableAutoPrint") enabled = true;
        return;
      }
      if (body.action === "claimNextAutoPrintJob") {
        const data = !claimed ? { id: "ticket-1", ticket: { orderNumber: "AUTO-1", guestName: "Kitchen Guest", guestType: "walkin", items: [{ name: "Dosa", quantity: 1 }], createdAt: "2026-12-15T10:00:00.000Z" } } : null;
        claimed = true;
        await route.fulfill({ json: { success: true, data } });
        return;
      }
      await route.fulfill({ json: { success: true, data: {} } });
      return;
    }
    await route.fulfill({ json: {} });
  });
  await page.goto("/kitchen");
  await expect(page.getByRole("heading", { name: "Kitchen" })).toBeVisible();
  const control = page.getByRole("switch", { name: "Automatic kitchen-ticket printing" });
  await expect(control).toBeVisible();
  await control.click();
  await expect.poll(async () => (await readMockBluetoothTicketPrinter(page)).chunks.length).toBeGreaterThan(0);
});
