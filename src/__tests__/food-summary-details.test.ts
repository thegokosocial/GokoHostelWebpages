import { describe, expect, it, vi } from "vitest";
import { completeFoodDetails } from "@/lib/foodSummaryDetails";

const row = (id: number) => ({ id, status: "served", items: [{ id }] });

describe("summary detail assembly", () => {
  it.each([1, 24, 25, 26, 50, 51, 199, 200, 201, 401])(
    "reuses complete tab rows and deduplicates %i headers",
    async (n) => {
      const headers = Array.from({ length: n }, (_, i) => row(i + 1));
      const fetchMissing = vi.fn(async (ids: number[]) => ids.map(row));
      const result = await completeFoodDetails([row(1)], [...headers, ...headers], fetchMissing);
      expect(result).toEqual(headers);
      if (n === 1) expect(fetchMissing).not.toHaveBeenCalled();
      else expect(fetchMissing).toHaveBeenCalledExactlyOnceWith(headers.slice(1).map((o) => o.id));
    },
  );
  it.each([
    { label: "missing", rows: [] },
    { label: "cancelled", rows: [{ ...row(1), status: "cancelled" }] },
    { label: "duplicate", rows: [row(1), row(1)] },
    { label: "wrong order", rows: [row(2)] },
    { label: "unexpected extra order", rows: [row(1), row(2)] },
  ])("rejects $label", async ({ rows }) => {
    await expect(completeFoodDetails([], [row(1)], async () => rows)).rejects.toThrow(
      "Could not load order details",
    );
  });
  it("does not send empty requests", async () => {
    const load = vi.fn();
    await expect(completeFoodDetails([], [], load)).rejects.toThrow();
    expect(load).not.toHaveBeenCalled();
  });
});
