import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { Miniflare } from "miniflare";
import { drizzle } from "drizzle-orm/d1";
import { drizzle as sqliteDrizzle } from "drizzle-orm/better-sqlite3";
import SQLite from "better-sqlite3";
import { getTableConfig, SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { eq, SQL } from "drizzle-orm";
import { NextRequest } from "next/server";
import * as schema from "@/db/schema";

const state = vi.hoisted(() => ({ db: null as any }));
vi.mock("@/db", () => ({ getDb: () => state.db }));
vi.mock("@/lib/pushNotify", () => ({dispatchPush: vi.fn(),notificationFoodBody: () => "fixture"}));
vi.mock("@/lib/auth", () => ({ authenticateKitchen: async()=>({role:"admin",displayName:"Test"}), authenticateUser: async () => ({ role: "admin", displayName: "Test", permissions: {} }) }));
vi.mock("@/db/queries", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/db/queries")>(),
  getFoodOrderById: async (id: number) => (await state.db.select().from(schema.foodOrders).where(eq(schema.foodOrders.id, id)))[0],
  getSetting: async (key:string) => key === "food_kitchen_hours" ? "00:00-24:00" : "0",
  getMenuItemCategoryExemptions: async () => new Map(),
}));
vi.mock("@/lib/guestReceipts", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/guestReceipts")>(), resolveReceiptAccount: async () => 7, receiptBusinessDate: () => "2026-09-23" }));
import { POST } from "@/app/api/admin/food-orders/route";
import { getOpenFoodTabs } from "@/db/foodSummary";

let runtime: Miniflare;
let binding: Awaited<ReturnType<Miniflare["getD1Database"]>>;
const now = "2026-09-23T10:00:00.000Z";
const request = (overrides: Record<string, unknown> = {}) => POST(new NextRequest("http://localhost/api/admin/food-orders", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ password: "test", action: "saveOrderEdits", orderId: 10, operationId: "edit-test-001", changes: [{ itemId: 20, quantity: 4 }], ...overrides }),
}));
const rows = (table: string) => binding.prepare(`SELECT * FROM ${table}`).all();

beforeAll(async () => {
  runtime = new Miniflare({ modules: true, compatibilityDate: "2025-11-01", cf: false,
    script: "export default { fetch() { return new Response('fixture'); } };",
    d1Databases: { DB: "food-edits-disposable" }, d1Persist: false });
  binding = await runtime.getD1Database("DB");
  const dialect = new SQLiteSyncDialect();
  // Build unrelated fixture columns from the schema; use the actual migration
  // for the edit guard and refund constraints, whose behavior is under test.
  for (const table of [schema.foodOrders, schema.foodOrderItems, schema.menuItems, schema.orderModifications, schema.accounts, schema.guestReceipts, schema.auditLog, schema.settings, schema.menuCategories, schema.foodQrOrderClaims]) {
    const config = getTableConfig(table);
    const columns = config.columns.filter((c) => config.name !== "food_orders" || !["amount_refunded", "refund_method", "refund_cash", "refunded_at", "refunded_by"].includes(c.name));
    await binding.prepare(`CREATE TABLE ${config.name} (${columns.map((c) => {
      const def = c.default === undefined ? "" : ` DEFAULT ${c.default instanceof SQL ? dialect.sqlToQuery(c.default).sql : typeof c.default === "string" ? `'${c.default.replaceAll("'", "''")}'` : c.default}`;
      return `${c.name} ${c.getSQLType()}${c.primary ? " PRIMARY KEY" : ""}${c.notNull ? " NOT NULL" : ""}${def}`;
    }).join(",")})`).run();
  }
  await binding.prepare("CREATE TABLE checkins (id INTEGER PRIMARY KEY, name TEXT, contact TEXT)").run();
  await binding.prepare("INSERT INTO checkins VALUES (77, 'Test', '123')").run();
  const statements = readFileSync("migrations/0072_food_order_edit_batches_and_refunds.sql", "utf8").replace(/^--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
  await binding.batch(statements.map((s) => binding.prepare(s)));
}, 30000);
afterAll(async () => { await runtime?.dispose(); });
beforeEach(async () => {
  state.db = drizzle(binding, { schema });
  await binding.prepare("DROP TRIGGER IF EXISTS fail_edit_audit").run();
  for (const name of ["food_payment_events", "food_order_edit_batches", "guest_receipts", "order_modifications", "food_order_items", "food_orders", "menu_items", "audit_log", "accounts"]) await binding.prepare(`DELETE FROM ${name}`).run();
  await state.db.insert(schema.accounts).values({ id: 7, name: "Test bank", type: "bank", createdAt: now });
  await state.db.insert(schema.menuItems).values({ id: 4, categoryId: 1, name: "Shampoo", price: 100, trackInventory: 1, stockQuantity: 10 });
  await state.db.insert(schema.foodOrders).values({ id: 10, orderNumber: "D266-05", guestName: "Test", subtotal: 200, total: 200, createdAt: now, updatedAt: now });
  await state.db.insert(schema.foodOrderItems).values({ id: 20, orderId: 10, menuItemId: 4, itemName: "Shampoo", itemPrice: 100, quantity: 2, lineTotal: 200 });
});

describe("food edits through actual D1/workerd", () => {
  it("keeps the hostel summary and drawer consistent across a refund, write-off and pending price", async () => {
    const readTab = async () => {
      const response = await request({ action: "getGuestTab", checkinId: 77 });
      expect(response.status).toBe(200);
      return response.json();
    };
    await state.db.update(schema.foodOrders).set({
      checkinId: 77, guestType: "hostel", amountPaid: 200, amountRefunded: 100,
      writeOffAmount: 50, paymentStatus: "paid",
    });
    expect(await getOpenFoodTabs()).toMatchObject([{ checkinId: 77, openPaidAmount: 100, tabTotal: 50, hasPendingPrice: 0 }]);
    expect(await readTab()).toMatchObject({ tabTotal: 50, orders: [{ id: 10, items: [{ id: 20 }] }] });
    await state.db.update(schema.foodOrders).set({ writeOffAmount: 100 });
    expect(await getOpenFoodTabs()).toEqual([]);
    expect(await readTab()).toMatchObject({ tabTotal: 0, orders: [] });
    await state.db.update(schema.foodOrderItems).set({ pricingStatus: "pending" });
    expect(await getOpenFoodTabs()).toMatchObject([{ checkinId: 77, openPaidAmount: 100, tabTotal: 0, hasPendingPrice: 1 }]);
    expect(await readTab()).toMatchObject({ tabTotal: 0, orders: [{ id: 10 }] });
    await state.db.update(schema.foodOrderItems).set({ status: "voided" });
    expect(await getOpenFoodTabs()).toEqual([]);
    expect(await readTab()).toMatchObject({ tabTotal: 0, orders: [] });
  });

  it("reads actual D1 summary balances after a settled order is edited and the save is replayed", async () => {
    await state.db.update(schema.foodOrders).set({ amountPaid: 200, paymentStatus: "paid" });
    const summary = async () => {
      const response = await request({ action: "getWalkinOrders", includeItems: false, includeModifications: false });
      expect(response.status).toBe(200);
      return (await response.json()).orders;
    };
    expect(await summary()).toEqual([]);
    expect((await request()).status).toBe(200);
    expect((await request()).status).toBe(200);
    expect(await summary()).toMatchObject([{ id: 10, total: 400, amountPaid: 200, items: [] }]);
    const details = await request({ action: "getOrderDetails", orderIds: [10] });
    expect((await details.json()).orders).toMatchObject([{ id: 10, hasModifications: true, items: [{ quantity: 4 }] }]);
    expect((await rows("audit_log")).results).toHaveLength(1);
  });

  // Opt in with the local production server running. No test endpoint or live database is needed.
  if (process.env.FOOD_BROWSER_D1 === "1") {
    it("drives the real summary, edit, inventory, payment and audit through Chromium and disposable D1", async () => {
      const { chromium } = await import("playwright");
      const { loginAdmin, mockAdminShell } = await import("../../e2e/helpers/foodMocks");
      const browser = await chromium.launch();
      try {
        const { POST: place } = await import("@/app/api/food/order/route");
        const { POST: kitchen } = await import("@/app/api/food/kitchen/route");
        const local = (body: Record<string, unknown>) =>
          new NextRequest("http://localhost/api/food", {
            method: "POST",
            body: JSON.stringify(body),
          });
        await state.db.update(schema.foodOrders).set({ createdAt: new Date().toISOString(), guestPhone: "9000000000" });
        const guestRequest = () =>
          place(
            local({
              idempotencyKey: "550e8400-e29b-41d4-a716-446655440000",
              guestType: "walkin",
              guestName: "Test",
              guestPhone: "9000000000",
              items: [{ menuItemId: 4, quantity: 1 }],
            }),
          );
        const placed = await (await guestRequest()).json();
        expect(placed).toMatchObject({ success: true, total: 100 });
        expect(await (await guestRequest()).json()).toMatchObject({ duplicate: true, orderId: placed.orderId });
        const board = await (await kitchen(local({ action: "listOrders" }))).json();
        expect(board.data.orders).toContainEqual(expect.objectContaining({ id: placed.orderId, status: "ready" }));
        expect(
          (await kitchen(local({ action: "updateStatus", orderId: placed.orderId, status: "served" }))).status,
        ).toBe(200);
        expect(
          (
            await request({
              action: "markOrderPaid",
              orderIds: [placed.orderId],
              paymentMethod: "online",
              onlineAccountId: 7,
            })
          ).status,
        ).toBe(200);
        const page = await browser.newPage({ baseURL: "http://127.0.0.1:3000" });
        page.setDefaultTimeout(7000);
        await mockAdminShell(page);
        await page.route("**/api/admin/account-settings", (route) =>
          route.fulfill({
            json: { accounts: [{ id: 7, name: "Test bank", isActive: 1 }], foodOnlineReceiptAccountId: 7 },
          }),
        );
        const actions: string[] = [];
        await page.route("**/api/admin/food-orders", async (route) => {
          const body = route.request().postDataJSON();
          actions.push(body.action);
          const response = await POST(
            new NextRequest(route.request().url(), {
              method: "POST",
              body: JSON.stringify(body),
            }),
          );
          await route.fulfill({ status: response.status, json: await response.json() });
        });
        await loginAdmin(page);
        const fetchPaid = page.getByRole("button", { name: "Fetch Paid Orders" });
        await fetchPaid.click();
        await page.getByRole("button", { name: "Hide Paid Orders" }).waitFor();
        await page.getByRole("button", { name: /Test/ }).first().click();
        await page.locator(`[data-order-id="${placed.orderId}"]`).waitFor();
        const card = page.locator('[data-order-id="10"]');
        await card.getByRole("button", { name: "Edit food items for D266-05" }).click();
        await card.getByRole("button", { name: "+", exact: true }).click();
        const responseFor = (action: string) =>
          page.waitForResponse(
            (r) => r.url().endsWith("/api/admin/food-orders") && r.request().postDataJSON().action === action,
          );
        const saved = responseFor("saveOrderEdits");
        await card.getByRole("button", { name: "Save changes" }).click();
        expect((await saved).status()).toBe(200);
        await card.getByRole("button", { name: "Edit food items for D266-05" }).waitFor();
        await card.getByText("₹3", { exact: true }).first().waitFor();
        expect(actions.filter((a) => a === "saveOrderEdits")).toHaveLength(1);
        expect((await rows("food_orders")).results[0]).toMatchObject({ total: 300 });
        expect((await rows("menu_items")).results[0]).toMatchObject({ stock_quantity: 8 });
        expect((await rows("audit_log")).results).toHaveLength(2);
        await page.getByRole("button", { name: "Bill", exact: true }).click();
        await page.getByText("Unpaid bill", { exact: true }).waitFor();
        await page.getByRole("button", { name: /Pay · ₹/ }).click();
        await page.getByRole("button", { name: "Online", exact: true }).click();
        await page
          .locator("select")
          .filter({ has: page.locator('option[value="7"]') })
          .selectOption("7");
        const paid = responseFor("markOrderPaid");
        await page.getByRole("button", { name: "Save", exact: true }).click();
        expect((await paid).status()).toBe(200);
        await fetchPaid.click();
        await page.getByRole("heading", { name: "Paid (1)", exact: true }).waitFor();
        expect((await rows("food_orders")).results[0]).toMatchObject({ amount_paid: 300 });
        expect((await rows("guest_receipts")).results).toHaveLength(2);
        expect((await rows("audit_log")).results).toHaveLength(3);
        expect(
          (await request({ action: "markOrderPaid", orderIds: [10], paymentMethod: "online", onlineAccountId: 7 }))
            .status,
        ).toBe(409);
        expect((await rows("guest_receipts")).results).toHaveLength(2);
        await page.getByRole("button", { name: /Test/ }).first().click();
        await page.getByRole("button", { name: "Edit payment for D266-05" }).click();
        const saveMethod = page.getByRole("button", { name: "Save method" });
        expect(await saveMethod.isDisabled()).toBe(true);
        await page
          .locator("select")
          .filter({ has: page.locator('option[value="7"]') })
          .selectOption("7");
        const methodSaved = responseFor("updatePaymentDetails");
        await saveMethod.click();
        expect((await methodSaved).status()).toBe(200);
        await saveMethod.waitFor({ state: "hidden" });
        expect((await rows("food_orders")).results[0]).toMatchObject({ amount_paid: 300 });
        expect((await rows("guest_receipts")).results).toHaveLength(2);
        await fetchPaid.click();
        await page.getByRole("button", { name: /Test/ }).first().click();
        await page.getByRole("button", { name: "Edit payment for D266-05" }).click();
        const reversed = responseFor("updatePaymentDetails");
        await page.getByRole("button", { name: "Revert to Pending" }).click();
        expect((await reversed).status()).toBe(200);
        await page.getByRole("heading", { name: "Unpaid (1)", exact: true }).waitFor();
        expect((await rows("guest_receipts")).results.map((r: { amount: number }) => r.amount)).toEqual([
          100, 300, -300,
        ]);
        expect((await rows("audit_log")).results).toHaveLength(4);
        expect((await rows("food_orders")).results[0]).toMatchObject({ amount_paid: 0 });
      } finally {
        await browser.close();
      }
    }, 30000);
  }
  it.each([0, 100, 200])("saves unpaid/partial/paid additions once (collected %i)", async (paid) => {
    await state.db.update(schema.foodOrders).set({ amountPaid: paid, paymentStatus: paid === 200 ? "paid" : paid ? "partial" : "pending" });
    const response = await request();
    expect(await response.json()).toMatchObject({ success: true, total: 400 });
    expect((await rows("food_orders")).results[0]).toMatchObject({ total: 400, amount_paid: paid });
    expect((await rows("food_order_items")).results[0]).toMatchObject({ quantity: 4, line_total: 400 });
    expect((await rows("menu_items")).results[0]).toMatchObject({ stock_quantity: 8 });
    expect(await (await request()).json()).toMatchObject({ success: true, duplicate: true });
    expect((await rows("order_modifications")).results).toHaveLength(1);
    expect((await rows("audit_log")).results).toHaveLength(1);
    expect((await request({ changes: [{ itemId: 20, quantity: 5 }] })).status).toBe(409);
  });
  it("allows staff oversell when stock is insufficient (qty goes negative)", async () => {
    await state.db.update(schema.menuItems).set({ stockQuantity: 1 });
    // Default edit: quantity 2 → 4 needs delta 2; stock 1 → -1
    expect((await request()).status).toBe(200);
    expect((await rows("food_order_items")).results[0]).toMatchObject({ quantity: 4 });
    expect((await rows("menu_items")).results[0]).toMatchObject({ stock_quantity: -1, is_available: 0 });
  });
  it.each([1.5, -1, Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER])("rejects invalid or overflowing quantity %s without writes", async (quantity) => {
    expect((await request({ changes: [{ itemId: 20, quantity }] })).status).toBe(400);
    expect((await rows("food_order_edit_batches")).results).toHaveLength(0);
  });
  it("requires the exact refund and journals it once", async () => {
    await state.db.update(schema.foodOrders).set({ amountPaid: 200, paymentStatus: "paid", paymentMethod: "online" });
    const edit = { changes: [{ itemId: 20, quantity: 1, reason: "Wrong order" }] };
    expect(await (await request(edit)).json()).toMatchObject({ requiresRefund: true, refundAmount: 100 });
    expect((await rows("food_order_edit_batches")).results).toHaveLength(0);
    const refund = { amountPaise: 100, method: "online", onlineAccountId: 7, operationId: "refund-test-001" };
    expect((await request({ ...edit, refund })).status).toBe(200);
    expect((await request({ ...edit, refund })).status).toBe(200);
    expect((await rows("food_payment_events")).results).toHaveLength(1);
    expect((await rows("guest_receipts")).results[0]).toMatchObject({ amount: -100, kind: "refund" });
    expect((await rows("menu_items")).results[0]).toMatchObject({ stock_quantity: 11 });
  });
  it("rolls back every write when the last statement fails", async () => {
    await binding.prepare("CREATE TRIGGER fail_edit_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'fixture failure'); END").run();
    expect((await request()).status).toBeGreaterThanOrEqual(500);
    expect((await rows("food_order_items")).results[0]).toMatchObject({ quantity: 2 });
    expect((await rows("menu_items")).results[0]).toMatchObject({ stock_quantity: 10 });
    for (const table of ["food_order_edit_batches", "order_modifications", "audit_log"]) expect((await rows(table)).results).toHaveLength(0);
  });
  it("aborts when an item changes between preparation and the batch", async () => {
    const batch = state.db.batch.bind(state.db);
    state.db.batch = async (writes: unknown[]) => {
      await binding.prepare("UPDATE food_order_items SET quantity = 3 WHERE id = 20").run();
      return batch(writes);
    };
    expect((await request()).status).toBe(409);
    expect((await rows("food_order_items")).results[0]).toMatchObject({ quantity: 3 });
    expect((await rows("food_order_edit_batches")).results).toHaveLength(0);
    expect((await rows("menu_items")).results[0]).toMatchObject({ stock_quantity: 10 });
  });
  it("rejects a concurrent payment change", async () => {
    const batch = state.db.batch.bind(state.db);
    state.db.batch = async (writes: unknown[]) => {
      await binding.prepare("UPDATE food_orders SET amount_paid = 100 WHERE id = 10").run();
      return batch(writes);
    };
    expect((await request()).status).toBe(409);
    expect((await rows("food_order_items")).results[0]).toMatchObject({ quantity: 2 });
    expect((await rows("food_order_edit_batches")).results).toHaveLength(0);
  });
  it("item optimistic concurrency still serializes same-line races (stock no longer blocks the loser)", async () => {
    await state.db.update(schema.menuItems).set({ stockQuantity: 1 });
    const batch = state.db.batch.bind(state.db);
    let arrivals = 0;
    let release!: () => void;
    const ready = new Promise<void>((resolve) => { release = resolve; });
    state.db.batch = async (writes: unknown[]) => {
      if (++arrivals === 2) release();
      await ready;
      return batch(writes);
    };
    // Both prepare qty 2→3; winner updates the line, loser fails item OCC (not stock).
    const responses = await Promise.all(["concurrent-a", "concurrent-b"].map((operationId) => request({ operationId, changes: [{ itemId: 20, quantity: 3 }] })));
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await rows("menu_items")).results[0]).toMatchObject({ stock_quantity: 0 });
    expect((await rows("food_order_edit_batches")).results).toHaveLength(1);
  });
  it("saves a large multi-line edit within per-statement bind limits", async () => {
    await state.db.update(schema.menuItems).set({ stockQuantity: 100 });
    for (let id = 21; id <= 46; id++) await state.db.insert(schema.foodOrderItems).values({ id, orderId: 10, menuItemId: 4, itemName: `Line ${id}`, itemPrice: 100, quantity: 1, lineTotal: 100 });
    await state.db.update(schema.foodOrders).set({ total: 2800, subtotal: 2800 });
    const changes = Array.from({ length: 27 }, (_, i) => ({ itemId: 20 + i, quantity: 3, reason: "Shared reason" }));
    expect((await request({ changes })).status).toBe(200);
    expect((await rows("food_orders")).results[0]).toMatchObject({ total: 8100 });
    expect((await rows("menu_items")).results[0]).toMatchObject({ stock_quantity: 47 });
    expect((await rows("order_modifications")).results).toHaveLength(27);
  });
  it("rolls back refund, receipts, stock and history on a late failure", async () => {
    await state.db.update(schema.foodOrders).set({ amountPaid: 200, paymentStatus: "paid" });
    await binding.prepare("CREATE TRIGGER fail_edit_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'fixture failure'); END").run();
    expect((await request({ changes: [{ itemId: 20, quantity: 0 }], refund: { amountPaise: 200, method: "online", operationId: "refund-rollback-001" } })).status).toBeGreaterThanOrEqual(500);
    for (const table of ["food_payment_events", "guest_receipts", "food_order_edit_batches", "order_modifications"]) expect((await rows(table)).results).toHaveLength(0);
    expect((await rows("food_orders")).results[0]).toMatchObject({ total: 200, amount_paid: 200, amount_refunded: 0 });
    expect((await rows("food_order_items")).results[0]).toMatchObject({ status: "active", quantity: 2 });
  });
  it("finalizes a pending price even when the amount stays equal", async () => {
    await state.db.update(schema.foodOrderItems).set({ pricingStatus: "pending" });
    expect((await request({ changes: [{ itemId: 20, price: 100, label: "Fish" }] })).status).toBe(200);
    expect((await rows("food_order_items")).results[0]).toMatchObject({ pricing_status: "fixed", notes: "Fish" });
  });
  it("supports the real synchronous Pi SQLite transaction fallback", async () => {
    const sqlite = new SQLite(":memory:");
    try {
      const tables = await binding.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").all<{ name: string; sql: string }>();
      for (const table of tables.results) {
        sqlite.exec(table.sql);
        for (const row of (await rows(table.name)).results) {
          const keys = Object.keys(row);
          sqlite.prepare(`INSERT INTO ${table.name} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...Object.values(row));
        }
      }
      state.db = sqliteDrizzle(sqlite, { schema });
      expect((await request()).status).toBe(200);
      expect(sqlite.prepare("SELECT quantity FROM food_order_items").get()).toEqual({ quantity: 4 });
      sqlite.exec("CREATE TRIGGER fail_edit_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'fixture failure'); END");
      expect((await request({ operationId: "pi-failure-001", changes: [{ itemId: 20, quantity: 5 }] })).status).toBeGreaterThanOrEqual(500);
      expect(sqlite.prepare("SELECT quantity FROM food_order_items").get()).toEqual({ quantity: 4 });
    } finally { sqlite.close(); }
  });
});
