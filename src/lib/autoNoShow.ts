import { claimDueNoShowPmsRetry, getBookingDetail, getChannelConfig, getDueNoShowPmsRetries, getReleasedBookingsEligibleForAutoNoShow, getRoomTypeMappings, transitionBookingStatus, unassignBookingBeds, updateBookingFull, addBookingHistoryEntry } from "@/db/queries";
import { pushNoShow } from "@/lib/aiosell";
import { otaFingerprint, pushIfOtaChanged } from "@/lib/aiosellSync";
import { roomCodesFromChannelBooking, requestedDormsForCodes } from "@/lib/channelAutoAssign";
import { occupiedNights } from "@/lib/inventoryAvailability";
import { dispatchPush, notificationDate, notificationFirstName } from "@/lib/pushNotify";
import { MAX_NO_SHOW_PMS_ATTEMPTS, nextNoShowPmsRetryAt } from "@/lib/noShowPmsRetry";
import { todayIST } from "@/lib/utils";

function isBookingDotCom(platform?: string | null) {
  return (platform || "").toLowerCase().replace(/[._\s-]/g, "") === "bookingcom";
}

type NoShowSyncOutcome = { sent: boolean; retryScheduled: boolean; exhausted: boolean };

export async function syncNoShow(bookingId: number, booking: {
  platform?: string | null; bookingRef?: string | null; cmBookingId?: string | null; noShowPmsAttemptCount?: number | null;
}): Promise<NoShowSyncOutcome> {
  const attemptedAtDate = new Date();
  const attemptedAt = attemptedAtDate.toISOString();
  const ids = [booking.bookingRef, booking.cmBookingId].filter((id, index, values): id is string => Boolean(id) && values.indexOf(id) === index);
  if (!isBookingDotCom(booking.platform) || !ids.length) {
    await updateBookingFull(bookingId, { noShowPmsStatus: "not_required", noShowPmsError: "", noShowPmsAttemptedAt: attemptedAt, noShowPmsNextRetryAt: "" });
    return { sent: true, retryScheduled: false, exhausted: false };
  }
  let httpStatus: number | undefined;
  try {
    const config = await getChannelConfig();
    if (!config?.isActive) throw new Error("Aiosell channel manager is not active");
    let result: Awaited<ReturnType<typeof pushNoShow>> | undefined;
    for (const [index, id] of ids.entries()) {
      result = await pushNoShow({ hotelCode: config.hotelCode, pmsId: config.pmsId, apiBaseUrl: config.apiBaseUrl, apiUsername: config.apiUsername, apiPassword: config.apiPassword }, id);
      httpStatus = result.httpStatus;
      if (result.success || index === ids.length - 1) break;
    }
    if (!result?.success) throw new Error(result?.message || "Aiosell rejected the no-show update");
    await updateBookingFull(bookingId, { noShowPmsStatus: "sent", noShowPmsError: "", noShowPmsAttemptedAt: attemptedAt, noShowPmsNextRetryAt: "" });
    return { sent: true, retryScheduled: false, exhausted: false };
  } catch (error: any) {
    const attemptCount = Number(booking.noShowPmsAttemptCount || 0) + 1;
    const nextRetryAt = nextNoShowPmsRetryAt(attemptCount, httpStatus, attemptedAtDate);
    await updateBookingFull(bookingId, {
      noShowPmsStatus: "failed", noShowPmsError: error?.message || "Aiosell no-show update failed", noShowPmsAttemptedAt: attemptedAt,
      noShowPmsAttemptCount: attemptCount, noShowPmsNextRetryAt: nextRetryAt,
    });
    return { sent: false, retryScheduled: Boolean(nextRetryAt), exhausted: attemptCount >= MAX_NO_SHOW_PMS_ATTEMPTS };
  }
}

/** Retry only due, transient provider failures. A lease protects against duplicate cron delivery. */
export async function retryFailedNoShowPmsSyncs(now = new Date()) {
  const nowIso = now.toISOString();
  const leaseUntil = new Date(now.getTime() + 5 * 60_000).toISOString();
  const candidates = await getDueNoShowPmsRetries(nowIso, MAX_NO_SHOW_PMS_ATTEMPTS);
  let attempted = 0;
  let sent = 0;
  let rescheduled = 0;
  let exhausted = 0;
  for (const candidate of candidates) {
    if (!await claimDueNoShowPmsRetry(candidate.id, nowIso, leaseUntil, MAX_NO_SHOW_PMS_ATTEMPTS)) continue;
    attempted++;
    const result = await syncNoShow(candidate.id, candidate);
    if (result.sent) sent++;
    if (result.retryScheduled) rescheduled++;
    if (result.exhausted) {
      exhausted++;
      await dispatchPush({
        notificationType: "operations.inventory_sync_failed",
        title: "Aiosell No-show Needs Attention",
        body: "A no-show update failed after all automatic retries; retry it manually from Bookings",
        url: "/admin?section=bookings",
        eventId: `no-show-pms-retry-exhausted-${candidate.id}`,
        tag: "no-show-pms-retry-exhausted",
      });
    }
  }
  return { scanned: candidates.length, attempted, sent, rescheduled, exhausted };
}

export async function runAutomaticNoShows(today = todayIST()) {
  const candidates = await getReleasedBookingsEligibleForAutoNoShow(today);
  let marked = 0;
  let skipped = 0;
  for (const candidate of candidates) {
    if (!isBookingDotCom(candidate.platform)) { skipped++; continue; }
    const detail = await getBookingDetail(candidate.id);
    if (!detail || detail.booking.status !== "guest_declined" || detail.booking.checkinDate >= today) { skipped++; continue; }

    const dates = occupiedNights(detail.booking.checkinDate, detail.booking.checkoutDate);
    let dormIds = detail.assignments.filter((assignment) => assignment.status === "assigned").map((assignment) => assignment.dormId);
    if (!dormIds.length) {
      const mappings = await getRoomTypeMappings();
      dormIds = requestedDormsForCodes(roomCodesFromChannelBooking(null, detail.booking.roomType, detail.booking.rawData), mappings || []).dormIds;
    }
    const before = await otaFingerprint(dormIds, dates);
    const claimed = await transitionBookingStatus(candidate.id, ["guest_declined"], { status: "no_show" });
    if (!claimed) { skipped++; continue; }

    await unassignBookingBeds(candidate.id);
    await syncNoShow(candidate.id, detail.booking);
    await addBookingHistoryEntry({
      bookingId: candidate.id,
      action: "Auto-marked No-Show",
      details: `Automatically marked no-show on ${today} after the released check-in date`,
      performedBy: "system",
    });
    await dispatchPush({
      notificationType: "booking.no_show",
      title: "Booking Auto-marked No-show",
      body: `${notificationFirstName(detail.booking.guestName)} · Check-in ${notificationDate(detail.booking.checkinDate)}`,
      url: "/admin?section=bookings",
      eventId: `booking-auto-no-show-${candidate.id}`,
    });
    const inventory = await pushIfOtaChanged(before, dormIds, dates).catch((error) => ({ accepted: false, message: error?.message || "Aiosell inventory push failed" }));
    if (inventory && !inventory.accepted) await dispatchPush({
      notificationType: "operations.inventory_sync_failed",
      title: "Inventory Sync Failed",
      body: "Auto-marked no-show saved, but channel availability needs attention",
      url: "/admin?section=management",
      eventId: `inventory-auto-no-show-${candidate.id}`,
      tag: "inventory-sync-failure",
    });
    marked++;
  }
  return { scanned: candidates.length, marked, skipped };
}
