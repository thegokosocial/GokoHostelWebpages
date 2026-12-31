"use client";

import { useState, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAdminApi } from "./useAdminApi";
import { useAdminToast } from "@/components/admin/AdminToast";
import { cn, localDateStr } from "@/lib/utils";
import { motion } from "framer-motion";
import { staggerContainer, staggerItem } from "@/lib/animations";
import { ChevronDownIcon, ChevronRightIcon, LogOutIcon, SparklesIcon, Loader2Icon, XCircleIcon, MoveIcon } from "lucide-react";
import { hasPermission, parseBedRow, type Role, type BedRow } from "./types";
import { AdminLoading } from "./AdminLoading";
import { canLookupFoodTab, foodTabUncheckedMessage, unpaidFoodCheckoutMessage } from "@/lib/foodTab";
import { addCalendarDays } from "@/lib/inventoryAvailability";
import { DateRangePicker } from "@/components/dates/DateRangePicker";

function fmtDate(d: Date): string { return localDateStr(d); }
function fmtShort(d: Date): string {
  const day = d.getDate();
  const mon = d.toLocaleDateString("en", { month: "short" });
  const wd = d.toLocaleDateString("en", { weekday: "short" });
  return `${wd} ${day} ${mon}`;
}

type CellInfo = { status: "free" | "occupied" | "checkout" | "cleanup"; guest: string };

function cellFor(bed: BedRow, dayStr: string, todayStr: string): CellInfo {
  if (bed.status === "cleanup" && dayStr === todayStr) return { status: "cleanup", guest: "" };
  if (bed.status === "occupied" && bed.checkinDate) {
    const co = bed.expectedCheckout || "";
    if (dayStr >= bed.checkinDate && (!co || dayStr < co)) return { status: "occupied", guest: bed.guestName };
  }
  return { status: "free", guest: "" };
}

export function AdminTimeline({ password, username, role, permissions }: { password: string; username?: string; role: Role; permissions?: Record<string, boolean> }) {
  const { apiCall } = useAdminApi(password, username);
  const { showError } = useAdminToast();
  const [beds, setBeds] = useState<BedRow[]>([]);
  const [unassigned, setUnassigned] = useState<string[][]>([]);
  const [loading, setLoading] = useState(true);
  const [busyIdx, setBusyIdx] = useState<number | null>(null);
  const [startDate, setStartDate] = useState(fmtDate(new Date()));
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [popup, setPopup] = useState<{ bedIdx: number; day: string } | null>(null);
  const [numDays, setNumDays] = useState(10);
  const [rangeMode, setRangeMode] = useState<"preset" | "custom">("preset");
  const [customStart, setCustomStart] = useState(startDate);
  const [customEnd, setCustomEnd] = useState(() => addCalendarDays(fmtDate(new Date()), 9));
  const [customError, setCustomError] = useState("");
  const [guestSearch, setGuestSearch] = useState("");
  const [movingFromIdx, setMovingFromIdx] = useState<number | null>(null);
  const [dropTargetIdx, setDropTargetIdx] = useState<number | null>(null);
  const [assignmentGuest, setAssignmentGuest] = useState<{ guest: string[]; bedIdx: number; day: string } | null>(null);
  const [assignmentStart, setAssignmentStart] = useState("");
  const [assignmentEnd, setAssignmentEnd] = useState("");
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressNextClick = useRef(false);

  const days = Array.from({ length: numDays }, (_, i) => new Date(addCalendarDays(startDate, i) + "T12:00:00Z"));
  const colWidth = numDays <= 5 ? "flex-1" : numDays <= 7 ? "w-[120px] shrink-0" : "w-[100px] shrink-0";
  const today = fmtDate(new Date());
  const canAssign = hasPermission(role, permissions || {}, "canAssignBed") || hasPermission(role, permissions || {}, "canViewBeds");
  const canCheckout = hasPermission(role, permissions || {}, "canCheckout") || hasPermission(role, permissions || {}, "canViewDashboard");
  const canMarkClean = hasPermission(role, permissions || {}, "canMarkClean");

  const applyCustomRange = () => {
    const diff = Math.round((new Date(customEnd + "T12:00:00Z").getTime() - new Date(customStart + "T12:00:00Z").getTime()) / 86400000);
    if (!customStart || !customEnd || !Number.isFinite(diff) || diff < 0) {
      setCustomError("Choose a valid date range.");
      return;
    }
    setCustomError("");
    setStartDate(customStart);
    setNumDays(diff + 1);
    setRangeMode("custom");
  };

  useEffect(() => { load(); }, []);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiCall({ action: "getBeds" });
      if (res.ok) { const d = await res.json(); setBeds((d.beds || []).map(parseBedRow)); setUnassigned(d.unassigned || []); }
    } finally { setLoading(false); }
  };

  const act = async (action: string, bedIdx: number, extra?: Record<string, any>) => {
    if (action === "checkoutBed") {
      const bed = beds.find((b) => b.id === bedIdx);
      const contact = bed?.guestContact || "";
      let msg = "Checkout this guest?";
      if (!canLookupFoodTab({ contact })) {
        msg = foodTabUncheckedMessage("no-phone");
      } else {
        try {
          const r = await apiCall({ action: "getPendingFoodTab", contact });
          if (!r.ok) {
            msg = foodTabUncheckedMessage("lookup-failed");
          } else {
            const d = await r.json();
            if (d.pendingTab > 0) {
              msg = unpaidFoodCheckoutMessage(bed?.guestName || "This guest", d.pendingTab, d.pendingOrders);
            }
          }
        } catch {
          msg = foodTabUncheckedMessage("lookup-failed");
        }
      }
      if (!confirm(msg)) return;
    }
    setBusyIdx(bedIdx); setPopup(null);
    try { const r = await apiCall({ action, bedId: bedIdx, ...extra }); if (r.ok) await load(); else { const d = await r.json(); showError("Failed", d.error); } }
    finally { setBusyIdx(null); }
  };

  const moveGuest = async (fromBedId: number, toBedId: number) => {
    if (fromBedId === toBedId) return;
    setBusyIdx(fromBedId);
    setMovingFromIdx(null);
    setDropTargetIdx(null);
    setPopup(null);
    try {
      const r = await apiCall({ action: "changeBed", fromBedId, toBedId });
      if (r.ok) await load();
      else {
        const d = await r.json().catch(() => ({}));
        showError("Could not move guest", d.error || "The target bed is no longer available.");
      }
    } finally {
      setBusyIdx(null);
    }
  };

  const clearHoldTimer = () => {
    if (holdTimer.current) {
      clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
  };

  const selectAssignmentGuest = (guest: string[], bedIdx: number, day: string) => {
    setAssignmentGuest({ guest, bedIdx, day });
    const nights = Math.max(1, Number(guest[6]) || 1);
    setAssignmentStart(day);
    setAssignmentEnd(addCalendarDays(day, nights));
  };

  const assignmentNights = assignmentStart && assignmentEnd
    ? Math.round((new Date(`${assignmentEnd}T12:00:00Z`).getTime() - new Date(`${assignmentStart}T12:00:00Z`).getTime()) / 86400000)
    : 0;

  const canDragBed = (bed: BedRow, info: CellInfo) => canAssign && Boolean(bed.checkinId) && info.status === "occupied" && bed.status === "occupied";
  const canDropBed = (bed: BedRow, info: CellInfo, sourceIdx: number | null) => sourceIdx !== null && sourceIdx !== bed.id && info.status === "free" && bed.status === "available";

  const dorms = [...new Set(beds.map((b) => b.dormName))];
  const normalizedGuestSearch = guestSearch.trim().toLocaleLowerCase();
  const matchingGuests = normalizedGuestSearch
    ? unassigned.filter((g) => [g[3], g[5]].some((value) => String(value || "").toLocaleLowerCase().includes(normalizedGuestSearch)))
    : unassigned.slice(0, 5);

  if (loading && beds.length === 0) {
    return <AdminLoading message="Loading timeline..." />;
  }

  return (
    <div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="font-display text-xl font-bold text-brand-green md:text-2xl">Occupancy Timeline</h2>
        <div className="flex flex-wrap items-center gap-2">
          {rangeMode === "preset" && <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="w-40 text-xs" />}
          {rangeMode === "preset" && <select value={numDays} onChange={(e) => { setRangeMode("preset"); setNumDays(parseInt(e.target.value)); }}
            className="rounded-md border border-input bg-background px-2 py-1.5 text-xs font-medium">
            <option value="3">3 days</option>
            <option value="5">5 days</option>
            <option value="7">7 days</option>
            <option value="10">10 days</option>
            <option value="14">14 days</option>
          </select>}
          <Button type="button" variant={rangeMode === "custom" ? "default" : "outline"} onClick={() => { setCustomStart(startDate); setCustomEnd(addCalendarDays(startDate, numDays - 1)); setCustomError(""); setRangeMode("custom"); }}>Custom</Button>
          {rangeMode === "custom" && (
            <div className="flex flex-wrap items-center gap-1.5">
              <DateRangePicker
                variant="compact"
                applyMode="manual"
                minNights={0}
                startDate={customStart}
                endDate={customEnd}
                onChange={({ startDate, endDate }) => {
                  setCustomStart(startDate);
                  setCustomEnd(endDate);
                }}
                className="w-56"
              />
              <Button type="button" variant="outline" size="xs" onClick={applyCustomRange}>Apply</Button>
              {customError && <span className="text-xs text-destructive">{customError}</span>}
            </div>
          )}
          <Button type="button" variant="outline" onClick={() => { setRangeMode("preset"); setStartDate(fmtDate(new Date())); if (rangeMode === "custom") setNumDays(10); }}>Today</Button>
          <Button type="button" variant="outline" onClick={load}>Refresh</Button>
        </div>
      </div>

      <div className="mt-2 flex gap-4 text-[11px] text-brand-green-dark/60">
        <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-5 rounded-sm bg-green-300/50" /> Free</span>
        <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-5 rounded-sm bg-red-400/40" /> Occupied</span>
        <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-5 rounded-sm bg-yellow-400/40" /> Checkout</span>
        <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-5 rounded-sm bg-orange-400/40" /> Cleanup</span>
      </div>

      {movingFromIdx !== null && (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-brand-green/25 bg-brand-green/[0.06] px-3 py-2 text-xs text-brand-green-dark shadow-sm">
          <div className="flex min-w-0 items-center gap-2">
            <MoveIcon className="h-4 w-4 shrink-0 text-brand-green" aria-hidden />
            <span className="truncate">Moving <strong>{beds.find((bed) => bed.id === movingFromIdx)?.guestName || "guest"}</strong>. Choose a free bed.</span>
          </div>
          <Button type="button" variant="ghost" size="xs" onClick={() => { setMovingFromIdx(null); setDropTargetIdx(null); }}>Cancel</Button>
        </div>
      )}

      <div className="isolate mt-3 min-h-0 max-w-full max-h-[calc(100dvh-14rem)] overflow-auto overscroll-contain rounded-xl border border-brand-mist bg-white dark:bg-card shadow-card dark:shadow-none" onClick={() => { setPopup(null); setAssignmentGuest(null); }}>
        <div style={{ minWidth: `${140 + numDays * (numDays <= 5 ? 100 : numDays <= 7 ? 120 : 100)}px` }}>
        {/* Header */}
        <div className="sticky top-0 z-20 flex border-b border-brand-mist bg-brand-sand shadow-[0_1px_4px_rgba(45,92,63,0.08)] dark:bg-zinc-800 dark:shadow-[0_1px_4px_rgba(0,0,0,0.4)]">
          <div className="sticky left-0 z-30 w-[140px] shrink-0 border-r border-brand-mist bg-brand-sand px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-brand-green-dark/50 dark:bg-zinc-800">Bed</div>
          {days.map((d, i) => (
            <div key={i} className={cn(colWidth, "px-1 py-2 text-center text-[10px] font-bold uppercase tracking-wide", fmtDate(d) === today ? "bg-brand-green/[0.07] text-brand-green" : "text-brand-green-dark/40")}>
              {fmtShort(d)}
            </div>
          ))}
        </div>

        {dorms.length === 0 && <div className="py-12 text-center text-sm text-brand-green-dark/40">No dorms configured</div>}

        <motion.div variants={staggerContainer} initial="hidden" animate="visible">
        {dorms.map((dormName, dormIdx) => {
          const dormBeds = beds.map((b) => ({ bed: b, idx: b.id })).filter(({ bed }) => bed.dormName === dormName);
          const isOpen = !collapsed.has(dormName);
          const occToday = dormBeds.filter(({ bed }) => cellFor(bed, today, today).status === "occupied").length;

          const dormColors = [
            { border: "border-l-blue-400", bg: "bg-blue-50/30 dark:bg-blue-950/30", header: "bg-blue-50/50 dark:bg-blue-950/50", badge: "bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-400" },
            { border: "border-l-purple-400", bg: "bg-purple-50/30 dark:bg-purple-950/30", header: "bg-purple-50/50 dark:bg-purple-950/50", badge: "bg-purple-100 dark:bg-purple-900/50 text-purple-700 dark:text-purple-400" },
            { border: "border-l-teal-400", bg: "bg-teal-50/30 dark:bg-teal-950/30", header: "bg-teal-50/50 dark:bg-teal-950/50", badge: "bg-teal-100 dark:bg-teal-900/50 text-teal-700 dark:text-teal-400" },
            { border: "border-l-amber-400", bg: "bg-amber-50/30 dark:bg-amber-950/30", header: "bg-amber-50/50 dark:bg-amber-950/50", badge: "bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-400" },
            { border: "border-l-rose-400", bg: "bg-rose-50/30 dark:bg-rose-950/30", header: "bg-rose-50/50 dark:bg-rose-950/50", badge: "bg-rose-100 dark:bg-rose-900/50 text-rose-700 dark:text-rose-400" },
            { border: "border-l-emerald-400", bg: "bg-emerald-50/30 dark:bg-emerald-950/30", header: "bg-emerald-50/50 dark:bg-emerald-950/50", badge: "bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-400" },
          ];
          const dc = dormColors[dormIdx % dormColors.length];

          return (
            <motion.div key={dormName} variants={staggerItem}>
              {/* Dorm header */}
              <div className={cn("flex cursor-pointer border-b border-brand-mist border-l-4 transition-all duration-200 hover:brightness-95", dc.border, dc.header)}
                onClick={(e) => { e.stopPropagation(); setCollapsed((p) => { const n = new Set(p); n.has(dormName) ? n.delete(dormName) : n.add(dormName); return n; }); }}>
                <div className="flex w-full items-center gap-2 px-3 py-2">
                  {isOpen ? <ChevronDownIcon className="h-3.5 w-3.5 text-brand-green-dark/40" /> : <ChevronRightIcon className="h-3.5 w-3.5 text-brand-green-dark/40" />}
                  <span className="font-display text-xs font-bold text-brand-green-dark">{dormName}</span>
                  <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold", dc.badge)}>{occToday}/{dormBeds.length}</span>
                </div>
              </div>

              {/* Bed rows */}
              {isOpen && dormBeds.map(({ bed, idx }) => {
                const isBusy = busyIdx === idx;

                const cells: { day: string; info: CellInfo; spanLen: number }[] = [];
                let skip = 0;
                for (let i = 0; i < days.length; i++) {
                  if (skip > 0) { skip--; continue; }
                  const dayStr = fmtDate(days[i]);
                  const info = cellFor(bed, dayStr, today);
                  if (info.status === "occupied") {
                    let len = 1;
                    while (i + len < days.length && cellFor(bed, fmtDate(days[i + len]), today).status === "occupied") len++;
                    cells.push({ day: dayStr, info, spanLen: len });
                    skip = len - 1;
                  } else {
                    cells.push({ day: dayStr, info, spanLen: 1 });
                  }
                }

                return (
                  <div key={idx} className={cn("flex border-b border-brand-mist/60 border-l-4 transition-all duration-200 hover:bg-brand-sand/20", dc.border, isBusy && "opacity-40")}>
                    <div className={cn("sticky left-0 z-10 flex w-[140px] shrink-0 items-center gap-1.5 border-r border-brand-mist px-3 py-1.5", dc.bg)}>
                      {isBusy && <Loader2Icon className="h-3 w-3 animate-spin text-brand-green" />}
                      <span className="text-[11px] font-semibold text-brand-green-dark">{bed.bedId}</span>
                      <span className="text-[9px] text-brand-green-dark/35">{bed.position}</span>
                    </div>
                    {cells.map((c, ci) => {
                      const isActive = popup?.bedIdx === idx && popup?.day === c.day;
                      return (
                        <div key={ci} className={cn("relative p-0.5", numDays <= 5 ? "" : "shrink-0")}
                          style={numDays > 5 ? { width: `${c.spanLen * (numDays <= 7 ? 120 : 100)}px` } : { flex: c.spanLen }}
                          onClick={(e) => e.stopPropagation()}>
                          <button type="button" disabled={isBusy}
                            draggable={canDragBed(bed, c.info)}
                            onPointerDown={(e) => {
                              if (e.pointerType === "mouse" || !canDragBed(bed, c.info)) return;
                              clearHoldTimer();
                              holdTimer.current = setTimeout(() => {
                                setMovingFromIdx(idx);
                                setDropTargetIdx(null);
                                suppressNextClick.current = true;
                                holdTimer.current = null;
                              }, 350);
                            }}
                            onPointerUp={(e) => {
                              clearHoldTimer();
                              if (e.pointerType !== "mouse" && canDropBed(bed, c.info, movingFromIdx)) {
                                moveGuest(movingFromIdx!, idx);
                                suppressNextClick.current = true;
                              }
                            }}
                            onPointerCancel={clearHoldTimer}
                            onPointerEnter={() => {
                              if (canDropBed(bed, c.info, movingFromIdx)) setDropTargetIdx(idx);
                            }}
                            onDragStart={(e) => {
                              if (!canDragBed(bed, c.info)) return;
                              e.dataTransfer.effectAllowed = "move";
                              e.dataTransfer.setData("text/plain", String(idx));
                              setMovingFromIdx(idx);
                            }}
                            onDragEnd={() => { setDropTargetIdx(null); }}
                            onDragOver={(e) => {
                              if (canDropBed(bed, c.info, movingFromIdx)) {
                                e.preventDefault();
                                e.dataTransfer.dropEffect = "move";
                                setDropTargetIdx(idx);
                              }
                            }}
                            onDragLeave={() => { if (dropTargetIdx === idx) setDropTargetIdx(null); }}
                            onDrop={(e) => {
                              e.preventDefault();
                              const sourceIdx = Number(e.dataTransfer.getData("text/plain"));
                              if (Number.isInteger(sourceIdx) && sourceIdx !== idx && c.info.status === "free" && bed.status === "available") moveGuest(sourceIdx, idx);
                              else setDropTargetIdx(null);
                            }}
                            onClick={() => {
                              if (suppressNextClick.current) {
                                suppressNextClick.current = false;
                                return;
                              }
                              if (movingFromIdx !== null && c.info.status === "free" && bed.status === "available" && movingFromIdx !== idx) {
                                moveGuest(movingFromIdx, idx);
                              } else {
                                if (assignmentGuest && (assignmentGuest.bedIdx !== idx || assignmentGuest.day !== c.day)) setAssignmentGuest(null);
                                setPopup(isActive ? null : { bedIdx: idx, day: c.day });
                              }
                            }}
                            aria-label={movingFromIdx !== null && c.info.status === "free" && bed.status === "available" ? `Move guest to ${bed.bedId}` : undefined}
                            className={cn(
                              "block h-full w-full rounded-md py-1.5 text-[10px] font-medium transition-all",
                              c.info.status === "free" && "bg-green-200/30 hover:bg-green-300/40",
                              c.info.status === "occupied" && "bg-red-400/25 text-red-900 dark:text-red-200 hover:bg-red-400/35",
                              c.info.status === "checkout" && "bg-yellow-400/30 text-yellow-900 dark:text-yellow-200 hover:bg-yellow-400/40",
                              c.info.status === "cleanup" && "bg-orange-400/25 text-orange-800 dark:text-orange-200 hover:bg-orange-400/35",
                              movingFromIdx !== null && c.info.status === "free" && bed.status === "available" && movingFromIdx !== idx && "ring-2 ring-brand-green/30 ring-offset-1 hover:bg-brand-green/20",
                              dropTargetIdx === idx && "ring-2 ring-brand-green bg-brand-green/20",
                              canAssign && Boolean(bed.checkinId) && c.info.status === "occupied" && bed.status === "occupied" && "cursor-grab active:cursor-grabbing",
                            )}>
                            {c.info.status === "occupied" && <span className="block truncate px-1 font-semibold">{c.info.guest}</span>}
                            {c.info.status === "checkout" && <span className="block text-[9px]">checkout</span>}
                            {c.info.status === "cleanup" && <SparklesIcon className="mx-auto h-3 w-3" />}
                          </button>

                          {isActive && (
                            <div className={cn("absolute left-0 top-full z-30 mt-1 min-w-[150px] rounded-xl border border-brand-mist bg-white dark:bg-card p-2.5 shadow-lift dark:shadow-none", assignmentGuest && "min-w-[280px]")}
                              onClick={(e) => e.stopPropagation()}>
                              {canAssign && c.info.status === "free" && bed.status === "available" && unassigned.length > 0 && (
                                <div>
                                  <p className="mb-1 text-[9px] font-bold uppercase tracking-wide text-brand-green-dark/40">Assign</p>
                                  {!assignmentGuest && <>
                                    <Input
                                      aria-label="Search guests to assign"
                                      placeholder="Search guest..."
                                      value={guestSearch}
                                      onChange={(e) => setGuestSearch(e.target.value)}
                                      onClick={(e) => e.stopPropagation()}
                                      className="mb-1.5 h-8 text-[11px]"
                                    />
                                    {matchingGuests.map((g, gi) => (
                                      <button key={gi} type="button"
                                        onClick={() => selectAssignmentGuest(g, idx, c.day)}
                                        className="block w-full rounded-md px-2 py-1 text-left text-[11px] transition-colors hover:bg-brand-sand">
                                        {g[3]} <span className="text-brand-green-dark/40">{g[6]}d</span>
                                      </button>
                                    ))}
                                    {matchingGuests.length === 0 && <p className="px-2 py-1 text-[10px] text-brand-green-dark/40">No matching guests</p>}
                                  </>}
                                  {assignmentGuest && assignmentGuest.bedIdx === idx && assignmentGuest.day === c.day && (
                                    <div className="space-y-2 rounded-lg bg-brand-sand/40 p-2">
                                      <p className="text-[11px] font-semibold text-brand-green-dark">{assignmentGuest.guest[3]}</p>
                                      <label className="block text-[10px] font-medium text-brand-green-dark/60">Stay dates</label>
                                      <DateRangePicker
                                        presentation="inline"
                                        variant="admin"
                                        minNights={0}
                                        startDate={assignmentStart}
                                        endDate={assignmentEnd}
                                        onChange={({ startDate, endDate }) => {
                                          setAssignmentStart(startDate);
                                          setAssignmentEnd(endDate);
                                        }}
                                      />
                                      <p className="text-xs text-brand-green-dark/70">
                                        {assignmentNights > 0 ? `${assignmentNights} night${assignmentNights !== 1 ? "s" : ""}` : "Choose a checkout date after check-in."}
                                      </p>
                                      <p className="text-[9px] text-brand-green-dark/50">Guest entered {assignmentGuest.guest[6] || "1"} nights. Correct it here if needed.</p>
                                      <div className="flex gap-1.5">
                                        <Button type="button" size="xs" variant="outline" className="flex-1" onClick={() => setAssignmentGuest(null)}>Back</Button>
                                        <Button
                                          type="button"
                                          size="xs"
                                          className="flex-1"
                                          disabled={assignmentNights < 1}
                                          onClick={() => {
                                            act("assignBed", idx, { guestName: assignmentGuest.guest[3], guestContact: assignmentGuest.guest[5], checkinDate: assignmentStart, stayingDays: String(assignmentNights), checkinId: assignmentGuest.guest[15] });
                                            setAssignmentGuest(null);
                                          }}
                                        >Assign bed</Button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )}
                              {c.info.status === "free" && bed.status !== "available" && (
                                <p className="text-[10px] text-amber-600">Bed currently {bed.status === "cleanup" ? "needs cleaning" : "in use"}</p>
                              )}
                              {c.info.status === "free" && bed.status === "available" && unassigned.length === 0 && <p className="text-[10px] text-brand-green-dark/40">No guests to assign</p>}
                              {(c.info.status === "occupied" || c.info.status === "checkout") && (canCheckout || canAssign) && (
                                <div>
                                  <p className="mb-1 text-[11px] font-semibold">{bed.guestName}</p>
                                  {canAssign && bed.checkinId && <button type="button" onClick={() => { setMovingFromIdx(idx); setPopup(null); }}
                                    className="mb-1 flex min-h-11 w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] text-brand-green transition-colors hover:bg-brand-green/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-green">
                                    <MoveIcon className="h-3 w-3" aria-hidden /> Move guest
                                  </button>}
                                  {canCheckout && <button type="button" onClick={() => act("checkoutBed", idx)}
                                    className="flex min-h-11 w-full items-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-red-600 transition-colors hover:bg-red-50 dark:hover:bg-red-950">
                                    <LogOutIcon className="h-3 w-3" /> Checkout
                                  </button>}
                                  {canAssign && <button type="button" onClick={() => { if (confirm("Unassign this bed? (No cleanup needed)")) act("unassignBed", idx); }}
                                    className="flex min-h-11 w-full items-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-gray-600 dark:text-gray-400 transition-colors hover:bg-gray-50 dark:hover:bg-white/5">
                                    <XCircleIcon className="h-3 w-3" /> Unassign
                                  </button>}
                                </div>
                              )}
                              {canMarkClean && c.info.status === "cleanup" && (
                                <button type="button" onClick={() => act("markClean", idx)}
                                  className="flex min-h-11 w-full items-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-orange-600 transition-colors hover:bg-orange-50 dark:hover:bg-orange-950">
                                  <SparklesIcon className="h-3 w-3" /> Mark clean
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </motion.div>
          );
        })}
        </motion.div>
        </div>
      </div>
    </div>
  );
}
