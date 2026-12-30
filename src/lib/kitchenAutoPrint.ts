import { and, asc, eq, gt, gte, lte, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { foodOrderItems, foodOrders, kitchenPrintHandoffs, kitchenPrintJobs, kitchenPrintStations, menuItems, kitchenPrintSessions, kitchenPrintDisconnects, kitchenPrintAttempts } from "@/db/schema";
import { getSetting } from "@/db/queries";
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
  const session = station?.sessionId ? (await db.select().from(kitchenPrintSessions).where(eq(kitchenPrintSessions.id, station.sessionId)))[0] : null;
  const active = station && (session ? !session.stoppedAt : station.leaseExpiresAt > now) ? station : null;
  // Reading status must never make a live or queued transport attempt reprintable.
  const reviewScope = and(eq(kitchenPrintJobs.status, "needs_review"), eq(kitchenPrintJobs.sessionId, active?.sessionId || "__no_active_session__"));
  const handoff = active
    ? (await db.select().from(kitchenPrintHandoffs).where(and(eq(kitchenPrintHandoffs.status, "pending"), eq(kitchenPrintHandoffs.stationLeaseVersion, active.leaseVersion))).orderBy(asc(kitchenPrintHandoffs.createdAt)).limit(1))[0] || null
    : null;
  const review = await db.select({ count: sql<number>`count(*)` }).from(kitchenPrintJobs).where(reviewScope);
  return {
    supported: true,
    station: active ? {
      sessionId: active.sessionId, leaseExpiresAt: active.leaseExpiresAt, state: active.state, deviceLabel: active.deviceLabel, printerName: active.printerName,
      ownerDisplayName: active.ownerDisplayName, ownerUsername: active.ownerUsername,
      leaseVersion: active.leaseVersion, isCurrentDevice: active.deviceId === deviceId,
      pausedReason: active.pausedReason,
    } : null,
    handoff: handoff ? {
      id: handoff.id, requesterDisplayName: handoff.requesterDisplayName,
      requesterDeviceLabel: handoff.requesterDeviceLabel, requesterDeviceId: handoff.requesterDeviceId,
    } : null,
    reviewCount: Number(review[0]?.count || 0),
    review: (await db.select().from(kitchenPrintJobs).where(reviewScope).orderBy(asc(kitchenPrintJobs.createdAt)).limit(100)).map(job => ({ id: job.id, reason: job.reviewReason || "uncertain", ticket: JSON.parse(job.ticketJson) as KitchenTicketSnapshot })),
  };
}

export async function enableKitchenAutoPrint(input: { deviceId: string; deviceLabel: string; printerName: string; actor: KitchenPrintActor }) {
  cloudOnly();
  if (!input.deviceId || !input.deviceLabel || !input.printerName) throw new KitchenAutoPrintError("Connect a Bluetooth printer before enabling auto-print.", 400);
  const db = getDb();
  const now = nowIso();
  const existing = (await db.select().from(kitchenPrintStations).where(eq(kitchenPrintStations.id, STATION_ID)).limit(1))[0];
  const existingSession = existing?.sessionId ? (await db.select().from(kitchenPrintSessions).where(eq(kitchenPrintSessions.id, existing.sessionId)))[0] : null;
  if (existing && (existingSession ? !existingSession.stoppedAt : existing.leaseExpiresAt > now) && (existing.deviceId !== input.deviceId || existing.ownerUsername !== input.actor.username)) {
    throw new KitchenAutoPrintError(`Auto-print is enabled on ${existing.ownerDisplayName}'s ${existing.deviceLabel}.`, 409);
  }
  // A fresh activation timestamp doubles as the lease generation and order cutoff.
  const leaseVersion = Math.max(Date.parse(now), (existing?.leaseVersion ?? 0) + 1);
  const row = {
    id: STATION_ID, sessionId: id(), resumeAfter: now, deviceId: input.deviceId, deviceLabel: input.deviceLabel.slice(0, 80), printerName: input.printerName.slice(0, 120),
    ownerUsername: input.actor.username, ownerDisplayName: input.actor.displayName, ownerRole: input.actor.role,
    state: "active", leaseVersion: Math.max(1, leaseVersion), leaseExpiresAt: expiryIso(), pausedReason: "", updatedAt: now,
  };
  if (existing) {
    const changed = await db.update(kitchenPrintStations).set(row).where(and(eq(kitchenPrintStations.id, STATION_ID), eq(kitchenPrintStations.leaseVersion, existing.leaseVersion))).returning();
    if (!changed.length) throw new KitchenAutoPrintError("Printer ownership changed. Refresh and retry.");
  }
  else await db.insert(kitchenPrintStations).values(row);
  if (existing?.sessionId) await db.update(kitchenPrintSessions).set({ stoppedAt: now, stopReason: "Replaced" }).where(and(eq(kitchenPrintSessions.id, existing.sessionId), eq(kitchenPrintSessions.stoppedAt, "")));
  await db.insert(kitchenPrintSessions).values({ id: row.sessionId, deviceId: input.deviceId, ownerUsername: input.actor.username, enabledAt: new Date(leaseVersion).toISOString() });
  return getKitchenAutoPrintStatus(input.deviceId);
}

async function assertStationOwner(deviceId: string, leaseVersion: number, actor?: KitchenPrintActor) {
  const station = (await getDb().select().from(kitchenPrintStations).where(eq(kitchenPrintStations.id, STATION_ID)))[0];
  if (!station || station.deviceId !== deviceId || station.leaseVersion !== leaseVersion || (actor && station.ownerUsername !== actor.username)) throw new KitchenAutoPrintError("This device is no longer the active auto-print station.");
  return station;
}

export async function renewKitchenAutoPrint(deviceId: string, leaseVersion: number, actor?: KitchenPrintActor) {
  cloudOnly();
  await assertStationOwner(deviceId, leaseVersion, actor);
  const db = getDb();
  const result = await db.update(kitchenPrintStations).set({ leaseExpiresAt: expiryIso(), updatedAt: nowIso() })
    .where(and(eq(kitchenPrintStations.id, STATION_ID), eq(kitchenPrintStations.deviceId, deviceId), eq(kitchenPrintStations.leaseVersion, leaseVersion), eq(kitchenPrintStations.state, "active"), gt(kitchenPrintStations.leaseExpiresAt, nowIso()))).returning();
  if (!result.length) throw new KitchenAutoPrintError("This device is no longer the active auto-print station.");
}

export async function pauseKitchenAutoPrint(deviceId: string, leaseVersion: number, reason: string, actor?: KitchenPrintActor) {
  cloudOnly();
  await assertStationOwner(deviceId, leaseVersion, actor);
  const db = getDb();
  await db.update(kitchenPrintStations).set({ state: "paused", pausedReason: reason.slice(0, 240), updatedAt: nowIso() })
    .where(and(eq(kitchenPrintStations.id, STATION_ID), eq(kitchenPrintStations.deviceId, deviceId), eq(kitchenPrintStations.leaseVersion, leaseVersion)));
}

export async function disableKitchenAutoPrint(deviceId: string, leaseVersion: number, actor: KitchenPrintActor, handoffId?: string) {
  cloudOnly();
  const db = getDb();
  const station = (await db.select().from(kitchenPrintStations).where(eq(kitchenPrintStations.id, STATION_ID)))[0];
  if (!station || station.leaseVersion !== leaseVersion) throw new KitchenAutoPrintError("Printer ownership changed. Refresh and retry.");
  if (actor.role !== "admin" && (station.ownerUsername !== actor.username || station.deviceId !== deviceId)) throw new KitchenAutoPrintError("Only an admin can stop another station.", 403);
  const changed = await db.update(kitchenPrintStations).set({ leaseVersion: Math.max(Date.now(), leaseVersion + 1), leaseExpiresAt: nowIso(), state: "paused", pausedReason: "Disabled", updatedAt: nowIso() })
    .where(and(eq(kitchenPrintStations.id, STATION_ID), eq(kitchenPrintStations.leaseVersion, leaseVersion))).returning();
  if (!changed.length) throw new KitchenAutoPrintError("Printer ownership changed. Refresh and retry.");
  if (station.sessionId) await db.update(kitchenPrintSessions).set({ stoppedAt: nowIso(), stopReason: "Disabled" }).where(and(eq(kitchenPrintSessions.id, station.sessionId), eq(kitchenPrintSessions.stoppedAt, "")));
  await db.update(kitchenPrintHandoffs).set({ status: "declined", resolvedBy: actor.username, resolvedAt: nowIso() }).where(and(eq(kitchenPrintHandoffs.stationLeaseVersion, leaseVersion), eq(kitchenPrintHandoffs.status, "pending"), handoffId ? sql`${kitchenPrintHandoffs.id} <> ${handoffId}` : undefined));
}

export async function requestKitchenAutoPrintHandoff(input: { deviceId: string; deviceLabel: string; actor: KitchenPrintActor }) {
  cloudOnly();
  const db = getDb();
  const station = (await db.select().from(kitchenPrintStations).where(and(eq(kitchenPrintStations.id, STATION_ID), sql`exists (select 1 from kitchen_print_sessions where id = ${kitchenPrintStations.sessionId} and stopped_at = '')`)).limit(1))[0];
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
  const resolvedAt = nowIso();
  const changed = await db.update(kitchenPrintHandoffs).set({ status: input.approve ? "approved" : "declined", resolvedBy: input.actor.username, resolvedAt }).where(and(eq(kitchenPrintHandoffs.id, handoff.id), eq(kitchenPrintHandoffs.status, "pending"))).returning();
  if (!changed.length) throw new KitchenAutoPrintError("This handoff was already resolved.");
  if (input.approve) {
    try { await disableKitchenAutoPrint("", handoff.stationLeaseVersion, input.actor, handoff.id); }
    catch (error) {
      await db.update(kitchenPrintHandoffs).set({ status: "pending", resolvedBy: "", resolvedAt: "" }).where(and(eq(kitchenPrintHandoffs.id, handoff.id), eq(kitchenPrintHandoffs.status, "approved"), eq(kitchenPrintHandoffs.resolvedAt, resolvedAt)));
      throw error;
    }
  }
}

async function snapshot(orderId: number) {
  const db = getDb();
  const order = (await db.select().from(foodOrders).where(eq(foodOrders.id, orderId)))[0];
  if (!order || ["pending_approval", "cancelled"].includes(order.status || "") || order.guestName === "Quick sale") return null;
  const kannada = (await getSetting("food_kannada_kitchen_print")) !== "false";
  const items = await db.select({ name: foodOrderItems.itemName, quantity: foodOrderItems.quantity, nameKannada: menuItems.nameKannada, status: foodOrderItems.status })
    .from(foodOrderItems).leftJoin(menuItems, eq(foodOrderItems.menuItemId, menuItems.id)).where(eq(foodOrderItems.orderId, orderId));
  const ticket: KitchenTicketSnapshot = { orderNumber: order.orderNumber, guestName: order.guestName, guestType: order.guestType, roomInfo: order.roomInfo || undefined, items: items.filter(item => item.status !== "voided").map(item => ({ name: item.name, quantity: item.quantity, nameKannada: kannada ? item.nameKannada || undefined : undefined })), specialInstructions: order.specialInstructions || undefined, createdAt: order.createdAt };
  return { order, ticket };
}

export async function enqueueKitchenTicket(orderId: number) {
  if (isPiRuntime()) return;
  const db = getDb();
  const item = await snapshot(orderId);
  if (!item) return;
  const now = nowIso();
  // Select the current generation inside the insert: recovery may advance it
  // while the order snapshot is loading. Recovering accepts work but not claims.
  await db.run(sql`insert or ignore into kitchen_print_jobs (id, order_id, ticket_json, status, session_id, claimed_lease_version, created_at, updated_at)
    select ${id()}, ${orderId}, ${JSON.stringify(item.ticket)}, 'queued', s.session_id, s.lease_version, ${now}, ${now}
    from kitchen_print_stations s join kitchen_print_sessions p on p.id = s.session_id
    where s.id = ${STATION_ID} and p.stopped_at = ''
      and (s.state = 'active' or (s.state = 'paused' and s.paused_reason = 'Recovering'))
      and s.lease_expires_at > ${now} and ${Date.parse(item.order.createdAt)} > s.lease_version`);
}

export async function claimNextKitchenTicket(deviceId: string, leaseVersion: number, actor?: KitchenPrintActor, reviewJobId?: string) {
  cloudOnly();
  const db = getDb();
  const station = await assertStationOwner(deviceId, leaseVersion, actor);
  if (station.state !== "active" || station.leaseExpiresAt <= nowIso()) throw new KitchenAutoPrintError("This device is no longer the active auto-print station.");
  const eligible = reviewJobId
    ? and(eq(kitchenPrintJobs.id, reviewJobId), eq(kitchenPrintJobs.status, "needs_review"), eq(kitchenPrintJobs.sessionId, station.sessionId))
    : and(eq(kitchenPrintJobs.status, "queued"), eq(kitchenPrintJobs.sessionId, station.sessionId), eq(kitchenPrintJobs.claimedLeaseVersion, leaseVersion));
  const job = (await db.select().from(kitchenPrintJobs).where(eligible).orderBy(asc(kitchenPrintJobs.createdAt)).limit(1))[0];
  if (!job) return null;
  const fresh = await snapshot(job.orderId);
  if (!fresh || ["served", "completed"].includes(fresh.order.status || "")) {
    await db.update(kitchenPrintJobs).set({ status: "printed", reviewReason: "handled" }).where(and(eq(kitchenPrintJobs.id, job.id), eligible));
    return null;
  }
  const attemptId = id();
  const updated = await db.update(kitchenPrintJobs).set({ status: "printing", attemptId, claimedLeaseVersion: leaseVersion, claimedAt: nowIso(), updatedAt: nowIso() }).where(and(eq(kitchenPrintJobs.id, job.id), eligible, sql`exists (select 1 from kitchen_print_stations where id = ${STATION_ID} and device_id = ${deviceId} and lease_version = ${leaseVersion} and state = 'active' and lease_expires_at > ${nowIso()})`)).returning();
  if (!updated.length) return null;
  await db.insert(kitchenPrintAttempts).values({ id: attemptId, jobId: job.id, deviceId, ownerUsername: station.ownerUsername, leaseVersion, startedAt: nowIso() });
  return { id: job.id, attemptId, ticket: fresh.ticket };
}

export async function finishKitchenTicket(input: { jobId: string; attemptId?: string; deviceId: string; leaseVersion: number; outcome: "printed" | "needs_review"; errorMessage?: string; actor?: KitchenPrintActor }) {
  cloudOnly();
  const db = getDb();
  const attempt = (await db.select().from(kitchenPrintAttempts).where(and(eq(kitchenPrintAttempts.jobId, input.jobId), eq(kitchenPrintAttempts.deviceId, input.deviceId), eq(kitchenPrintAttempts.leaseVersion, input.leaseVersion), input.attemptId ? eq(kitchenPrintAttempts.id, input.attemptId) : undefined)).orderBy(asc(kitchenPrintAttempts.startedAt)))[0];
  if (!attempt || (input.actor && attempt.ownerUsername !== input.actor.username)) throw new KitchenAutoPrintError("This ticket is no longer owned by this printer.");
  if (attempt.outcome && attempt.outcome !== input.outcome) throw new KitchenAutoPrintError("Ticket outcome already recorded.");
  await db.update(kitchenPrintAttempts).set({ outcome: input.outcome, finishedAt: nowIso() }).where(and(eq(kitchenPrintAttempts.id, attempt.id), eq(kitchenPrintAttempts.outcome, "")));
  const result = (await db.select().from(kitchenPrintAttempts).where(eq(kitchenPrintAttempts.id, attempt.id)))[0];
  if (result.outcome !== input.outcome) throw new KitchenAutoPrintError("Ticket outcome already recorded.");
  await db.update(kitchenPrintJobs).set({ status: input.outcome, reviewReason: input.outcome === "needs_review" ? "uncertain" : "", printedAt: input.outcome === "printed" ? nowIso() : "", errorMessage: "", updatedAt: nowIso() }).where(and(eq(kitchenPrintJobs.id, input.jobId), eq(kitchenPrintJobs.attemptId, attempt.id), or(eq(kitchenPrintJobs.status, "printing"), eq(kitchenPrintJobs.status, "needs_review"))));
}

export async function reportPrinterDisconnect(input: { deviceId: string; leaseVersion: number; sessionId: string; intervalId: string; startedAt: string; actor: KitchenPrintActor }) {
  const db = getDb();
  const session = (await db.select().from(kitchenPrintSessions).where(eq(kitchenPrintSessions.id, input.sessionId)))[0];
  if (!session || session.deviceId !== input.deviceId || session.ownerUsername !== input.actor.username) throw new KitchenAutoPrintError("Printer session changed.");
  const time = Date.parse(input.startedAt);
  if (!input.intervalId || !Number.isFinite(time) || time < Date.parse(session.enabledAt) || time > Date.now() + 5000 || Date.now() - time > 24 * 3600_000) throw new KitchenAutoPrintError("Disconnect time could not be verified. Review orders manually.", 400);
  if (session.stoppedAt && input.startedAt >= session.stoppedAt) return;
  await db.insert(kitchenPrintDisconnects).values({ id: input.intervalId, sessionId: input.sessionId, startedAt: new Date(time).toISOString(), endedAt: session.stoppedAt, receivedAt: nowIso() }).onConflictDoNothing();
  if (session.stoppedAt) await reconcileDisconnects(session.id, session.stoppedAt);
  await db.update(kitchenPrintStations).set({ state: "paused", pausedReason: "Printer disconnected" }).where(and(eq(kitchenPrintStations.sessionId, input.sessionId), eq(kitchenPrintStations.leaseVersion, input.leaseVersion)));
}

async function reconcileDisconnects(sessionId: string, end: string) {
  const db = getDb();
  const intervals = await db.select().from(kitchenPrintDisconnects).where(eq(kitchenPrintDisconnects.sessionId, sessionId));
  for (const interval of intervals) {
    const until = interval.endedAt || end;
    const orders = await db.select({ id: foodOrders.id }).from(foodOrders).where(and(gte(foodOrders.createdAt, interval.startedAt), lte(foodOrders.createdAt, until)));
    for (const order of orders) {
      const fresh = await snapshot(order.id);
      if (!fresh) continue;
      await db.insert(kitchenPrintJobs).values({ id: id(), orderId: order.id, ticketJson: JSON.stringify(fresh.ticket), sessionId, status: "needs_review", reviewReason: "disconnect", createdAt: fresh.order.createdAt, updatedAt: nowIso() }).onConflictDoNothing();
      await db.update(kitchenPrintJobs).set({ status: "needs_review", reviewReason: "disconnect" }).where(and(eq(kitchenPrintJobs.orderId, order.id), eq(kitchenPrintJobs.sessionId, sessionId), eq(kitchenPrintJobs.status, "queued")));
    }
    await db.update(kitchenPrintDisconnects).set({ endedAt: until }).where(and(eq(kitchenPrintDisconnects.id, interval.id), eq(kitchenPrintDisconnects.endedAt, "")));
  }
}

export async function recoverKitchenPrinter(input: { deviceId: string; leaseVersion: number; sessionId: string; actor: KitchenPrintActor }) {
  const db = getDb();
  const station = await assertStationOwner(input.deviceId, input.leaseVersion, input.actor);
  const session = (await db.select().from(kitchenPrintSessions).where(eq(kitchenPrintSessions.id, input.sessionId)))[0];
  if (!session || session.stoppedAt || station.sessionId !== session.id) throw new KitchenAutoPrintError("Auto-print was stopped. Enable it explicitly to start again.");
  // Freeze claims first. Old callbacks are fenced by the new generation.
  const now = nowIso();
  const leaseVersion = Math.max(Date.now(), station.leaseVersion + 1);
  const changed = await db.update(kitchenPrintStations).set({ state: "paused", pausedReason: "Recovering", leaseVersion, resumeAfter: now, leaseExpiresAt: expiryIso() }).where(and(eq(kitchenPrintStations.sessionId, session.id), eq(kitchenPrintStations.leaseVersion, station.leaseVersion), sql`exists (select 1 from kitchen_print_sessions where id = ${session.id} and stopped_at = '')`)).returning();
  if (!changed.length) throw new KitchenAutoPrintError("Printer ownership changed.");
  await reconcileDisconnects(session.id, now);
  // Only known, unattempted work from this enabled session can continue.
  await db.update(kitchenPrintJobs).set({ claimedLeaseVersion: leaseVersion }).where(and(eq(kitchenPrintJobs.sessionId, session.id), eq(kitchenPrintJobs.status, "queued")));
  const resumed = await db.update(kitchenPrintStations).set({ state: "active", leaseExpiresAt: expiryIso(), pausedReason: "", updatedAt: nowIso() }).where(and(eq(kitchenPrintStations.sessionId, session.id), eq(kitchenPrintStations.leaseVersion, leaseVersion), eq(kitchenPrintStations.pausedReason, "Recovering"), sql`exists (select 1 from kitchen_print_sessions where id = ${session.id} and stopped_at = '')`)).returning();
  if (!resumed.length) throw new KitchenAutoPrintError("Printer ownership changed during recovery.");
  return getKitchenAutoPrintStatus(input.deviceId);
}

export async function handleReviewedTicket(jobId: string) {
  await getDb().update(kitchenPrintJobs).set({ status: "printed", reviewReason: "handled", updatedAt: nowIso() }).where(and(eq(kitchenPrintJobs.id, jobId), eq(kitchenPrintJobs.status, "needs_review"), sql`exists (select 1 from kitchen_print_stations s join kitchen_print_sessions p on p.id = s.session_id where s.id = ${STATION_ID} and s.session_id = ${kitchenPrintJobs.sessionId} and p.stopped_at = '')`));
}
