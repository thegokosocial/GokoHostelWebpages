"use client";

import { useCallback, useEffect, createContext, useContext, useEffectEvent, useState } from "react";
import { AlertTriangleIcon, CheckCircleIcon, PrinterIcon, RefreshCwIcon } from "lucide-react";
import { PrinterSelectionCancelled, connectPrinter, getConnectedPrinterName, isBluetoothSupported, isPrinterConnected, printOrderTicket } from "@/lib/thermalPrint";
import { useAdminToast } from "@/components/admin/AdminToast";

import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";

type Api = (action: string, extra?: Record<string, unknown>) => Promise<any>;
type Status = { station: null | { state: "active" | "paused"; deviceLabel: string; printerName: string; ownerDisplayName: string; ownerUsername?: string; leaseVersion: number; isCurrentDevice: boolean; pausedReason: string }; handoff: null | { id: string; requesterDisplayName: string; requesterDeviceLabel: string }; reviewCount: number };

function deviceId() {
  const key = "goko-kitchen-auto-print-device";
  let value = localStorage.getItem(key);
  if (!value) { value = crypto.randomUUID(); localStorage.setItem(key, value); }
  return value;
}
function deviceLabel() {
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || "device";
  return `${navigator.userAgent.includes("Chrome") ? "Chrome" : "Browser"} on ${platform}`.slice(0, 80);
}

const AdminLease = createContext<((lease: number | null) => void) | null>(null);

export function AdminPrintProvider({ password, children }: { password: string; children: React.ReactNode }) {
  const [lease, setLease] = useState<number | null>(null);
  const api = useCallback<Api>(async (action, extra) => {
    const response = await fetch("/api/food/kitchen", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password, scope: "admin", action, ...extra }),
    });
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  }, [password]);
  usePrinterLoop(api, lease, setLease);
  return <AdminLease.Provider value={setLease}>{children}</AdminLease.Provider>;
}

function usePrinterLoop(api: Api, lease: number | null, setLease: (value: null) => void) {
  const { showError } = useAdminToast();
  const tick = useEffectEvent(async (isStopped: () => boolean) => {
    if (!lease) return;
    if (!isPrinterConnected()) {
      await api("pauseAutoPrint", { deviceId: deviceId(), leaseVersion: lease, reason: "Printer disconnected" });
      setLease(null);
      showError("Auto-print paused", "Reconnect the printer in Active Orders.");
      return;
    }
      const response = await api("claimNextAutoPrintJob", { deviceId: deviceId(), leaseVersion: lease });
      const job = response.data;
      if (isStopped() || !job) return;
      try {
        await printOrderTicket(job.ticket, { requireExistingConnection: true });
        await api("finishAutoPrintJob", { jobId: job.id, deviceId: deviceId(), leaseVersion: lease, outcome: "printed" });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Printer write failed";
        await api("finishAutoPrintJob", { jobId: job.id, deviceId: deviceId(), leaseVersion: lease, outcome: "needs_review", errorMessage: message });
        await api("pauseAutoPrint", { deviceId: deviceId(), leaseVersion: lease, reason: message });
        setLease(null);
        showError("Auto-print paused", "Reconnect the printer and review the ticket before printing again.");
      }

  });

  useEffect(() => {
    if (!lease) return;
    let stopped = false;
    let running = false;
    const handleError = (error: unknown) => {
      if (!stopped && error instanceof Error && ["401", "403", "409"].includes(error.message)) setLease(null);
    };
    const poll = async () => {
      if (running || stopped) return;
      running = true;
      try { await tick(() => stopped); } catch (error) { handleError(error); }
      finally { running = false; }
    };
    const heartbeat = window.setInterval(() => void api("renewAutoPrintLease", { deviceId: deviceId(), leaseVersion: lease }).catch(handleError), 45_000);
    const jobs = window.setInterval(() => void poll(), 5_000);
    void poll();
    return () => { stopped = true; window.clearInterval(heartbeat); window.clearInterval(jobs); };
  }, [api, lease, setLease]);
}

export function KitchenAutoPrintControl({ api, authScope }: { api: Api; authScope: "admin" | "kitchen" }) {
  const { showError, showInfo, showSuccess } = useAdminToast();
  const [notice, setNotice] = useState("");
  const [statusError, setStatusError] = useState(false);
  const [details, setDetails] = useState(false);
  const [identity, setIdentity] = useState({ role: "", username: "" });
  const [allowed, setAllowed] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const adminLease = useContext(AdminLease);
  const [localLease, setLocalLease] = useState<number | null>(null);
  const setLease = adminLease ?? setLocalLease;
  usePrinterLoop(api, localLease, setLocalLease);
  const load = useCallback(async () => {
    try {
      const session = await fetch(`/api/auth/session?scope=${authScope}`);
      const sessionData = await session.json();
      const permitted = sessionData.role === "admin" || Boolean(sessionData.permissions?.canManageKitchenAutoPrint);
      setIdentity({ role: sessionData.role, username: sessionData.username });
      setAllowed(permitted);
      if (!permitted) return;
      const data = await api("getAutoPrintStatus", { deviceId: deviceId() });
      setStatus(data.data);
      setStatusError(false);
    } catch { setStatusError(true); }
  }, [api, authScope]);

  useEffect(() => { void load(); const timer = window.setInterval(() => void load(), 15_000); return () => window.clearInterval(timer); }, [load]);

  if (!allowed) return null;
  const mine = status?.station?.isCurrentDevice;
  const enabled = Boolean(mine && isPrinterConnected() && status?.station?.state === "active");
  const paused = Boolean(mine && (status?.station?.state === "paused" || !isPrinterConnected()));

  const toggle = async () => {
    setBusy(true);
    setNotice("");
    try {
      if (status?.station) {
        await api("disableAutoPrint", { deviceId: deviceId(), leaseVersion: status!.station!.leaseVersion });
        setLease(null);
        showSuccess("Kitchen auto-print disabled");
      } else {
        if (!isBluetoothSupported()) throw new Error("Bluetooth is not supported in this browser. Use Chrome or Edge on Android or desktop.");
        const connected = await connectPrinter();
        if (!connected || !getConnectedPrinterName()) throw new Error("Bluetooth printer is not connected. Connect a printer, then enable auto-print.");
        setLease((await api("enableAutoPrint", { deviceId: deviceId(), deviceLabel: deviceLabel(), printerName: getConnectedPrinterName() })).data.station.leaseVersion);
        showSuccess("Kitchen auto-print enabled");
      }
      await load();
    } catch (error) { if (error instanceof PrinterSelectionCancelled) { setNotice(error.message); return; } showError("Could not change auto-print", error instanceof Error ? error.message : "Please try again."); }
    finally { setBusy(false); }
  };

  const reconnect = async () => {
    setBusy(true);
    setNotice("");
    try {
      await connectPrinter();
      setLease((await api("enableAutoPrint", { deviceId: deviceId(), deviceLabel: deviceLabel(), printerName: getConnectedPrinterName() })).data.station.leaseVersion);
      await load();
      showSuccess("Printer reconnected");
    } catch (error) { if (error instanceof PrinterSelectionCancelled) { setNotice("No printer selected. Auto-print remains paused."); return; } showError("Could not reconnect printer", error instanceof Error ? error.message : "Please try again."); }
    finally { setBusy(false); }
  };

  return (
    <div className="flex items-center gap-2">
      <button type="button" aria-haspopup="dialog" aria-expanded={details} aria-label="Automatic kitchen-ticket printing" disabled={busy}
        onClick={() => { setDetails(true); void load(); }} className={`flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:goko-focus disabled:opacity-50 ${enabled ? "bg-emerald-100 text-emerald-800 ring-1 ring-emerald-300 dark:bg-emerald-950 dark:text-emerald-300" : paused ? "bg-amber-100 text-amber-800 ring-1 ring-amber-300 dark:bg-amber-950 dark:text-amber-300" : "bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-muted dark:text-gray-300"}`}>
        <PrinterIcon className="h-4 w-4" aria-hidden="true" />
        <span className="text-xs sm:text-sm">{busy ? "Working…" : enabled ? "Auto-print On" : paused ? "Auto-print Paused" : status?.station ? "Printer in use" : "Auto-print Off"}</span>
      </button>
      {paused && !statusError && <button type="button" onClick={() => void reconnect()} className="min-h-11 rounded-lg border border-amber-300 px-3 py-2 text-sm font-medium text-amber-800 hover:bg-amber-50 focus-visible:goko-focus dark:text-amber-300"><RefreshCwIcon className="mr-1 inline h-4 w-4" aria-hidden="true" />Reconnect</button>}
      {status?.reviewCount ? <span className="hidden items-center gap-1 text-xs font-medium text-amber-700 sm:flex dark:text-amber-300"><AlertTriangleIcon className="h-3.5 w-3.5" aria-hidden="true" />{status.reviewCount} review</span> : enabled && <CheckCircleIcon className="hidden h-4 w-4 text-emerald-600 sm:block" aria-label="Printer connected" />}
      <Dialog open={details} onOpenChange={setDetails}>
        <DialogContent>
          <DialogTitle>Automatic kitchen printing</DialogTitle>
          <DialogDescription>View the active printer and manage automatic tickets.</DialogDescription>
          {statusError ? <><p role="alert">Could not load printer status. Retry before changing auto-print.</p><button className="min-h-11 rounded-lg border px-4" onClick={() => void load()}>Retry printer status</button></> : status?.station ? <>
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <dt>Account</dt><dd>{status.station.ownerDisplayName} ({status.station.ownerUsername})</dd>
              <dt>Device</dt><dd>{status.station.deviceLabel}</dd>
              <dt>Printer</dt><dd>{status.station.printerName}</dd>
              <dt>Status</dt><dd>{status.station.state === "active" ? "On" : "Paused"}</dd>
            </dl>
            <p className="text-sm">Turning off stops subsequent tickets. A ticket already printing may finish.</p>
            {(identity.role === "admin" || (mine && identity.username === status.station.ownerUsername)) &&
              <button className="min-h-11 rounded-lg bg-red-700 px-4 text-white" disabled={busy} onClick={() => void toggle()}>Turn off auto-print</button>}
            {!mine && <button className="min-h-11 rounded-lg border px-4" disabled={busy} onClick={async () => {
              setBusy(true);
              try {
                await api("requestAutoPrintHandoff", { deviceId: deviceId(), deviceLabel: deviceLabel() });
                setNotice("Handoff requested. An admin must approve before this device can enable printing.");
              } catch (error) { showError("Could not request handoff", error instanceof Error ? error.message : "Please retry."); }
              finally { setBusy(false); }
            }}>Request printer handoff</button>}
          </> : status ? <>
            <p>No active printer.</p>
            <p className="text-sm">To print on this device, switch on the printer and Bluetooth, then choose your printer. Only new orders will print.</p>
            <button className="min-h-11 rounded-lg bg-emerald-700 px-4 text-white" disabled={busy} onClick={() => void toggle()}>Connect printer and enable</button>
          </> : <p>Loading printer status…</p>}
          {notice && <p role="status" className="text-sm">{notice}</p>}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Persistent admin approval prompt, rendered below the kitchen header. */
export function KitchenAutoPrintHandoffBanner({ api, authScope }: { api: Api; authScope: "admin" | "kitchen" }) {
  const { showError, showSuccess } = useAdminToast();
  const [handoff, setHandoff] = useState<Status["handoff"]>(null);
  const [canResolve, setCanResolve] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const session = await fetch(`/api/auth/session?scope=${authScope}`);
      const data = await session.json();
      const allowed = data.role === "admin" || Boolean(data.permissions?.canManageKitchenAutoPrint);
      setCanResolve(allowed && data.role === "admin");
      if (!allowed) return;
      const status = await api("getAutoPrintStatus", { deviceId: deviceId() });
      setHandoff(status.data.handoff || null);
    } catch { /* no banner on an unavailable optional service */ }
  }, [api, authScope]);
  useEffect(() => { void load(); const timer = window.setInterval(() => void load(), 15_000); return () => window.clearInterval(timer); }, [load]);
  if (!handoff || !canResolve) return null;
  const decide = async (approve: boolean) => {
    setBusy(true);
    try {
      await api("resolveAutoPrintHandoff", { handoffId: handoff.id, approve });
      showSuccess(approve ? "Printer handoff approved" : "Printer handoff declined");
      await load();
    } catch (error) { showError("Could not resolve printer handoff", error instanceof Error ? error.message : "Please try again."); }
    finally { setBusy(false); }
  };
  return <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 dark:border-amber-900 dark:bg-amber-950" role="status" aria-live="polite">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm font-medium text-amber-900 dark:text-amber-100"><AlertTriangleIcon className="mr-1 inline h-4 w-4" aria-hidden="true" />{handoff.requesterDisplayName} requested auto-print on {handoff.requesterDeviceLabel}.</p>
      <div className="flex gap-2"><button type="button" disabled={busy} onClick={() => void decide(false)} className="min-h-9 rounded-lg border border-amber-400 px-3 text-sm font-medium text-amber-900 hover:bg-amber-100 focus-visible:goko-focus dark:text-amber-100">Keep Current</button><button type="button" disabled={busy} onClick={() => void decide(true)} className="min-h-9 rounded-lg bg-amber-700 px-3 text-sm font-medium text-white hover:bg-amber-800 focus-visible:goko-focus">Approve Handoff</button></div>
    </div>
  </div>;
}
