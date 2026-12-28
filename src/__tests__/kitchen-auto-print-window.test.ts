import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { getTableColumns, getTableName } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { foodOrders, foodOrderItems, menuItems } from "@/db/schema";
import { finishKitchenTicket, claimNextKitchenTicket, disableKitchenAutoPrint, enableKitchenAutoPrint, enqueueKitchenTicket, pauseKitchenAutoPrint, renewKitchenAutoPrint } from "@/lib/kitchenAutoPrint";

let sqlite: Database.Database;
vi.mock("@/db", () => ({ getDb: () => drizzle(sqlite) }));
vi.mock("@/lib/runtime", () => ({ isPiRuntime: () => false }));

beforeEach(() => {
  sqlite = new Database(":memory:");
  for (const table of [foodOrders, foodOrderItems, menuItems]) {
    const columns = Object.values(getTableColumns(table)).map(c => '"' + c.name + '"' + (c.name === "id" ? " INTEGER PRIMARY KEY" : ""));
    sqlite.exec("CREATE TABLE " + getTableName(table) + "(" + columns.join(",") + ")");
  }
  sqlite.exec(readFileSync("migrations/0095_kitchen_auto_print.sql", "utf8"));
});
afterEach(() => { sqlite.close(); });

async function enable() {
  const status = await enableKitchenAutoPrint({ deviceId: "desk", deviceLabel: "desk", printerName: "test", actor: { username: "desk", displayName: "desk", role: "admin" } });
  return status.station!.leaseVersion;
}

it("restricts remote stopping to admins and rejects stale dialogs", async () => {
  const lease = await enable();
  for (const role of ["staff", "manager"]) {
    await expect(disableKitchenAutoPrint("desk", lease, { username: "other", displayName: "Other", role })).rejects.toMatchObject({ status: 403 });
  }
  await disableKitchenAutoPrint("other-device", lease, { username: "admin", displayName: "Admin", role: "admin" });
  await expect(claimNextKitchenTicket("desk", lease)).rejects.toThrow();
  await enable();
  await expect(disableKitchenAutoPrint("other-device", lease, { username: "admin", displayName: "Admin", role: "admin" })).rejects.toMatchObject({ status: 409 });
});

it.each(["disable", "disconnect", "expiry"])("blocks stale claims and renewals after %s", async reason => {
  const first = await enable();
  if (reason === "disable") await disableKitchenAutoPrint("desk", first, { username: "desk", displayName: "desk", role: "staff" });
  else if (reason === "disconnect") await pauseKitchenAutoPrint("desk", first, "Disconnected");
  else sqlite.exec("UPDATE kitchen_print_stations SET lease_expires_at = ''");
  sqlite.prepare("INSERT INTO food_orders(id,status,created_at) VALUES (1,'placed',?)").run(new Date(first + 1).toISOString());
  await enqueueKitchenTicket(1);
  expect(sqlite.prepare("SELECT * FROM kitchen_print_jobs").all()).toHaveLength(0);
  await expect(renewKitchenAutoPrint("desk", first)).rejects.toThrow();
  const second = await enable();
  expect(second).toBeGreaterThan(first);
  await expect(claimNextKitchenTicket("desk", first)).rejects.toThrow();
  expect(await claimNextKitchenTicket("desk", second)).toBeNull();
});

it("claims a new order once across duplicate enqueue and concurrent polling", async () => {
  const lease = await enable();
  sqlite.prepare("INSERT INTO food_orders(id,status,created_at) VALUES (1,'placed',?)").run(new Date(lease + 1).toISOString());
  await Promise.all([enqueueKitchenTicket(1), enqueueKitchenTicket(1)]);
  await expect(claimNextKitchenTicket("other", lease)).rejects.toThrow();
  const jobs = await Promise.all([claimNextKitchenTicket("desk", lease), claimNextKitchenTicket("desk", lease)]);
  expect(jobs.filter(Boolean)).toHaveLength(1);
});

it("ignores legacy, off-period, late-approved and previous activation tickets", async () => {
  const add = sqlite.prepare("INSERT INTO food_orders(id,status,created_at) VALUES (?, 'placed', ?)");
  add.run(1, "2020-01-01T00:00:00.000Z");
  await enqueueKitchenTicket(1);
  expect(sqlite.prepare("SELECT * FROM kitchen_print_jobs").all()).toHaveLength(0);
  sqlite.exec("INSERT INTO kitchen_print_jobs(id,order_id,ticket_json,created_at,updated_at) VALUES ('old',1,'{}','','')");
  const first = await enable();
  add.run(2, new Date(first + 1).toISOString());
  await enqueueKitchenTicket(2);
  await disableKitchenAutoPrint("desk", first, { username: "desk", displayName: "desk", role: "staff" });
  await expect(renewKitchenAutoPrint("desk", first)).rejects.toThrow();
  const second = await enable();
  add.run(3, new Date(second - 1).toISOString());
  await enqueueKitchenTicket(3);
  expect(await claimNextKitchenTicket("desk", second)).toBeNull();
  add.run(4, new Date(second + 1).toISOString());
  await enqueueKitchenTicket(4);
  await renewKitchenAutoPrint("desk", second);
  expect(await claimNextKitchenTicket("desk", second)).toBeTruthy();
  expect(await claimNextKitchenTicket("desk", second)).toBeNull();
});

it("records the current ticket after remote stop and subsequent activation", async () => {
  const lease = await enable();
  sqlite.prepare("INSERT INTO food_orders(id,status,created_at) VALUES (1,'placed',?)").run(new Date(lease + 1).toISOString());
  await enqueueKitchenTicket(1);
  const job = await claimNextKitchenTicket("desk", lease);
  await disableKitchenAutoPrint("remote", lease, { username: "admin", displayName: "Admin", role: "admin" });
  await enable();
  await finishKitchenTicket({ jobId: job!.id, deviceId: "desk", leaseVersion: lease, outcome: "printed" });
  expect(sqlite.prepare("SELECT status FROM kitchen_print_jobs").get()).toEqual({ status: "printed" });
});

it("does not let another account take over the same browser station", async () => {
  await enable();
  await expect(enableKitchenAutoPrint({ deviceId: "desk", deviceLabel: "desk", printerName: "test", actor: { username: "other", displayName: "Other", role: "staff" } })).rejects.toMatchObject({ status: 409 });
});
