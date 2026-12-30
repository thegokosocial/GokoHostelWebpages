import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { getTableColumns, getTableName } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getSetting } from "@/db/queries";
import { foodOrders, foodOrderItems, menuItems } from "@/db/schema";
import { requestKitchenAutoPrintHandoff, resolveKitchenAutoPrintHandoff, getKitchenAutoPrintStatus, reportPrinterDisconnect, recoverKitchenPrinter, handleReviewedTicket, finishKitchenTicket, claimNextKitchenTicket, disableKitchenAutoPrint, enableKitchenAutoPrint, enqueueKitchenTicket, pauseKitchenAutoPrint, renewKitchenAutoPrint } from "@/lib/kitchenAutoPrint";

let sqlite: Database.Database;
vi.mock("@/db", () => ({ getDb: () => drizzle(sqlite) }));
vi.mock("@/db/queries", () => ({ getSetting: vi.fn(async () => "false") }));
vi.mock("@/lib/runtime", () => ({ isPiRuntime: () => false }));

beforeEach(() => {
  sqlite = new Database(":memory:");
  for (const table of [foodOrders, foodOrderItems, menuItems]) {
    const columns = Object.values(getTableColumns(table)).map(c => '"' + c.name + '"' + (c.name === "id" ? " INTEGER PRIMARY KEY" : ""));
    sqlite.exec("CREATE TABLE " + getTableName(table) + "(" + columns.join(",") + ")");
  }
  sqlite.exec(readFileSync("migrations/0095_kitchen_auto_print.sql", "utf8"));
  sqlite.exec(readFileSync("migrations/0097_printer_reliability.sql", "utf8"));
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

const actor = { username: "desk", displayName: "desk", role: "staff" };
it("reconciles only disconnect orders and automatically resumes new work", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-12-30T10:00:00Z"));
    const lease = await enable();
    const station = (await getKitchenAutoPrintStatus("desk")).station!;
    const add = sqlite.prepare("INSERT INTO food_orders(id,status,created_at) VALUES (?, 'placed', ?)");
    add.run(1, "2026-12-30T09:59:00.000Z");
    vi.setSystemTime(new Date("2026-12-30T10:00:05Z"));
    await reportPrinterDisconnect({ deviceId: "desk", leaseVersion: lease, sessionId: station.sessionId, intervalId: "gap", startedAt: new Date().toISOString(), actor });
    add.run(2, "2026-12-30T10:00:06.000Z");
    await enqueueKitchenTicket(2);
    vi.setSystemTime(new Date("2026-12-30T10:04:00Z"));
    const recovered = await recoverKitchenPrinter({ deviceId: "desk", leaseVersion: lease, sessionId: station.sessionId, actor });
    expect(recovered.review).toHaveLength(1);
    expect(await claimNextKitchenTicket("desk", recovered.station!.leaseVersion, actor)).toBeNull();
    add.run(3, "2026-12-30T10:04:01.000Z");
    await enqueueKitchenTicket(3);
    const job = await claimNextKitchenTicket("desk", recovered.station!.leaseVersion, actor);
    expect(job).toBeTruthy();
    expect(sqlite.prepare("SELECT order_id FROM kitchen_print_jobs ORDER BY order_id").all()).toEqual([{ order_id: 2 }, { order_id: 3 }]);
  } finally { vi.useRealTimers(); }
});

it("never recovers a deliberately stopped session", async () => {
  const lease = await enable();
  const station = (await getKitchenAutoPrintStatus("desk")).station!;
  await disableKitchenAutoPrint("desk", lease, actor);
  await expect(recoverKitchenPrinter({ deviceId: "desk", leaseVersion: lease, sessionId: station.sessionId, actor })).rejects.toThrow();
  expect((await getKitchenAutoPrintStatus("desk")).station).toBeNull();
});

it("acknowledges the same attempt twice without changing its result", async () => {
  const lease = await enable();
  sqlite.prepare("INSERT INTO food_orders(id,status,created_at) VALUES (1,'placed',?)").run(new Date(lease + 1).toISOString());
  await enqueueKitchenTicket(1);
  const job = (await claimNextKitchenTicket("desk", lease, actor))!;
  const ack = { jobId: job.id, attemptId: job.attemptId, deviceId: "desk", leaseVersion: lease, outcome: "printed" as const, actor };
  await finishKitchenTicket(ack);
  await finishKitchenTicket(ack);
  await expect(finishKitchenTicket({ ...ack, outcome: "needs_review" })).rejects.toThrow();
  await expect(finishKitchenTicket({ ...ack, actor: { ...actor, username: "other" } })).rejects.toThrow();
  expect(sqlite.prepare("SELECT status FROM kitchen_print_jobs").get()).toEqual({ status: "printed" });
});

it("guards renew and claim against another account with the same browser ID", async () => {
  const lease = await enable();
  const other = { ...actor, username: "other" };
  await expect(renewKitchenAutoPrint("desk", lease, other)).rejects.toThrow();
  await expect(claimNextKitchenTicket("desk", lease, other)).rejects.toThrow();
});

it("honors disabled Kannada printing in the automatic snapshot", async () => {
  const lease = await enable();
  sqlite.prepare("INSERT INTO food_orders(id,status,created_at) VALUES (1,'placed',?)").run(new Date(lease + 1).toISOString());
  sqlite.exec("INSERT INTO menu_items(id,name_kannada) VALUES (1,'ದೋಸೆ'); INSERT INTO food_order_items(id,order_id,menu_item_id,item_name,quantity,status) VALUES (1,1,1,'Dosa',1,'active')");
  await enqueueKitchenTicket(1);
  const job = await claimNextKitchenTicket("desk", lease, actor);
  expect(job?.ticket.items[0].nameKannada).toBeUndefined();
});

it("marks a review ticket handled without violating the job status constraint", async () => {
  const lease = await enable();
  sqlite.prepare("INSERT INTO food_orders(id,status,created_at) VALUES (1,'placed',?)").run(new Date(lease + 1).toISOString());
  await enqueueKitchenTicket(1);
  const job = (await claimNextKitchenTicket("desk", lease, actor))!;
  await finishKitchenTicket({ jobId: job.id, attemptId: job.attemptId, deviceId: "desk", leaseVersion: lease, outcome: "needs_review", actor });
  await handleReviewedTicket(job.id);
  expect(sqlite.prepare("SELECT status, review_reason FROM kitchen_print_jobs").get()).toEqual({ status: "printed", review_reason: "handled" });
});

it("never makes a live attempt reprintable merely because it is old", async () => {
  const lease = await enable();
  sqlite.prepare("INSERT INTO food_orders(id,status,created_at) VALUES (1,'placed',?)").run(new Date(lease + 1).toISOString());
  await enqueueKitchenTicket(1);
  const job = (await claimNextKitchenTicket("desk", lease, actor))!;
  sqlite.exec("UPDATE kitchen_print_jobs SET claimed_at = '2020-01-01T00:00:00Z'");
  expect((await getKitchenAutoPrintStatus("desk")).reviewCount).toBe(0);
  expect(await claimNextKitchenTicket("desk", lease, actor, job.id)).toBeNull();
  expect(sqlite.prepare("SELECT status FROM kitchen_print_jobs").get()).toEqual({ status: "printing" });
});

it("keeps historical review jobs out of a replacement session", async () => {
  const lease = await enable();
  sqlite.prepare("INSERT INTO food_orders(id,status,created_at) VALUES (1,'placed',?)").run(new Date(lease + 1).toISOString());
  await enqueueKitchenTicket(1);
  const job = (await claimNextKitchenTicket("desk", lease, actor))!;
  await finishKitchenTicket({ jobId: job.id, attemptId: job.attemptId, deviceId: "desk", leaseVersion: lease, outcome: "needs_review", actor });
  await disableKitchenAutoPrint("desk", lease, actor);
  const next = await enable();
  expect((await getKitchenAutoPrintStatus("desk")).review).toEqual([]);
  expect(await claimNextKitchenTicket("desk", next, actor, job.id)).toBeNull();
  await handleReviewedTicket(job.id);
  expect(sqlite.prepare("SELECT status FROM kitchen_print_jobs").get()).toEqual({ status: "needs_review" });
});

it.each([false, true])("preserves orders during recovery and fences a concurrent stop (%s)", async stopDuringRecovery => {
  vi.useFakeTimers();
  let release!: () => void;
  try {
    vi.setSystemTime(new Date("2026-12-30T10:00:00Z"));
    const lease = await enable();
    const sessionId = (await getKitchenAutoPrintStatus("desk")).station!.sessionId;
    vi.setSystemTime(new Date("2026-12-30T10:00:05Z"));
    await reportPrinterDisconnect({ deviceId: "desk", leaseVersion: lease, sessionId, intervalId: "race-gap", startedAt: new Date().toISOString(), actor });
    sqlite.exec("INSERT INTO food_orders(id,status,created_at) VALUES (1,'placed','2026-12-30T10:00:06.000Z')");
    vi.setSystemTime(new Date("2026-12-30T10:01:00Z"));
    let entered!: () => void;
    const entering = new Promise<void>(resolve => { entered = resolve; });
    vi.mocked(getSetting).mockImplementationOnce(async () => {
      entered();
      await new Promise<void>(resolve => { release = resolve; });
      return "false";
    });
    const recovery = recoverKitchenPrinter({ deviceId: "desk", leaseVersion: lease, sessionId, actor });
    await entering;
    const recovering = (await getKitchenAutoPrintStatus("desk")).station!;
    expect(recovering.pausedReason).toBe("Recovering");
    await expect(claimNextKitchenTicket("desk", recovering.leaseVersion, actor)).rejects.toThrow();
    vi.setSystemTime(new Date("2026-12-30T10:01:01Z"));
    if (stopDuringRecovery) await disableKitchenAutoPrint("desk", recovering.leaseVersion, actor);
    sqlite.exec("INSERT INTO food_orders(id,status,created_at) VALUES (2,'placed','2026-12-30T10:01:01.000Z')");
    await enqueueKitchenTicket(2);
    release();
    if (stopDuringRecovery) {
      await expect(recovery).rejects.toThrow("ownership changed");
      expect((await getKitchenAutoPrintStatus("desk")).station).toBeNull();
      expect(sqlite.prepare("SELECT id FROM kitchen_print_jobs WHERE order_id = 2").get()).toBeUndefined();
    } else {
      const resumed = await recovery;
      expect(resumed.review).toHaveLength(1);
      expect(await claimNextKitchenTicket("desk", resumed.station!.leaseVersion, actor)).toBeTruthy();
      expect(await claimNextKitchenTicket("desk", resumed.station!.leaseVersion, actor)).toBeNull();
    }
  } finally { release?.(); vi.useRealTimers(); }
});

it("preserves ownership after lease expiry and resolves a handoff once", async () => {
  await enable();
  sqlite.exec("UPDATE kitchen_print_stations SET lease_expires_at = ''");
  await expect(enableKitchenAutoPrint({ deviceId: "other", deviceLabel: "Other", printerName: "test", actor })).rejects.toThrow();
  const handoff = await requestKitchenAutoPrintHandoff({ deviceId: "other", deviceLabel: "Other", actor });
  const admin = { ...actor, role: "admin" };
  await resolveKitchenAutoPrintHandoff({ handoffId: handoff.id, approve: true, actor: admin });
  await expect(resolveKitchenAutoPrintHandoff({ handoffId: handoff.id, approve: false, actor: admin })).rejects.toThrow();
  expect(sqlite.prepare("SELECT status FROM kitchen_print_handoffs").get()).toEqual({ status: "approved" });
});
