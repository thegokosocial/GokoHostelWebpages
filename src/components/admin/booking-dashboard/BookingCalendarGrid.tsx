"use client";

import { useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { ChevronDownIcon, ChevronRightIcon, BanIcon } from "lucide-react";
import { BookingTile } from "./BookingTile";
import { getDatesArray, formatDateShort, formatDateCompact, isToday, isWeekend, computeTilePlacements } from "./utils";
import type { DashboardBooking, BedAssignment, CalendarDorm, DateRange, CalendarMarkers } from "./types";

type TilePlacement = {
  booking: DashboardBooking;
  startCol: number;
  spanCols: number;
  isMultiBed: boolean;
  checkinDate: string;
  checkoutDate: string;
};

export function BookingCalendarGrid({
  bookings,
  assignments,
  dorms,
  calendarMarkers,
  dateRange,
  onSelectBooking,
  selectedBookingId,
  onToggleDorm,
}: {
  bookings: DashboardBooking[];
  assignments: BedAssignment[];
  dorms: CalendarDorm[];
  calendarMarkers: CalendarMarkers;
  dateRange: DateRange;
  today: string;
  onSelectBooking: (id: number) => void;
  selectedBookingId: number | null;
  onToggleDorm: (dormId: number) => void;
}) {
  const dates = useMemo(() => getDatesArray(dateRange.startDate, dateRange.endDate), [dateRange]);
  const isCompact = dates.length > 10;
  const colWidth = isCompact ? 64 : 80;

  const bookingMap = useMemo(() => {
    const m = new Map<number, DashboardBooking>();
    bookings.forEach((b) => m.set(b.id, b));
    return m;
  }, [bookings]);
  const bookingIds = useMemo(() => new Set(bookingMap.keys()), [bookingMap]);

  const multiBedBookings = useMemo(() => {
    const counts = new Map<number, number>();
    assignments.filter((a) => a.status === "assigned").forEach((a) => {
      counts.set(a.bookingId, (counts.get(a.bookingId) || 0) + 1);
    });
    const multi = new Set<number>();
    counts.forEach((count, bId) => { if (count > 1) multi.add(bId); });
    return multi;
  }, [assignments]);

  const [detail, setDetail] = useState<{ message: string; dormId: number; date: string; hadHold: boolean } | null>(null);
  useEffect(() => {
    setDetail(null);
  }, [dorms, dates]);
  const detailHasCurrentHold = detail
    ? (dorms.find((dorm) => dorm.id === detail.dormId)?.availability?.[detail.date]?.unassignedOta || 0) > 0
    : false;
  const detailIsHoldMessage = detail?.message.includes("unassigned OTA") ?? false;
  const showDetail = detail && (!detailIsHoldMessage || detailHasCurrentHold);
  const hasHeld = useMemo(
    () => dorms.some((dorm) => dates.some((date) => Boolean(dorm.availability?.[date]?.unassignedOta || dorm.availability?.[date]?.websiteHeld))),
    [dorms, dates],
  );
  const headerStats = useMemo(() => new Map(dates.map((date) => {
    let total = 0, blocked = 0, booked = 0;
    for (const dorm of dorms) {
      const snapshot = dorm.availability?.[date];
      if (!snapshot) continue;
      total += snapshot.total;
      blocked += snapshot.blocked;
      booked += snapshot.assigned + snapshot.unassignedOta + (snapshot.websiteHeld ?? 0);
    }
    const sellable = Math.max(0, total - blocked);
    return [date, { occupancy: sellable > 0 ? Math.round((booked / sellable) * 100) : 0, available: Math.max(0, sellable - booked), booked }];
  })), [dates, dorms]);
  const statusLabel = { website: "Temporary website hold", online: "Online / OTA available", offline: "Walk-in available", block: "Blocked", occupied: "Occupied", held: "Capacity reserved for unassigned OTA bookings" };
  const statusColour = {
    online: "bg-sky-50/80 dark:bg-sky-950/30",
    offline: "bg-emerald-50/80 dark:bg-emerald-950/30",
    block: "bg-orange-50 dark:bg-orange-950/30",
    occupied: "bg-white dark:bg-card",
    website: "bg-zinc-100 dark:bg-zinc-800/50",
    held: "bg-zinc-100 dark:bg-zinc-800/50",
  };

  const gridWidth = dates.length * colWidth;

  return (
    <>
    <div className="min-w-0 shrink-0 space-y-1 pb-2 text-[11px] text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>Nightly totals: online / walk-in / blocked{hasHeld ? " / held" : ""}</span>
        <span className="text-sky-700 dark:text-sky-300">Blue = online / OTA</span>
        <span className="text-emerald-700 dark:text-emerald-300">Green = walk-in</span>
        <span className="text-orange-700 dark:text-orange-300">Orange = blocked</span>
        {hasHeld && <span className="text-zinc-600 dark:text-zinc-300">Grey = held for website checkout or unassigned OTA</span>}
      </div>
      {showDetail && <div role="status" className="flex items-center gap-2 rounded border border-border bg-brand-sand px-2 py-1 dark:bg-zinc-800">
        <span>{detail.message}</span>
        <button type="button" className="ml-auto underline" onClick={() => setDetail(null)}>Dismiss</button>
      </div>}
    </div>
    <div aria-label="Booking calendar" className="isolate min-w-0 max-w-full overflow-x-auto overflow-y-visible overscroll-x-contain rounded-xl border border-border bg-white dark:bg-card">
      <div className="inline-flex min-w-full">
          {/* Sticky left column: dorm/bed labels */}
          <div className="sticky left-0 z-30 w-[124px] shrink-0 border-r border-border bg-white dark:bg-card sm:w-[168px]">
            <div className="sticky top-0 left-0 z-30 flex h-[76px] items-end border-b border-border bg-brand-sand px-2 pb-1 shadow-[0_1px_4px_rgba(45,92,63,0.08)] dark:bg-zinc-800 dark:shadow-[0_1px_4px_rgba(0,0,0,0.4)]">
              <span className="text-[10px] font-medium text-muted-foreground">Dorms / Beds</span>
            </div>
            {(["Occupancy %", "Available", hasHeld ? "Booked / held" : "Booked"] as const).map((label) => <div key={label} className="sticky left-0 z-10 flex h-8 items-center border-b border-border bg-slate-50 px-2 text-[10px] font-medium text-muted-foreground dark:bg-zinc-800/60">{label}</div>)}
            {dorms.map((dorm, dormIdx) => {
              const dormBg = dormIdx % 2 === 0
                ? "bg-emerald-50 dark:bg-emerald-950/30"
                : "bg-sky-50 dark:bg-sky-950/25";
              return (
                <div key={dorm.id}>
                  <button
                    type="button"
                    onClick={() => onToggleDorm(dorm.id)}
                    className={cn(
                      "flex h-8 w-full items-center gap-1 border-b border-border px-2 text-left text-xs font-semibold text-foreground transition-colors hover:bg-muted",
                      dormBg,
                    )}
                  >
                    {dorm.collapsed ? <ChevronRightIcon className="size-3.5 shrink-0" /> : <ChevronDownIcon className="size-3.5 shrink-0" />}
                    <span className="min-w-0 flex-1 break-words line-clamp-2 leading-[11px] sm:line-clamp-1 sm:leading-normal">{dorm.name}</span>
                  </button>
                  {!dorm.collapsed && dorm.beds.map((bed, bedIdx) => {
                    const bedBg = bedIdx % 2 === 0
                        ? "bg-white text-foreground dark:bg-card"
                        : "bg-brand-sand text-foreground dark:bg-zinc-800";
                    return (
                    <div
                      key={bed.id}
                      className={cn("flex h-8 items-center border-b border-border px-2 text-[11px]", bedBg)}
                    >
                      <span className="min-w-0 flex-1 break-words line-clamp-2 leading-[11px] sm:line-clamp-1 sm:leading-normal">{bed.bedId}</span>
                    </div>
                    );
                  })}
                </div>
              );
            })}
          </div>

          {/* Right side: date grid with spanning tiles */}
          <div className="flex-1" style={{ minWidth: gridWidth }}>
            {/* Date header row */}
            <div className="sticky top-0 z-20 flex h-[76px] border-b border-border bg-brand-sand shadow-[0_1px_4px_rgba(45,92,63,0.08)] dark:bg-zinc-800 dark:shadow-[0_1px_4px_rgba(0,0,0,0.4)]">
              {dates.map((date) => {
                const marker = calendarMarkers[date] ?? { weekend: isWeekend(date), holidays: [], longWeekend: false };
                const weekend = marker.weekend;
                const todayCol = isToday(date);
                const markerLabel = [
                  weekend ? "Weekend" : "",
                  marker.holidays.length ? `Holiday: ${marker.holidays.join(", ")}` : "",
                  marker.longWeekend ? `Long weekend: ${marker.longWeekendStart} to ${marker.longWeekendEnd}` : "",
                ].filter(Boolean).join(" · ");
                return (
                <div
                  key={date}
                  title={markerLabel || undefined}
                  aria-label={`${formatDateShort(date)}${markerLabel ? ` · ${markerLabel}` : ""}`}
                  className={cn(
                    "flex shrink-0 flex-col items-center justify-end gap-0.5 px-0.5 pb-1",
                    todayCol && "bg-brand-green/[0.09] dark:bg-brand-green/20",
                    (weekend || marker.holidays.length > 0 || marker.longWeekend) && !todayCol && "bg-amber-50/90 dark:bg-amber-950/25",
                  )}
                  style={{ width: colWidth }}
                >
                  <span className={cn(
                    "text-[10px] font-medium",
                    weekend && !todayCol ? "text-amber-700/70 dark:text-amber-400/70" : "text-muted-foreground",
                  )}>
                    {new Date(date + "T12:00:00Z").toLocaleDateString("en", { weekday: "short", timeZone: "UTC" })}
                  </span>
                  <span className={cn(
                    "text-xs font-semibold",
                    todayCol ? "text-brand-green" : weekend ? "text-amber-800 dark:text-amber-300" : "text-foreground",
                  )}>
                    {isCompact ? formatDateCompact(date) : formatDateShort(date)}
                  </span>
                  {marker.holidays.length > 0 && <span className="max-w-full truncate rounded bg-amber-200/70 px-1 text-[8px] font-medium text-amber-900 dark:bg-amber-900/50 dark:text-amber-100">{marker.holidays[0]}</span>}
                  {marker.longWeekend && <span className="max-w-full truncate text-[8px] font-semibold text-amber-800 dark:text-amber-200">Long weekend</span>}
                </div>
                );
              })}
            </div>

            {(["occupancy", "available", "booked"] as const).map((stat) => <div key={stat} className="flex h-8 border-b border-border bg-slate-50 dark:bg-zinc-800/60">
              {dates.map((date) => {
                const marker = calendarMarkers[date];
                const todayCol = isToday(date);
                const weekend = marker?.weekend ?? isWeekend(date);
                const stats = headerStats.get(date) ?? { occupancy: 0, available: 0, booked: 0 };
                const value = stat === "occupancy" ? `${stats.occupancy}%` : stat === "available" ? stats.available : stats.booked;
                return <div key={date} className={cn("flex shrink-0 items-center justify-center border-r border-border text-[11px] font-medium tabular-nums", todayCol && "bg-brand-green/[0.09] dark:bg-brand-green/20", (weekend || marker?.holidays.length || marker?.longWeekend) && !todayCol && "bg-amber-50/90 dark:bg-amber-950/25", stat === "occupancy" && stats.occupancy >= 90 && "text-red-600", stat === "occupancy" && stats.occupancy >= 70 && stats.occupancy < 90 && "text-amber-600", stat === "available" && stats.available === 0 && "font-bold text-red-600")} style={{ width: colWidth }}>{value}</div>;
              })}
            </div>)}

            {/* Dorm/Bed rows with tiles */}
            {dorms.map((dorm, dormIdx) => {
              const dormBg = dormIdx % 2 === 0
                ? "bg-emerald-50 dark:bg-emerald-950/30"
                : "bg-sky-50 dark:bg-sky-950/25";
              return (
              <div key={dorm.id}>
                {/* Dorm summary row */}
                <div className={cn("flex h-8 border-b border-border", dormBg)}>
                  {dates.map((date) => {
                    const snap = dorm.availability?.[date];
                    const message = snap
                      ? `${dorm.name} · ${date}: ${snap.online} online / OTA · ${snap.offline} walk-in · ${snap.blocked} blocked${snap.unassignedOta > 0 ? ` · ${snap.unassignedOta} held` : ""}${snap.websiteHeld ? ` · ${snap.websiteHeld} held for website checkout` : ""} · ${snap.assigned} occupied${snap.total > 0 && snap.blocked === snap.total ? " — Fully blocked" : snap.unassignedOta > 0 && snap.available === 0 ? " — Remaining bed(s) held for unassigned OTA" : snap.online === 0 && snap.offline > 0 ? " — No online availability — walk-in available" : snap.available === 0 ? " — No availability" : ""}`
                      : `${dorm.name} · ${date}: Availability unavailable`;
                    return <button key={date} type="button" title={message} aria-label={message} onClick={() => setDetail({ message, dormId: dorm.id, date, hadHold: (snap?.unassignedOta || 0) > 0 })}
                      className="shrink-0 border-r border-border text-[10px] tabular-nums focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-600"
                      style={{ width: colWidth }}>
                      {snap ? <>
                        <span className="text-sky-700 dark:text-sky-300">{snap.online}</span>
                        <span className="text-muted-foreground/50"> / </span>
                        <span className="text-emerald-700 dark:text-emerald-300">{snap.offline}</span>
                        <span className={cn(isCompact && "block leading-3")}>
                          <span className="text-muted-foreground/50"> / </span>
                          <span className="text-orange-700 dark:text-orange-300">{snap.blocked}</span>
                        </span>
                        {hasHeld && <span className={cn(isCompact && "block leading-3")}>
                          <span className="text-muted-foreground/50"> / </span>
                          <span className="text-zinc-600 dark:text-zinc-300">{snap.unassignedOta + (snap.websiteHeld ?? 0)}</span>
                        </span>}
                      </> : "—"}
                    </button>;
                  })}
                </div>

                {/* Bed rows */}
                {!dorm.collapsed && dorm.beds.map((bed, bedIdx) => {
                  const placements: TilePlacement[] = computeTilePlacements(
                    bed.id, assignments, dates, bookingIds, multiBedBookings,
                  ).flatMap((p) => {
                    const booking = bookingMap.get(p.bookingId);
                    if (!booking) return [];
                    return [{ booking, startCol: p.startCol, spanCols: p.spanCols, isMultiBed: p.isMultiBed, checkinDate: p.checkinDate, checkoutDate: p.checkoutDate }];
                  });
                  const bedRowBg = bedIdx % 2 === 0
                      ? "bg-white dark:bg-card"
                      : "bg-brand-sand dark:bg-zinc-800";

                  return (
                    <div key={bed.id} className={cn("relative h-8 border-b border-border", bedRowBg)}>
                      {/* Grid lines (background) */}
                      <div className="absolute inset-0 flex">
                        {dates.map((date) => {
                          const status = bed.availability?.[date];
                          const message = `${dorm.name} · ${bed.bedId} · ${date}: ${status ? statusLabel[status] : "Availability unavailable"}`;
                          return <button key={date} type="button" title={message} aria-label={message} onClick={() => setDetail({ message, dormId: dorm.id, date, hadHold: false })}
                            className={cn("flex shrink-0 items-center justify-center border-r border-border focus-visible:z-20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-600", status ? statusColour[status] : "bg-zinc-50 dark:bg-zinc-900")}
                            style={{ width: colWidth }}>
                            {status === "block" && <BanIcon aria-hidden="true" className="size-3 text-orange-300 dark:text-orange-700" />}
                          </button>;
                        })}
                      </div>

                      {/* Booking tiles (positioned absolutely over the grid) */}
                      {placements.map((p) => (
                        <div
                          key={`${p.booking.id}-${p.startCol}`}
                          className="absolute top-0.5 bottom-0.5 z-10"
                          style={{
                            left: p.startCol * colWidth + 2,
                            width: p.spanCols * colWidth - 4,
                          }}
                        >
                          <BookingTile
                            booking={p.booking}
                            occupancyCheckinDate={p.checkinDate}
                            occupancyCheckoutDate={p.checkoutDate}
                            isMultiBed={p.isMultiBed}
                            isSelected={selectedBookingId === p.booking.id}
                            onClick={() => onSelectBooking(p.booking.id)}
                          />
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
              );
            })}
          </div>
      </div>
    </div>
    </>
  );
}
