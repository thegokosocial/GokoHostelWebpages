import { describe, it, expect, vi } from "vitest";
import SQLite from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { NextRequest } from "next/server";
import * as schema from "@/db/schema";
import { foodDue } from "@/lib/foodPaymentBalance";
import { foodDueSql, getOpenFoodTabs } from "@/db/foodSummary";
import { POST } from "@/app/api/admin/food-orders/route";

const fixture = vi.hoisted(() => ({
  getDb: vi.fn(),
  auth: vi.fn(async () => ({ role: "admin", permissions: {} })),
}));
vi.mock("@/db", () => fixture);
vi.mock("@/lib/auth", () => ({ authenticateUser: fixture.auth }));

function openDb() {
  const sqlite = new SQLite(":memory:");
  for (const table of [
    schema.foodOrders,
    schema.foodOrderItems,
    schema.orderModifications,
    schema.settings,
    schema.menuCategories,
    schema.menuItems,
    schema.checkins,
    schema.beds,
    schema.dorms,
  ]) {
    const { name, columns } = getTableConfig(table);
    sqlite.exec(
      `CREATE TABLE "${name}" (${columns.map((c) => `"${c.name}" ${c.getSQLType()}${c.primary ? " PRIMARY KEY" : ""}`).join(",")})`,
    );
  }
  sqlite.exec("CREATE INDEX idx_food_order_items_order ON food_order_items(order_id)");
  const queries: string[] = [];
  const db = drizzle(sqlite, {
    schema,
    logger: {
      logQuery(query) {
        queries.push(query);
      },
    },
  });
  fixture.getDb.mockReturnValue(db);
  return { sqlite, db, queries };
}
async function read(action: string, params: Record<string, unknown> = {}) {
  const response = await POST(
    new NextRequest("http://localhost/api/admin/food-orders", {
      method: "POST",
      body: JSON.stringify({ action, ...params }),
    }),
  );
  expect(response.status).toBe(200);
  return response.json();
}

describe("Food summary eligibility and query budget", () => {
  const history = { action: "listOrders", paidSummary: true, status: "all_history", paymentStatus: "paid",
    dateFrom: "2024-02-29", dateTo: "2024-02-29", includeItems: false, includeModifications: false };

  it("bounds paid summary by IST order day and excludes cancelled and unresolved prices", async () => {
    const { sqlite } = openDb();
    sqlite.exec(`INSERT INTO food_orders(id, total, amount_paid, status, payment_status, created_at) VALUES
      (1,100,100,'served','paid','2024-02-28T18:29:59.999Z'),
      (2,100,100,'served','paid','2024-02-28T18:30:00.000Z'),
      (3,100,100,'served','paid','2024-02-29T18:29:59.999Z'),
      (4,100,100,'served','paid','2024-02-29T18:30:00.000Z'),
      (5,100,100,'cancelled','paid','2024-02-29T10:00:00.000Z'),
      (6,0,0,'served','paid','2024-02-29T10:00:00.000Z'),
      (7,100,50,'served','partial','2024-02-29T10:00:00.000Z');
      INSERT INTO food_order_items(order_id,pricing_status,status) VALUES(6,'pending','active'),(2,'pending','voided');`);
    expect((await read("listOrders", history)).orders.map((o: {id:number}) => o.id)).toEqual([3,2]);
    sqlite.close();
  });

  it.each([{dateFrom: ""}, {dateTo: "2099-01-01"}, {status: "active"}, {paymentStatus: "partial"}, {auditHistory: true}])(
    "rejects invalid paid summary combinations %j", async overrides => {
      const { sqlite } = openDb();
      const response = await POST(new NextRequest("http://localhost/api/admin/food-orders", {
        method: "POST", body: JSON.stringify({...history, ...overrides}),
      }));
      expect(response.status).toBe(400);
      sqlite.close();
    });

  it.each(["staff", "manager"])("checks each summary read for %s without granting mutations", async (role) => {
    const { sqlite } = openDb();
    for (const key of ["none", "canViewFoodTabs", "canViewTabs", "canViewFoodOrders", "canMarkPaid"]) {
      const list = key === "canViewFoodOrders" || key === "canMarkPaid";
      fixture.auth.mockResolvedValueOnce({ role, permissions: { [key]: true } });
      const paidResponse = await POST(new NextRequest("http://localhost/api/admin/food-orders", {
        method: "POST", body: JSON.stringify(history),
      }));
      expect(paidResponse.status, role + " " + key + " paid summary").toBe(list ? 200 : 403);
      for (const [action, allowed] of Object.entries({
        getGuestsWithTabs: key !== "none",
        getGuestTab: key !== "none",
        getOrderDetails: key !== "none",
        getWalkinOrders: list,
        listOrders: list,
        getMenu: list,
        getPaymentHistoryDays: list,
        cancelUnpaidOrder: false,
      })) {
        fixture.auth.mockResolvedValueOnce({ role, permissions: { [key]: true } });
        const response = await POST(
          new NextRequest("http://localhost/api/admin/food-orders", {
            method: "POST",
            body: JSON.stringify({ action, checkinId: 1, orderIds: [99] }),
          }),
        );
        expect(response.status, role + " " + key + " " + action).toBe(
          !allowed ? 403 : action === "getOrderDetails" ? 404 : 200,
        );
      }
    }
    sqlite.close();
  });

  it.each([1, 24, 25, 26, 50, 51, 199, 200, 201, 401])(
    "keeps every group, modification and history ID at %i rows",
    async (count) => {
      const { sqlite, queries } = openDb();
      sqlite.exec(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<${count})
      INSERT INTO checkins(id,name,contact) SELECT n,'Guest '||n,'Phone '||n FROM seq;
      INSERT INTO food_orders(id,guest_type,checkin_id,total,amount_paid,status,payment_status,created_at)
        SELECT id,'hostel',id,100,10,'served','partial','2020-01-01' FROM checkins;
      INSERT INTO order_modifications(order_id) SELECT id FROM checkins;
      INSERT INTO food_orders(id,guest_type,checkin_id,total,amount_paid,status,payment_status,created_at)
        SELECT id+1000,'hostel',id,100,100,'served','paid','2024-12-14T00:00:00.000Z' FROM checkins;`);
      const result = await read("getGuestsWithTabs");
      expect(result.guests).toHaveLength(count);
      expect(queries).toHaveLength(2); // grouped tabs with identities, then beds
      expect(
        result.guests.every(
          (g: { hasModifications: boolean; tabTotal: number; openPaidAmount: number }) => g.hasModifications && g.tabTotal === 90 && g.openPaidAmount === 10,
        ),
      ).toBe(true);
      const ids: number[] = [];
      for (let offset = 0; offset <= count; offset += 200) {
        const { orders } = await read("listOrders", {
          paidSummary: true,
          status: "all_history",
          dateFrom: "2024-12-14",
          dateTo: "2024-12-14",
          paymentStatus: "paid",
          limit: 200,
          offset,
          includeItems: false,
          includeModifications: false,
        });
        ids.push(...orders.map((o: { id: number }) => o.id));
      }
      expect(ids).toEqual(Array.from({ length: count }, (_, i) => 1000 + count - i));
      sqlite.close();
    },
  );

  it("matches foodDue for 4116 combinations of legacy amounts, refunds and write-offs", async () => {
    const { sqlite, db } = openDb();
    const insert = sqlite.prepare(
      "INSERT INTO food_orders(total,amount_paid,amount_refunded,write_off_amount,payment_status) VALUES(?,?,?,?,?)",
    );
    const amounts = [null, -1, 0, 1, 40000, 80000, 100000];
    for (const total of [0, 1, 80000])
      for (const paid of amounts)
        for (const refund of amounts)
          for (const loss of amounts)
            for (const status of ["paid", "pending", "partial", "on_tab"])
              insert.run(total, paid, refund, loss, status);
    const rows = await db.select({ order: schema.foodOrders, due: foodDueSql }).from(schema.foodOrders);
    expect(rows).toHaveLength(4116);
    expect(rows.map((r) => r.due)).toEqual(rows.map((r) => foodDue(r.order)));
    sqlite.close();
  });

  it.each([0, 58, 1000, 10000, 100000])("limits historical reads with %i settled rows", async (count) => {
    const { sqlite, queries } = openDb();
    if (count)
      sqlite.exec(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<${count})
      INSERT INTO food_orders(id,checkin_id,guest_type,status,total,amount_paid,created_at)
      SELECT n,1,'hostel','served',500,500,'2020-01-01' FROM seq`);
    sqlite.exec(`INSERT INTO checkins(id,name,contact) VALUES(1,'Guest','123');
      INSERT INTO food_orders(id,checkin_id,guest_type,status,total,amount_paid,created_at) VALUES
      (100001,1,'hostel','served',900,100,'2020-01-02'),(100002,1,'hostel','served',0,0,'2020-01-03'),
      (100003,1,'hostel','cancelled',400,0,'2020-01-04'),(100004,1,'hostel','served',0,0,'2020-01-05');
      INSERT INTO food_order_items(order_id,pricing_status,status) VALUES(100002,'pending','active'),(100004,'pending','voided');
      INSERT INTO order_modifications(order_id) VALUES(100001)`);
    expect(await getOpenFoodTabs()).toMatchObject([{ checkinId: 1, orderCount: 2, openPaidAmount: 100, earliestOrderTime: "2020-01-02", latestOrderTime: "2020-01-03" }]);
    queries.length = 0;
    expect((await read("getGuestsWithTabs")).guests).toMatchObject([
      { checkinId: 1, tabTotal: 800, orderCount: 2, hasPendingPrice: true, hasModifications: true },
    ]);
    expect(queries).toHaveLength(2);
    queries.length = 0;
    const tab = await read("getGuestTab", { checkinId: 1 });
    expect(tab.tabTotal).toBe(800);
    expect(tab.orders.map((o: { id: number }) => o.id)).toEqual([100001, 100002]);
    expect(queries.length).toBeLessThanOrEqual(3);
    sqlite.close();
  });

  it("keeps settled table occupancy separate from open orders and excludes released sessions", async () => {
    const { sqlite, queries } = openDb();
    sqlite.exec(`INSERT INTO food_orders(id,guest_type,guest_name,guest_phone,room_info,status,total,amount_paid) VALUES
      (1,'walkin','A','1234567890','Table 3','served',500,500),
      (2,'walkin','B','r:1234567891','Table 4','served',500,500),
      (3,'walkin','C','','','served',500,250),
      (4,'walkin','D','','','served',0,0);
      INSERT INTO food_order_items(order_id,pricing_status,status) VALUES(4,'pending','active')`);
    const result = await read("getWalkinOrders", { includeItems: false, includeModifications: false });
    expect(result.orders.map((r: { id: number }) => r.id).sort()).toEqual([3, 4]);
    expect(result.heldCafeTables).toMatchObject([{ tableNumber: 3 }]);
    expect(queries.length).toBeLessThanOrEqual(2);
    queries.length = 0;
    const lean = await read("getWalkinOrders", {
      includeItems: false,
      includeModifications: false,
      includeHeldCafeTables: false,
    });
    expect(lean.orders).toEqual(result.orders);
    expect(lean).not.toHaveProperty("heldCafeTables");
    expect(queries).toHaveLength(1);
    sqlite.exec("INSERT INTO order_modifications(order_id) VALUES(3)");
    queries.length = 0;
    const cards = await read("getWalkinOrders", { cardsOnly: true });
    expect(cards.orders.find((o: {id: number}) => o.id === 3)).toMatchObject({hasModifications: true, items: []});
    expect(cards.orders[0]).not.toHaveProperty("specialInstructions");
    expect(cards).not.toHaveProperty("heldCafeTables");
    expect(queries).toHaveLength(1);
    sqlite.close();
  });

  it("reads menu settings together and preserves defaults", async () => {
    const { sqlite, queries } = openDb();
    sqlite.exec(
      "INSERT INTO settings(key,value) VALUES('food_payment_history_days','30'),('food_kannada_kitchen_print','false')",
    );
    expect(await read("getPaymentHistoryDays")).toMatchObject({ paymentHistoryDays: 30 });
    queries.length = 0;
    expect(await read("getMenu")).toMatchObject({
      paymentHistoryDays: 30,
      kannadaPrint: false,
      kannadaDisplay: true,
      cafeTableCount: 6,
    });
    expect(queries.filter((q) => q.includes('from "settings"'))).toHaveLength(1);
    sqlite.close();
  });
});
