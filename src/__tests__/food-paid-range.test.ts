import { describe, expect, it } from "vitest";
import { paidRangeBounds, paidRangeError, recentOrderDates } from "@/lib/foodPaidRange";

describe("paid summary order dates", () => {
  it.each([
    [1, "2026-01-01", "2026-01-01"],
    [7, "2026-01-01", "2025-12-26"],
    [14, "2024-03-13", "2024-02-29"],
    [90, "2026-12-15", "2026-09-17"],
  ] as const)("includes today in %i days", (days, today, dateFrom) => {
    expect(recentOrderDates(days, today)).toEqual({ dateFrom, dateTo: today });
  });
  it.each([
    ["", ""], ["2026-01-01", ""], ["2026-02-29", "2026-03-01"],
    ["2026-04-31", "2026-05-01"], ["2026-09-01", "2026-08-31"],
    ["2026-12-14", "2026-12-15"], ["2026-1-1", "2026-01-02"],
  ])("rejects %s through %s", (dateFrom, dateTo) => {
    expect(paidRangeError({ dateFrom, dateTo }, "2026-12-14")).toBeTruthy();
  });
  it("accepts same-day history including the final millisecond IST", () => {
    const range = { dateFrom: "2024-02-29", dateTo: "2024-02-29" };
    expect(paidRangeError(range, range.dateTo)).toBe("");
    expect(paidRangeBounds(range)).toEqual({ start: "2024-02-28T18:30:00.000Z", end: "2024-02-29T18:30:00.000Z" });
  });
});
