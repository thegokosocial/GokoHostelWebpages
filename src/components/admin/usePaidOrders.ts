import { useCallback, useEffect, useRef, useState } from "react";
import { foodPaymentStatus } from "@/lib/foodPaymentBalance";
import { paidRangeError, recentOrderDates, type PaidRange } from "@/lib/foodPaidRange";
import type { Order } from "./AdminFoodOrders";
import type { PaidPhase, PaidSelection } from "./PaidOrderControls";

function preset(days: number): PaidSelection {
  return { ...recentOrderDates(days), days: days === 7 || days === 14 ? days : null };
}

export function usePaidOrders(apiCall: (body: Record<string, unknown>) => Promise<Response>, allowed: boolean) {
  const [selection, setSelection] = useState(() => preset(7));
  const [orders, setOrders] = useState<Order[]>([]);
  const [phase, setPhase] = useState<PaidPhase>("idle");
  const request = useRef<symbol | null>(null);

  const clear = useCallback(() => {
    request.current = null;
    setOrders([]);
    setPhase("idle");
  }, []);

  useEffect(() => {
    if (!allowed) clear();
    return () => { request.current = null; };
  }, [allowed, clear]);

  const select = useCallback((days: number | null, range?: PaidRange) => {
    clear();
    setSelection(previous => days === null ? { ...(range ?? previous), days } : preset(days));
  }, [clear]);

  async function fetchOrders() {
    if (!allowed || request.current) return;
    const range = selection.days === null ? selection : preset(selection.days);
    if (paidRangeError(range)) return;
    const token = Symbol();
    request.current = token;
    setSelection(range);
    setPhase("loading");
    setOrders([]);
    try {
      const rows = new Map<number, Order>();
      while (request.current === token) {
        const response = await apiCall({
          action: "listOrders", status: "all_history", paymentStatus: "paid", paidSummary: true,
          dateFrom: range.dateFrom, dateTo: range.dateTo, limit: 200, offset: rows.size,
          includeItems: false, includeModifications: false,
        });
        if (!response.ok) throw new Error("Paid history unavailable");
        const page = (await response.json()).orders;
        if (request.current !== token) return;
        if (!Array.isArray(page) || page.length > 200) throw new Error("Invalid paid page");
        for (const order of page) {
          if (!Number.isSafeInteger(order.id) || order.id <= 0 || rows.has(order.id)
            || !Number.isSafeInteger(order.total) || order.total < 0 || order.paymentStatus !== "paid") {
            throw new Error("Invalid paid order");
          }
          rows.set(order.id, order);
        }
        if (page.length < 200) break;
      }
      if (request.current === token) {
        setOrders([...rows.values()].filter(o => foodPaymentStatus(o) === "paid" && o.status !== "cancelled" && !o.hasPendingPrice));
        setPhase("ready");
      }
    } catch {
      if (request.current === token) setPhase("failed");
    } finally {
      if (request.current === token) request.current = null;
    }
  }

  return { selection, phase, orders: allowed ? orders : [], select, fetchOrders, clear };
}
