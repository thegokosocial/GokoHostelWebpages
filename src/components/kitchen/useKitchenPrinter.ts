"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { connectPrinter, getPrinterState, isPrinterConnected, printOrderTicket, subscribePrinter } from "@/lib/thermalPrint";
import { printerEvent } from "@/lib/printerDiagnostics";

export type PrinterApi = (action: string, extra?: Record<string, unknown>) => Promise<any>;
export type Station = { sessionId: string; leaseVersion: number; ownerUsername: string; leaseExpiresAt?: string; state: string; isCurrentDevice: boolean; printerName?: string };
type Pending = { jobId: string; attemptId: string; deviceId: string; leaseVersion: number; outcome: "printed" | "needs_review" };
type Gap = { intervalId: string; startedAt: string; sessionId: string; leaseVersion: number };
export function printerDeviceId() {
  const key = "goko-kitchen-auto-print-device";
  let value = localStorage.getItem(key);
  if (!value) { value = crypto.randomUUID(); localStorage.setItem(key, value); }
  return value;
}
const KEY = "goko-printer-recovery-v1";
export function useKitchenPrinter(api: PrinterApi, enabled = true, scope = "admin") {
  const [station, setStation] = useState<Station | null>(null);
  const current = useRef<Station | null>(null);
  const [phase, setPhase] = useState("Off");
  const [connection, setConnection] = useState(getPrinterState);
  const apiRef = useRef(api); apiRef.current = api;
  const gap = useRef<Gap | null>(null);
  const pending = useRef<Pending | null>(null);
  const ownsTab = useRef(false);
  const executing = useRef(false);
  const recoveryAttempts = useRef(0);
  const needsRecovery = useRef(false);
  const wakeController = useRef<(() => void) | null>(null);
  const persist = useCallback(() => {
    try {
      if (current.current) localStorage.setItem(KEY, JSON.stringify({ station: current.current, gap: gap.current, pending: pending.current }));
      else localStorage.removeItem(KEY);
    } catch { printerEvent("recovery_storage_unavailable"); }
  }, []);
  const activate = useCallback((value: Station | null) => {
    current.current = value;
    setStation(value);
    recoveryAttempts.current = 0;
    setPhase(value ? "Checking printer…" : "Off");
    persist();
  }, [persist]);
  const stop = useCallback(() => { activate(null); }, [activate]);
  const retry = useCallback(() => {
    recoveryAttempts.current = 0;
    needsRecovery.current = false;
    setPhase("Reconnecting…");
    wakeController.current?.();
  }, []);
  useEffect(() => subscribePrinter(() => {
    const next = getPrinterState(); setConnection(next);
    if (next === "disconnected" && current.current && ownsTab.current && !gap.current) {
      gap.current = { intervalId: crypto.randomUUID(), startedAt: new Date().toISOString(), sessionId: current.current.sessionId, leaseVersion: current.current.leaseVersion };
      persist();
      setPhase("Reconnecting…");
    }
  }), [persist]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    // Restore only the authenticated account's still-enabled server session.
    void (async () => {
      try {
        const stored = JSON.parse(localStorage.getItem(KEY) || "null");
        if (!stored?.station?.sessionId) return;
        const identity = await fetch(`/api/auth/session?scope=${scope}`).then(r => r.json());
        if (identity.username !== stored.station.ownerUsername) return;
        const result = await apiRef.current("getAutoPrintStatus", { deviceId: printerDeviceId() });
        const live = result.data?.station;
        if (cancelled) return;
        // A visibility change on a slow mobile connection can produce a
        // transient empty/stale status. Preserve the recovery record and let
        // the controller retry instead of permanently turning auto-print off.
        if (!live) { if (!cancelled) setPhase("Checking printer status…"); return; }
        if (live.sessionId !== stored.station.sessionId || !live.isCurrentDevice) { if (!cancelled) setPhase("Printer ownership changed. Open details to check."); return; }
        gap.current = stored.gap; pending.current = stored.pending;
        activate(live);
        printerEvent("controller_restored", { source: "refresh", state: live.state });
      } catch { if (!cancelled) setPhase("Could not restore printer. Open printer details to retry."); }
    })();
    return () => { cancelled = true; };
  }, [enabled, scope, activate]);

  const acknowledge = useCallback(async () => {
    if (!pending.current) return;
    await apiRef.current("finishAutoPrintJob", pending.current);
    printerEvent("acknowledged");
    pending.current = null; persist();
  }, [persist]);

  const print = useCallback(async (reviewJobId?: string) => {
    const owner = current.current;
    if (!owner || !ownsTab.current || executing.current || pending.current) return;
    executing.current = true;
    try {
      const response = await apiRef.current("claimNextAutoPrintJob", { deviceId: printerDeviceId(), leaseVersion: owner.leaseVersion, reviewJobId });
      const job = response.data;
      if (!job) return;
      let started = false;
      let outcome: Pending["outcome"] = "needs_review";
      try {
        await printOrderTicket(job.ticket, { requireExistingConnection: true, beforeWrite: async () => {
          if (current.current?.leaseVersion !== owner.leaseVersion || !ownsTab.current) throw new Error("Auto-print stopped before sending.");
          await apiRef.current("renewAutoPrintLease", { deviceId: printerDeviceId(), leaseVersion: owner.leaseVersion });
          started = true;
        } });
        outcome = "printed";
      } catch {
        printerEvent(started ? "ticket_uncertain" : "ticket_not_started");
        setPhase("Ticket needs review. Check the paper before reprinting.");
      }
      pending.current = { jobId: job.id, attemptId: job.attemptId, deviceId: printerDeviceId(), leaseVersion: owner.leaseVersion, outcome };
      persist();
      try { await acknowledge(); }
      catch { setPhase("Sent status awaiting server confirmation"); printerEvent("acknowledgement_pending"); }
    } finally { executing.current = false; }
  }, [acknowledge, persist]);

  useEffect(() => {
    if (!enabled || !station) return;
    let cancelled = false;
    let busy = false;
    let lastRenew = Date.now();
    let release: (() => void) | undefined;
    const fail = (error: unknown) => {
      const status = (error as { status?: number })?.status;
      printerEvent("controller_error", { status, code: error instanceof Error ? error.name : "Error" });
      if (status === 401 || status === 403) { stop(); setPhase("Printer access ended. Sign in or check permissions."); }
      else { if (status === 409) needsRecovery.current = true; setPhase(status === 409 ? "Printer ownership changed. Open details to check." : "Server unavailable. Retrying…"); }
    };
    const poll = async () => {
      if (busy || cancelled || !ownsTab.current || !current.current) return;
      busy = true;
      try {
        const owner = current.current;
        if (pending.current) { await acknowledge(); }
        if (gap.current) {
          printerEvent("controller_disconnect_report", { source: "poll" });
          await apiRef.current("reportPrinterDisconnect", { ...gap.current, deviceId: printerDeviceId() });
        }
        if (!isPrinterConnected() || gap.current || needsRecovery.current) {
          printerEvent("controller_recovery_status", { source: gap.current ? "disconnect" : needsRecovery.current ? "lease" : "connection" });
          const live = (await apiRef.current("getAutoPrintStatus", { deviceId: printerDeviceId() })).data?.station;
          if (!live) { setPhase("Checking printer status…"); return; }
          if (live.sessionId !== owner.sessionId || live.ownerUsername !== owner.ownerUsername || !live.isCurrentDevice) {
            needsRecovery.current = true;
            setPhase("Printer ownership changed. Retrying status…");
            return;
          }
          if (cancelled || current.current?.sessionId !== owner.sessionId) return;
          if (!isPrinterConnected()) {
            // Mobile Chrome can keep the granted device in a native pairing
            // transition for several seconds after a refresh. Keep retrying
            // in the background instead of making staff click Reconnect while
            // the browser is still restoring the permission.
            if (recoveryAttempts.current >= 12) { setPhase("Reconnect and resume required"); return; }
            recoveryAttempts.current++;
            setPhase("Reconnecting…");
            try {
              printerEvent("controller_reconnect_start", { attempt: recoveryAttempts.current, source: "automatic" });
              await connectPrinter({ automatic: true, preferredName: live.printerName });
              printerEvent("controller_reconnect_ready", { attempt: recoveryAttempts.current, source: "automatic" });
            } catch (error) {
              printerEvent("controller_reconnect_failed", { attempt: recoveryAttempts.current, source: "automatic", code: error instanceof Error ? error.name : "Error" });
              setPhase("Reconnect and resume required"); return;
            }
          }
          if (cancelled || current.current?.sessionId !== owner.sessionId) return;
          const recovered = (await apiRef.current("recoverAutoPrint", { deviceId: printerDeviceId(), leaseVersion: live.leaseVersion, sessionId: owner.sessionId })).data?.station;
          if (!recovered || recovered.sessionId !== owner.sessionId) { stop(); return; }
          gap.current = null; needsRecovery.current = false;
          activate(recovered);
          printerEvent("controller_recovery_ready", { source: "automatic", state: recovered.state });
          setPhase("On");
          return;
        }
        if (Date.now() - lastRenew >= 40_000) {
          await apiRef.current("renewAutoPrintLease", { deviceId: printerDeviceId(), leaseVersion: owner.leaseVersion });
          lastRenew = Date.now();
        }
        await print();
        if (!pending.current && !cancelled) setPhase("On");
      } catch (error) { fail(error); }
      finally { busy = false; }
    };
    const wake = () => { printerEvent("lifecycle", { visible: document.visibilityState === "visible", online: navigator.onLine }); void poll(); };
    wakeController.current = wake;
    const timer = window.setInterval(() => void poll(), 5000);
    window.addEventListener("online", wake); document.addEventListener("visibilitychange", wake);
    if (navigator.locks) {
      void navigator.locks.request("goko-kitchen-printer", { ifAvailable: true }, async lock => {
        if (!lock || cancelled) {
          if (!cancelled) {
            // A refreshed page can briefly race the old document's lock
            // release. Queue behind it instead of creating a second worker;
            // the queued request starts as soon as the old document unloads.
            setPhase("Waiting for the printer tab…");
            void navigator.locks.request("goko-kitchen-printer", async queuedLock => {
              if (cancelled || !queuedLock) return;
              ownsTab.current = true;
              setPhase("Checking printer…");
              void poll();
              await new Promise<void>(resolve => { release = resolve; });
              ownsTab.current = false;
            });
          }
          return;
        }
        ownsTab.current = true;
        void poll();
        await new Promise<void>(resolve => { release = resolve; });
        ownsTab.current = false;
      });
    } else {
      // Older WebViews may not expose Web Locks. Server-side lease fencing still
      // prevents a second station from claiming tickets, so keep this tab usable.
      ownsTab.current = true;
      void poll();
    }
    return () => {
      cancelled = true; ownsTab.current = false; release?.(); window.clearInterval(timer);
      if (wakeController.current === wake) wakeController.current = null;
      window.removeEventListener("online", wake); document.removeEventListener("visibilitychange", wake);
    };
  // Phase is display-only; controller identity changes only with the station.
  }, [station, enabled, acknowledge, activate, print, stop]);
  return { station, phase, connection, activate, stop, retry, printReview: print };
}
export type KitchenPrinter = ReturnType<typeof useKitchenPrinter>;
