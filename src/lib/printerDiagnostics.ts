"use client";

/** Bounded, payload-free diagnostics. Never pass error messages, tickets or credentials. */
type Fields = {
  phase?: string; code?: string; device?: string; state?: string; source?: string;
  durationMs?: number; bytes?: number; chunks?: number; attempt?: number; candidates?: number; status?: number;
  connected?: boolean; visible?: boolean; online?: boolean;
};
type Event = Fields & { at: string; event: string };
const STORAGE_KEY = "goko-printer-diagnostics-v2";
const MAX_EVENTS = 200;
function restore(): Event[] {
  try {
    if (typeof window === "undefined") return [];
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.slice(-MAX_EVENTS) : [];
  } catch { return []; }
}
const events: Event[] = restore();
const clean = (value: string) => value.replace(/[^a-zA-Z0-9_. -]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
export function printerEvent(event: string, fields: Fields = {}) {
  const safe: Fields = {};
  for (const key of ["phase", "code", "device", "state", "source", "durationMs", "bytes", "chunks", "attempt", "candidates", "status", "connected", "visible", "online"] as const) {
    const value = fields[key];
    if (typeof value === "string") Object.assign(safe, { [key]: clean(value) });
    else if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) Object.assign(safe, { [key]: value });
  }
  events.push({ at: new Date().toISOString(), event: clean(event), ...safe });
  if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
  try { if (typeof window !== "undefined") window.localStorage.setItem(STORAGE_KEY, JSON.stringify(events)); } catch { /* Diagnostics must never block printing. */ }
}
export function exportPrinterDiagnostics() {
  const nav = typeof navigator !== "undefined" ? navigator : null;
  return JSON.stringify({
    format: 2,
    bluetooth: Boolean(nav && "bluetooth" in nav),
    platform: nav?.platform || "unknown",
    userAgent: nav?.userAgent || "unknown",
    events,
  }, null, 2);
}
