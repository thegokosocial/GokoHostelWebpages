import { and, asc, eq, gt, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { foodOrderItems, foodOrders, kitchenPrintHandoffs, kitchenPrintJobs, kitchenPrintStations, menuItems } from "@/db/schema";
import { isPiRuntime } from "@/lib/runtime";

const STATION_ID = "kitchen";
const LEASE_MS = 3 * 60_000;

export type KitchenPrintActor = { username: string; displayName: string; role: string };
export type KitchenTicketSnapshot = {
  orderNumber: string; guestName: string; guestType: string; roomInfo?: string;
  items: Array<{ name: string; nameKannada?: string; quantity: number }>;
  specialInstructions?: string; createdAt: string;
};

export class KitchenAutoPrintError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

function cloudOnly() {
  if (isPiRuntime()) throw new KitchenAutoPrintError("Automatic kitchen printing is available on the hosted site only.", 503);
}
function nowIso() { return new Date().toISOString(); }
function expiryIso() { return new Date(Date.now() + LEASE_MS).toISOString(); }
function id() { return crypto.randomUUID(); }

export async function getKitchenAutoPrintStatus(deviceId?: string) {
  cloudOnly();
  const db = getDb();
  const now = nowIso();
  const station = (await db.select().from(kitchenPrintStations).where(eq(kitchenPrintStations.id, STATION_ID)).limit(1))[0] || null;
  const active = station && station.leaseExpiresAt > now ? station : null;
  const handoff = active
    ? (await db.select().from(kitchenPrintHandoffs).where(and(eq(kitchenPrintHandoffs.status, "pending"), eq(kitchenPrintHandoffs.stationLeaseVersion, active.leaseVersion))).orderBy(asc(kitchenPrintHandoffs.createdAt)).limit(1))[0] || null
    : null;
  const review = await db.select({ count: sql<number>`count(*)` }).from(kitchenPrintJobs).where(eq(kitchenPrintJobs.status, "needs_review"));
  return {
    supported: true,
    station: active ? {
      state: active.state, deviceLabel: active.deviceLabel, printerName: active.printerName,
      ownerDisplayName: active.ownerDisplayName, ownerUsername: active.ownerUsername,
      leaseVersion: active.leaseVersion, isCurrentDevice: active.deviceId === deviceId,
      pausedReason: active.pausedReason,
    } : null,
    handoff: handoff ? {
      id: handoff.id, requesterDisplayName: handoff.requesterDisplayName,
      requesterDeviceLabel: handoff.requesterDeviceLabel, requesterDeviceId: handoff.requesterDeviceId,
    } : null,
    reviewCount: Number(review[0]?.count || 0),
  };
}

export async function enableKitchenAutoPrint(input: { deviceId: string; deviceLabel: string; printerName: string; actor: KitchenPrintActor }) {
  cloudOnly();
  if (!input.deviceId || !input.deviceLabel || !input.printerName) throw new KitchenAutoPrintError("Connect a Bluetooth printer before enabling auto-print.", 400);
  const db = getDb();
  const now = nowIso();
  const existing = (await db.select().from(kitchenPrintStations).where(eq(kitchenPrintStations.id, STATION_ID)).limit(1))[0];
  if (existing && existing.leaseExpiresAt > now && (existing.deviceId !== input.deviceId || existing.ownerUsername !== input.actor.username)) {
    throw new KitchenAutoPrintError(`Auto-print is enabled on ${existing.ownerDisplayName}'s ${existing.deviceLabel}.`, 409);
  }
  // A fresh activation timestamp doubles as the lease generation and order cutoff.
  const leaseVersion = Math.max(Date.parse(now), (existing?.leaseVersion ?? 0) + 1);
  const row = {
    id: STATION_ID, deviceId: input.deviceId, deviceLabel: input.deviceLabel.slice(0, 80), printerName: input.printerName.slice(0, 120),
    ownerUsername: input.actor.username, ownerDisplayName: input.actor.displayName, ownerRole: input.actor.role,
    state: "active", leaseVersion: Math.max(1, leaseVersion), leaseExpiresAt: expiryIso(), pausedReason: "", updatedAt: now,
  };
  if (existing) {
    const changed = await db.update(kitchenPrintStations).set(row).where(and(eq(kitchenPrintStations.id, STATION_ID), eq(kitchenPrintStations.leaseVersion, existing.leaseVersion))).returning();
    if (!changed.length) throw new KitchenAutoPrintError("Printer ownership changed. Refresh and retry.");
  }
  else await db.insert(kitchenPrintStations).values(row);
  return getKitchenAutoPrintStatus(input.deviceId);
}

export async function renewKitchenAutoPrint(deviceId: string, leaseVersion: number) {
  cloudOnly();
  const db = getDb();
  const result = await db.update(kitchenPrintStations).set({ leaseExpiresAt: expiryIso(), updatedAt: nowIso() })
    .where(and(eq(kitchenPrintStations.id, STATION_ID), eq(kitchenPrintStations.deviceId, deviceId), eq(kitchenPrintStations.leaseVersion, leaseVersion), eq(kitchenPrintStations.state, "active"), gt(kitchenPrintStations.leaseExpiresAt, nowIso()))).returning();
  if (!result.length) throw new KitchenAutoPrintError("This device is no longer the active auto-print station.");
}

export async function pauseKitchenAutoPrint(deviceId: string, leaseVersion: number, reason: string) {
  cloudOnly();
  const db = getDb();
  await db.update(kitchenPrintStations).set({ state: "paused", pausedReason: reason.slice(0, 240), updatedAt: nowIso() })
    .where(and(eq(kitchenPrintStations.id, STATION_ID), eq(kitchenPrintStations.deviceId, deviceId), eq(kitchenPrintStations.leaseVersion, leaseVersion)));
}

export async function disableKitchenAutoPrint(deviceId: string, leaseVersion: number, actor: KitchenPrintActor) {
  cloudOnly();
  const db = getDb();
  const station = (await db.select().from(kitchenPrintStations).where(eq(kitchenPrintStations.id, STATION_ID)))[0];
  if (!station || station.leaseVersion !== leaseVersion) throw new KitchenAutoPrintError("Printer ownership changed. Refresh and retry.");
  if (actor.role !== "admin" && (station.ownerUsername !== actor.username || station.deviceId !== deviceId)) throw new KitchenAutoPrintError("Only an admin can stop another station.", 403);
  const changed = await db.update(kitchenPrintStations).set({ leaseExpiresAt: nowIso(), state: "paused", pausedReason: "Disabled", updatedAt: nowIso() })
    .where(and(eq(kitchenPrintStations.id, STATION_ID), eq(kitchenPrintStations.leaseVersion, leaseVersion))).returning();
  if (!changed.length) throw new KitchenAutoPrintError("Printer ownership changed. Refresh and retry.");
  await db.update(kitchenPrintHandoffs).set({ status: "declined", resolvedBy: actor.username, resolvedAt: nowIso() }).where(and(eq(kitchenPrintHandoffs.stationLeaseVersion, leaseVersion), eq(kitchenPrintHandoffs.status, "pending")));
}

export async function requestKitchenAutoPrintHandoff(input: { deviceId: string; deviceLabel: string; actor: KitchenPrintActor }) {
  cloudOnly();
  const db = getDb();
  const station = (await db.select().from(kitchenPrintStations).where(and(eq(kitchenPrintStations.id, STATION_ID), gt(kitchenPrintStations.leaseExpiresAt, nowIso()))).limit(1))[0];
  if (!station) throw new KitchenAutoPrintError("No active auto-print station needs a handoff.", 409);
  const existing = (await db.select().from(kitchenPrintHandoffs).where(and(eq(kitchenPrintHandoffs.status, "pending"), eq(kitchenPrintHandoffs.stationLeaseVersion, station.leaseVersion), eq(kitchenPrintHandoffs.requesterDeviceId, input.deviceId))).limit(1))[0];
  if (existing) return existing;
  const handoff = { id: id(), stationLeaseVersion: station.leaseVersion, requesterDeviceId: input.deviceId, requesterDeviceLabel: input.deviceLabel.slice(0, 80), requesterUsername: input.actor.username, requesterDisplayName: input.actor.displayName, status: "pending", resolvedBy: "", resolvedAt: "", createdAt: nowIso() };
  await db.insert(kitchenPrintHandoffs).values(handoff);
  return handoff;
}

export async function resolveKitchenAutoPrintHandoff(input: { handoffId: string; approve: boolean; actor: KitchenPrintActor }) {
  cloudOnly();
  if (input.actor.role !== "admin") throw new KitchenAutoPrintError("Only an admin can approve a printer handoff.", 403);
  const db = getDb();
  const handoff = (await db.select().from(kitchenPrintHandoffs).where(and(eq(kitchenPrintHandoffs.id, input.handoffId), eq(kitchenPrintHandoffs.status, "pending"))).limit(1))[0];
  if (!handoff) throw new KitchenAutoPrintError("This handoff request is no longer pending.", 409);
  if (input.approve) await disableKitchenAutoPrint("", handoff.stationLeaseVersion, input.actor);
  await db.update(kitchenPrintHandoffs).set({ status: input.approve ? "approved" : "declined", resolvedBy: input.actor.username, resolvedAt: nowIso() }).where(eq(kitchenPrintHandoffs.id, handoff.id));
}

export async function enqueueKitchenTicket(orderId: number) {
  if (isPiRuntime()) return;
  const db = getDb();
  const [station] = await db.select().from(kitchenPrintStations).where(and(
    eq(kitchenPrintStations.id, STATION_ID), eq(kitchenPrintStations.state, "active"),
    gt(kitchenPrintStations.leaseExpiresAt, nowIso())
  )).limit(1);
  if (!station) return;
  const order = (await db.select().from(foodOrders).where(eq(foodOrders.id, orderId)).limit(1))[0];
  if (!order || !(Date.parse(order.createdAt) > station.leaseVersion) || order.status === "pending_approval" || order.status === "cancelled" || order.guestName === "Quick sale") return;
  const items = await db.select({ name: foodOrderItems.itemName, quantity: foodOrderItems.quantity, nameKannada: menuItems.nameKannada, status: foodOrderItems.status })
    .from(foodOrderItems).leftJoin(menuItems, eq(foodOrderItems.menuItemId, menuItems.id)).where(eq(foodOrderItems.orderId, orderId));
  const ticket: KitchenTicketSnapshot = { orderNumber: order.orderNumber, guestName: order.guestName, guestType: order.guestType, roomInfo: order.roomInfo || undefined, items: items.filter((item) => item.status !== "voided").map((item) => ({ name: item.name, nameKannada: item.nameKannada || undefined, quantity: item.quantity })), specialInstructions: order.specialInstructions || undefined, createdAt: order.createdAt };
  const now = nowIso();
  await db.insert(kitchenPrintJobs).values({ id: id(), orderId, ticketJson: JSON.stringify(ticket), status: "queued", claimedLeaseVersion: station.leaseVersion, claimedAt: "", printedAt: "", errorMessage: "", createdAt: now, updatedAt: now }).onConflictDoNothing();
}

export async function claimNextKitchenTicket(deviceId: string, leaseVersion: number) {
  cloudOnly();
  const db = getDb();
  const station = (await db.select().from(kitchenPrintStations).where(and(eq(kitchenPrintStations.id, STATION_ID), eq(kitchenPrintStations.deviceId, deviceId), eq(kitchenPrintStations.leaseVersion, leaseVersion), eq(kitchenPrintStations.state, "active"), gt(kitchenPrintStations.leaseExpiresAt, nowIso()))).limit(1))[0];
  if (!station) throw new KitchenAutoPrintError("This device is no longer the active auto-print station.");
  // Legacy jobs have no generation. Never replay them or a prior station's backlog.
  const eligible = and(eq(kitchenPrintJobs.status, "queued"), eq(kitchenPrintJobs.claimedLeaseVersion, leaseVersion));
  const job = (await db.select().from(kitchenPrintJobs).where(eligible).orderBy(asc(kitchenPrintJobs.createdAt)).limit(1))[0];
  if (!job) return null;
  const updated = await db.update(kitchenPrintJobs).set({ status: "printing", errorMessage: `claim-device:${deviceId}`, claimedLeaseVersion: leaseVersion, claimedAt: nowIso(), updatedAt: nowIso() }).where(and(eq(kitchenPrintJobs.id, job.id), eligible, sql`exists (select 1 from kitchen_print_stations where id = ${STATION_ID} and device_id = ${deviceId} and lease_version = ${leaseVersion} and state = 'active' and lease_expires_at > ${nowIso()})`)).returning();
  return updated[0] ? { id: updated[0].id, ticket: JSON.parse(updated[0].ticketJson) as KitchenTicketSnapshot } : null;
}

export async function finishKitchenTicket(input: { jobId: string; deviceId: string; leaseVersion: number; outcome: "printed" | "needs_review"; errorMessage?: string }) {
  cloudOnly();
  const db = getDb();
  const job = (await db.select().from(kitchenPrintJobs).where(and(eq(kitchenPrintJobs.id, input.jobId), eq(kitchenPrintJobs.status, "printing"), eq(kitchenPrintJobs.claimedLeaseVersion, input.leaseVersion), eq(kitchenPrintJobs.errorMessage, `claim-device:${input.deviceId}`))).limit(1))[0];
  if (!job) throw new KitchenAutoPrintError("This ticket is no longer owned by this printer.");
  await db.update(kitchenPrintJobs).set({ status: input.outcome, printedAt: input.outcome === "printed" ? nowIso() : "", errorMessage: (input.errorMessage || "").slice(0, 500), updatedAt: nowIso() }).where(and(eq(kitchenPrintJobs.id, input.jobId), eq(kitchenPrintJobs.status, "printing"), eq(kitchenPrintJobs.claimedLeaseVersion, input.leaseVersion)));
}
