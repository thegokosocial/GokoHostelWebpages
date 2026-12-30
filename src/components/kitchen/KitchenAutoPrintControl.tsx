"use client";

import { useCallback, useEffect, createContext, useContext, useRef, useState } from "react";
import { AlertTriangleIcon, CheckCircleIcon, PrinterIcon, RefreshCwIcon } from "lucide-react";
import { PrinterSelectionCancelled, connectPrinter, disconnectPrinter, getConnectedPrinterName, isBluetoothSupported, isPrinterConnected } from "@/lib/thermalPrint";
import { useAdminToast } from "@/components/admin/AdminToast";

import { useKitchenPrinter, printerDeviceId, type KitchenPrinter } from "./useKitchenPrinter";
import { exportPrinterDiagnostics, printerEvent } from "@/lib/printerDiagnostics";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";

type Api = (action: string, extra?: Record<string, unknown>) => Promise<any>;
type Status = { review?: Array<{ id: string; reason: string; ticket: { orderNumber: string; createdAt: string } }>; station: null | { sessionId: string; state: "active" | "paused"; deviceLabel: string; printerName: string; ownerDisplayName: string; ownerUsername?: string; leaseVersion: number; isCurrentDevice: boolean; pausedReason: string }; handoff: null | { id: string; requesterDisplayName: string; requesterDeviceLabel: string }; reviewCount: number };

const deviceId = printerDeviceId;
function deviceLabel() {
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || "device";
  return `${navigator.userAgent.includes("Chrome") ? "Chrome" : "Browser"} on ${platform}`.slice(0, 80);
}

const AdminLease = createContext<KitchenPrinter | null>(null);

export function AdminPrintProvider({ password, children }: { password: string; children: React.ReactNode }) {
  const api = useCallback<Api>(async (action, extra) => {
    const response = await fetch("/api/food/kitchen", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password, scope: "admin", action, ...extra }),
    });
    if (!response.ok) throw Object.assign(new Error("Printer server request failed"), { status: response.status });
    return response.json();
  }, [password]);
  const printer = useKitchenPrinter(api);
  return <AdminLease.Provider value={printer}>{children}</AdminLease.Provider>;
}

export function KitchenAutoPrintControl({ api, authScope }: { api: Api; authScope: "admin" | "kitchen" }) {
  const { showError, showSuccess } = useAdminToast();
  const [notice, setNotice] = useState("");
  const [statusError, setStatusError] = useState(false);
  const [details, setDetails] = useState(false);
  const [identity, setIdentity] = useState({ role: "", username: "" });
  const [allowed, setAllowed] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const loadingRef = useRef(false);
  const actionRef = useRef(false);
  const adminLease = useContext(AdminLease);
  const localPrinter = useKitchenPrinter(api, !adminLease, authScope);
  const printer = adminLease ?? localPrinter;
  const setLease = printer.activate;
  const load = useCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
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
    finally { loadingRef.current = false; }
  }, [api, authScope]);

  useEffect(() => { void load(); const timer = window.setInterval(() => void load(), 15_000); return () => window.clearInterval(timer); }, [load]);

  if (!allowed) return null;
  const mine = status?.station?.isCurrentDevice;
  const enabled = Boolean(mine && isPrinterConnected() && printer.station && printer.phase === "On" && status?.station?.state === "active");
  const paused = Boolean(mine && !enabled);
  const recovering = Boolean(paused && ["Checking printer…", "Checking printer status…", "Reconnecting…", "Waiting for the printer tab…"].includes(printer.phase));

  const toggle = async () => {
    if (actionRef.current) return;
    actionRef.current = true;
    setBusy(true);
    setNotice("");
    try {
      if (status?.station) {
        await api("disableAutoPrint", { deviceId: deviceId(), leaseVersion: status!.station!.leaseVersion });
        setLease(null);
        showSuccess("Kitchen auto-print disabled");
      } else {
        if (!isBluetoothSupported()) throw new Error("Bluetooth is not supported in this browser. Use Chrome or Edge on Android or desktop.");
        setNotice("Opening Bluetooth chooser…");
        const connected = await connectPrinter();
        setNotice("Printer selected. Connecting and checking the print service…");
        if (!connected || !getConnectedPrinterName()) throw new Error("Bluetooth printer is not connected. Connect a printer, then enable auto-print.");
        setLease((await api("enableAutoPrint", { deviceId: deviceId(), deviceLabel: deviceLabel(), printerName: getConnectedPrinterName() })).data.station);
        showSuccess("Kitchen auto-print enabled");
      }
      await load();
    } catch (error) {
      if (error instanceof PrinterSelectionCancelled) { setNotice(error.message); return; }
      const details = error instanceof Error ? error.message : "Please try again.";
      printerEvent("ui_enable_failed", { code: error instanceof Error ? error.name : "Error" });
      showError("Could not change auto-print", `${details}\n\nPrinter diagnostics:\n${exportPrinterDiagnostics()}`);
    }
    finally { actionRef.current = false; setBusy(false); }
  };

  const reconnect = async () => {
    if (actionRef.current) return;
    actionRef.current = true;
    setBusy(true);
    setNotice("");
    printerEvent("ui_reconnect_start", { source: "manual" });
    try {
      disconnectPrinter();
      await connectPrinter();
      printerEvent("ui_reconnect_bluetooth_ready", { source: "manual" });
      const live = (await api("getAutoPrintStatus", { deviceId: deviceId() })).data.station;
      if (!live?.isCurrentDevice || live.ownerUsername !== identity.username) {
        printerEvent("ui_reconnect_station_mismatch", { source: "manual" });
        throw new Error("Printer ownership changed. Refresh printer details.");
      }
      // The provider controller owns lease recovery. Calling recover here as
      // well races its poll loop and can make one request reject the lease
      // generation just advanced by the other, even though recovery succeeds.
      setLease(live);
      printer.retry();
      await load();
      printerEvent("ui_reconnect_resume_requested", { source: "manual" });
      showSuccess("Printer connection restored; auto-print is resuming");
    } catch (error) {
      if (error instanceof PrinterSelectionCancelled) { setNotice("No printer selected. Auto-print remains paused."); return; }
      printerEvent("ui_reconnect_failed", { source: "manual", code: error instanceof Error ? error.name : "Error" });
      showError("Could not reconnect printer", `${error instanceof Error ? error.message : "Please try again."}\n\nPrinter diagnostics:\n${exportPrinterDiagnostics()}`);
    }
    finally { actionRef.current = false; setBusy(false); }
  };

  return (
    <div className="flex items-center gap-2">
      <button type="button" aria-haspopup="dialog" aria-expanded={details} aria-label="Automatic kitchen-ticket printing" disabled={busy}
        onClick={() => { setDetails(true); void load(); }} className={`flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:goko-focus disabled:opacity-50 ${enabled ? "bg-emerald-100 text-emerald-800 ring-1 ring-emerald-300 dark:bg-emerald-950 dark:text-emerald-300" : paused ? "bg-amber-100 text-amber-800 ring-1 ring-amber-300 dark:bg-amber-950 dark:text-amber-300" : "bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-muted dark:text-gray-300"}`}>
        <PrinterIcon className="h-4 w-4" aria-hidden="true" />
        <span className="text-xs sm:text-sm">{busy ? "Working…" : enabled ? "Auto-print On" : recovering ? "Auto-print Reconnecting…" : paused ? "Auto-print Paused" : status?.station ? "Printer in use" : "Auto-print Off"}</span>
      </button>
      {paused && !recovering && !statusError && identity.username === status?.station?.ownerUsername && <button type="button" disabled={busy} onClick={() => void reconnect()} className="min-h-11 rounded-lg border border-amber-300 px-3 py-2 text-sm font-medium text-amber-800 hover:bg-amber-50 focus-visible:goko-focus dark:text-amber-300"><RefreshCwIcon className="mr-1 inline h-4 w-4" aria-hidden="true" />Reconnect</button>}
      {status?.reviewCount ? <span className="flex items-center gap-1 text-xs font-medium text-amber-700 sm:flex dark:text-amber-300"><AlertTriangleIcon className="h-3.5 w-3.5" aria-hidden="true" />{status.reviewCount} review</span> : enabled && <CheckCircleIcon className="hidden h-4 w-4 text-emerald-600 sm:block" aria-label="Printer connected" />}
      <Dialog open={details} onOpenChange={setDetails}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto" aria-busy={busy || loadingRef.current}>
          <DialogTitle>Automatic kitchen printing</DialogTitle>
          <DialogDescription>View the active printer and manage automatic tickets.</DialogDescription>
          {statusError ? <><p role="alert">Could not load printer status. Retry before changing auto-print.</p><button className="min-h-11 rounded-lg border px-4" onClick={() => void load()}>Retry printer status</button></> : status?.station ? <>
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <dt>Account</dt><dd>{status.station.ownerDisplayName} ({status.station.ownerUsername})</dd>
              <dt>Device</dt><dd>{status.station.deviceLabel}</dd>
              <dt>Printer</dt><dd>{status.station.printerName}</dd>
              <dt>Connection</dt><dd>{mine ? printer.connection : "Reported by another device"}</dd>
              <dt>Auto-print</dt><dd>{mine ? printer.phase : status.station.state}</dd>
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
            <p className="text-xs text-muted-foreground">If the Bluetooth chooser is empty, keep the printer powered on, make sure it is not connected to another phone, and retry the scan. The chooser is controlled by Chrome/Android.</p>
            <button className="min-h-11 rounded-lg bg-emerald-700 px-4 text-white" disabled={busy} onClick={() => void toggle()}>Connect printer and enable</button>
          </> : <p>Loading printer status…</p>}
          {paused && !recovering && !statusError && identity.username === status?.station?.ownerUsername && <button disabled={busy} className="min-h-11 rounded-lg border px-4" onClick={() => void reconnect()}>Reconnect and resume</button>}
          {!!status?.review?.length && <section aria-label="Review missed tickets" className="space-y-3">
            <h3 className="font-semibold">Review missed tickets</h3>
            <p className="text-sm">Only disconnect-missed or uncertain tickets appear here. Check the paper before reprinting.</p>
            {status.review.map(job => <div key={job.id} className="rounded-lg border p-3">
              <p>#{job.ticket.orderNumber} · {job.reason === "disconnect" ? "Not sent during disconnection" : "May have printed"}</p>
              {enabled && <button disabled={busy} className="min-h-11 rounded-lg border px-3" onClick={async () => {
                if (job.reason !== "disconnect" && !window.confirm("This ticket may already have printed. Check the paper. Print another copy?")) return;
                setBusy(true);
                try { await printer.printReview(job.id); await load(); } catch { setNotice("Could not print review ticket. Retry after checking printer status."); } finally { setBusy(false); }
              }}>Print ticket</button>}
              <button disabled={busy} className="min-h-11 rounded-lg border px-3" onClick={async () => {
                setBusy(true);
                try { await api("handleReviewedTicket", { jobId: job.id }); printer.retry(); await load(); } catch { setNotice("Could not update ticket. Retry."); } finally { setBusy(false); }
              }}>Already handled</button>
            </div>)}
          </section>}
          <button className="min-h-11 rounded-lg border px-4" onClick={async () => {
            try { await navigator.clipboard.writeText(exportPrinterDiagnostics()); setNotice("Printer diagnostics copied. No guest or ticket contents included."); }
            catch { setNotice("Could not copy diagnostics. Check clipboard permission and retry."); }
          }}>Copy printer diagnostics</button>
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
