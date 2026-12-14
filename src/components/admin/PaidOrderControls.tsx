import { cn, todayIST } from "@/lib/utils";
import { paidRangeError, type PaidRange } from "@/lib/foodPaidRange";

export type PaidSelection = PaidRange & { days: number | null };
export type PaidPhase = "idle" | "loading" | "ready" | "failed";

export function PaidOrderControls({
  selection, phase, count, orderCount, onSelect, onFetch, onHide,
}: {
  selection: PaidSelection;
  phase: PaidPhase;
  count: number;
  orderCount: number;
  onSelect: (days: number | null, range?: PaidRange) => void;
  onFetch: () => void;
  onHide: () => void;
}) {
  const { days, dateFrom, dateTo } = selection;
  const error = paidRangeError(selection);
  const loading = phase === "loading";
  const ready = phase === "ready";
  const button = "min-h-11 rounded-lg px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-green";
  return (
    <section aria-label="Paid orders" className="space-y-3 border-t border-brand-mist pt-4">
      <div className="flex flex-wrap items-center gap-3">
        <h4 className="mr-auto text-xs font-bold uppercase tracking-wide text-green-600">
          Paid {ready ? `(${count})` : "orders"}
        </h4>
        <div role="group" aria-label="Order date range" className="flex rounded-xl border border-brand-mist bg-white p-1 dark:bg-card">
          {([7, 14, null] as const).map(value => (
            <button type="button" key={value ?? "custom"} aria-pressed={days === value}
              onClick={() => { if (days !== value) onSelect(value); }}
              className={cn(button, days === value ? "bg-brand-green text-white" : "text-brand-green-dark hover:bg-brand-mist")}>
              {value === null ? "Custom" : value === 7 ? "1W" : "2W"}
            </button>
          ))}
        </div>
        {days === null && (["dateFrom", "dateTo"] as const).map(key => (
          <label key={key} className="flex flex-col gap-1 text-xs text-brand-green-dark">
            {key === "dateFrom" ? "From date" : "To date"}
            <input type="date" required max={todayIST()} value={selection[key]}
              className="rounded-lg border border-brand-mist bg-white px-2 py-2 text-sm dark:bg-card"
              onChange={e => onSelect(null, { dateFrom, dateTo, [key]: e.target.value })} />
          </label>
        ))}
        <button type="button" disabled={loading || !!error} onClick={onFetch}
          className={cn(button, "bg-brand-green text-white disabled:opacity-50")}>
          {loading && <span aria-hidden className="mr-2 inline-block h-3 w-3 animate-spin rounded-full border-2 border-white border-r-transparent" />}
          {loading ? "Fetching…" : phase === "failed" ? "Retry paid orders" : "Fetch Paid Orders"}
        </button>
        {(loading || ready) && <button type="button" onClick={onHide} className={cn(button, "border border-brand-mist text-brand-green-dark")}>
          {loading ? "Cancel fetch" : "Hide Paid Orders"}
        </button>}
      </div>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {phase === "failed" && <p role="alert" className="text-sm text-red-600">Could not load paid history. Open balances are still available.</p>}
      {!error && <p role="status" className="text-xs text-brand-green-dark/80">
        Order dates {dateFrom} – {dateTo} (IST)
        {loading && " · Loading paid orders…"}
        {ready && (orderCount ? ` · ${orderCount} paid order${orderCount === 1 ? "" : "s"} including those on open tabs` : " · No paid orders for these dates and filter")}
      </p>}
    </section>
  );
}
