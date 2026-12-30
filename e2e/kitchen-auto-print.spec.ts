import { expect, test } from "@playwright/test";
import { mockBluetoothTicketPrinter, readMockBluetoothTicketPrinter } from "./helpers/foodMocks";

for (const admin of [false, true]) test(admin ? "reception prints while viewing Dashboard" : "standalone kitchen prints a claimed ticket", async ({ page }) => {
  await mockBluetoothTicketPrinter(page);
  if (admin) await page.clock.install();
  const renewals: unknown[] = [];
  let ready = !admin;
  let enabled = false;
  let claimed = false;
  let statusFails = false;
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/session") {
      await route.fulfill({ json: { authenticated: true, role: "staff", displayName: "Reception", username: "reception", permissions: { canManageKitchenAutoPrint: true, canViewFoodOrders: true, canViewDashboard: true } } });
      return;
    }
    if (url.pathname === "/api/food/kitchen") {
      const body = JSON.parse(route.request().postData() || "{}") as Record<string, unknown>;
      if (body.action === "getAutoPrintStatus" && statusFails) {
        await route.fulfill({ status: 503, json: { error: "Printer status unavailable" } });
        return;
      }
      if (body.action === "listOrders") { await route.fulfill({ json: { success: true, data: { orders: [], isBusy: false } } }); return; }
      if (body.action === "getMenuItems") { await route.fulfill({ json: { success: true, data: { items: [], categories: [], kannadaPrint: false, kannadaDisplay: false, approvalInKitchen: false } } }); return; }
      if (body.action === "getAutoPrintStatus" || body.action === "enableAutoPrint") {
        await route.fulfill({ json: { success: true, data: { station: enabled || body.action === "enableAutoPrint" ? { state: "active", deviceLabel: "Chrome on test", printerName: "E2E Kitchen Printer", ownerDisplayName: "Reception", ownerUsername: "reception", leaseVersion: 1, isCurrentDevice: true, pausedReason: "" } : null, handoff: null, reviewCount: 0 } } });
        if (body.action === "enableAutoPrint") enabled = true;
        return;
      }
      if (body.action === "renewAutoPrintLease") renewals.push(body.leaseVersion);
      if (body.action === "disableAutoPrint") enabled = false;
      if (body.action === "claimNextAutoPrintJob") {
        const data = ready && !claimed ? { id: "ticket-1", ticket: { orderNumber: "AUTO-1", guestName: "Kitchen Guest", guestType: "walkin", items: [{ name: "Dosa", quantity: 1 }], createdAt: "2026-12-15T10:00:00.000Z" } } : null;
        claimed = ready;
        await route.fulfill({ json: { success: true, data } });
        return;
      }
      await route.fulfill({ json: { success: true, data: {} } });
      return;
    }
    await route.fulfill({ json: {} });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(admin ? "/admin" : "/kitchen");
  if (admin) {
    await page.getByRole("button", { name: "Food Orders", exact: true }).click();
    await page.getByRole("button", { name: "Active Orders", exact: true }).click();
  } else {
    await expect(page.getByRole("heading", { name: "Kitchen" })).toBeVisible();
  }
  const control = page.getByRole("button", { name: "Automatic kitchen-ticket printing" });
  await expect(control).toBeVisible();
  statusFails = !admin;
  await control.click();
  if (!admin) {
    await expect(page.getByRole("dialog")).toContainText("Could not load printer status");
    await expect(page.getByRole("button", { name: "Connect printer and enable" })).toHaveCount(0);
    statusFails = false;
    await page.getByRole("button", { name: "Retry printer status" }).click();
  }
  await expect(page.getByRole("dialog")).toContainText("No active printer.");
  expect(enabled).toBe(false);
  if (!admin) {
    await page.evaluate(() => {
      const original = navigator.bluetooth.requestDevice.bind(navigator.bluetooth);
      navigator.bluetooth.requestDevice = async (...args) => {
        navigator.bluetooth.requestDevice = original;
        throw new DOMException("User cancelled", "NotFoundError");
      };
    });
    await page.getByRole("button", { name: "Connect printer and enable" }).click();
    await expect(page.getByRole("dialog")).toContainText("No printer selected. Auto-print remains off.");
    expect(enabled).toBe(false);
    await expect(page.getByText("Could not change auto-print", { exact: true })).toHaveCount(0);
  }
  await page.getByRole("button", { name: "Connect printer and enable" }).click();
  await expect(page.getByRole("dialog")).toContainText("Reception");
  const chooserRequests = (await readMockBluetoothTicketPrinter(page)).chooserRequests as Array<{ acceptAllDevices?: boolean; filters?: unknown[] }>;
  expect(chooserRequests.at(-1)?.acceptAllDevices).toBe(true);
  expect(chooserRequests.at(-1)?.filters).toBeUndefined();
  await page.keyboard.press("Escape");
  if (admin) {
    await expect(control).toContainText("Auto-print On");
    await page.getByRole("button", { name: "Dashboard", exact: true }).click();
    await expect(control).toHaveCount(0);
    await page.clock.fastForward(46_000);
    await expect.poll(() => renewals).toEqual([1]);
    ready = true;
  }
  await expect.poll(async () => (await readMockBluetoothTicketPrinter(page)).chunks.length, { timeout: 12000 }).toBeGreaterThan(0);
  if (!admin) {
    await control.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByRole("dialog")).toContainText("Reception");
    await expect(page.getByRole("dialog")).toContainText("E2E Kitchen Printer");
    await expect(page.getByRole("dialog")).toContainText("already printing may finish");
    await page.getByRole("button", { name: "Turn off auto-print", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText("No active printer.");
  }
});

test("retries a transient kitchen order fetch instead of showing an unavailable board", async ({ page }) => {
  let listAttempts = 0;
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/session") {
      await route.fulfill({ json: { authenticated: true, role: "staff", displayName: "Kitchen", username: "kitchen", permissions: { canManageKitchenAutoPrint: true, canViewFoodOrders: true } } });
      return;
    }
    if (url.pathname === "/api/food/kitchen") {
      const body = JSON.parse(route.request().postData() || "{}") as Record<string, unknown>;
      if (body.action === "listOrders") {
        listAttempts += 1;
        if (listAttempts === 1) {
          await route.abort("failed");
          return;
        }
        await route.fulfill({ json: { success: true, data: {
          orders: [{ id: 1, orderNumber: "RETRY-1", guestType: "walkin", guestName: "Retry guest", guestPhone: "", roomInfo: "", tableNumber: "", specialInstructions: "", subtotal: 100, tax: 0, total: 100, status: "placed", createdBy: "guest", createdAt: new Date().toISOString(), items: [{ id: 1, menuItemId: 1, itemName: "Tea", itemPrice: 100, quantity: 1, lineTotal: 100, status: "active", tags: "[]" }], hasModifications: false }],
          isBusy: false,
        } } });
        return;
      }
      if (body.action === "getMenuItems") {
        await route.fulfill({ json: { success: true, data: { items: [], categories: [], kannadaPrint: false, kannadaDisplay: false, approvalInKitchen: false } } });
        return;
      }
      if (body.action === "getAutoPrintStatus") {
        await route.fulfill({ json: { success: true, data: { station: null, handoff: null, reviewCount: 0 } } });
        return;
      }
      await route.fulfill({ json: { success: true, data: {} } });
      return;
    }
    await route.fulfill({ json: {} });
  });

  await page.goto("/kitchen");
  await expect(page.getByRole("heading", { name: "Kitchen" })).toBeVisible();
  await expect(page.getByText("#RETRY-1", { exact: true }).first()).toBeVisible({ timeout: 8_000 });
  expect(listAttempts).toBeGreaterThanOrEqual(2);
  await expect(page.getByText("Kitchen orders unavailable", { exact: true })).toHaveCount(0);
});
