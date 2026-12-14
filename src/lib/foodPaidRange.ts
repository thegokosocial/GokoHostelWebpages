import { addCalendarDays } from "./inventoryAvailability";
import { todayIST } from "./utils";

export type PaidRange = { dateFrom: string; dateTo: string };

export function recentOrderDates(days: number, today = todayIST()): PaidRange {
  return { dateFrom: addCalendarDays(today, 1 - days), dateTo: today };
}

function validDay(day: string) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const date = new Date(day + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(day);
}

export function paidRangeError({ dateFrom, dateTo }: PaidRange, today = todayIST()) {
  if (!validDay(dateFrom) || !validDay(dateTo)) return "Select both order dates.";
  if (dateFrom > dateTo) return "End date must be on or after start date.";
  if (dateTo > today) return "Order dates cannot be in the future.";
  return "";
}

// Order timestamps are UTC. Use an exclusive end to include the last millisecond.
export function paidRangeBounds({ dateFrom, dateTo }: PaidRange) {
  const midnight = (date: string) => new Date(date + "T00:00:00+05:30").toISOString();
  return { start: midnight(dateFrom), end: midnight(addCalendarDays(dateTo, 1)) };
}
