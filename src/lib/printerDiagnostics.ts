"use client";

/** Bounded, payload-free diagnostics. Never pass error messages, tickets or credentials. */
type Fields = { phase?: string; code?: string; durationMs?: number; bytes?: number; chunks?: number; status?: number; visible?: boolean; online?: boolean };
const events: Array<Fields & { at: string; event: string }> = [];
export function printerEvent(event: string, fields: Fields = {}) {
  const safe: Fields = {};
  for (const key of ["phase", "code", "durationMs", "bytes", "chunks", "status", "visible", "online"] as const) {
    const value = fields[key];
    if (typeof value === "string") Object.assign(safe, { [key]: value.replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 60) });
    else if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) Object.assign(safe, { [key]: value });
  }
  events.push({ at: new Date().toISOString(), event: event.replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 60), ...safe });
  if (events.length > 200) events.shift();
}
export function exportPrinterDiagnostics() {
  return JSON.stringify({ format: 1, bluetooth: typeof navigator !== "undefined" && "bluetooth" in navigator, events }, null, 2);
}
