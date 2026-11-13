import { beforeEach, describe, expect, it, vi } from "vitest";

const q = vi.hoisted(() => ({
  getDb: vi.fn(), getSetting: vi.fn(), getPendingPriceOrderIds: vi.fn(), updateFoodOrder: vi.fn(), addAuditEntry: vi.fn(),
}));

vi.mock("@/db", () => ({ getDb: q.getDb }));
vi.mock("@/db/queries", () => ({
  getSetting: q.getSetting, getPendingPriceOrderIds: q.getPendingPriceOrderIds,
  updateFoodOrder: q.updateFoodOrder, addAuditEntry: q.addAuditEntry,
}));

import { autoReleasePaidCafeTables } from "@/lib/foodCafeTableRelease";

const paidTableOrder = {
  id: 10, guestType: "walkin", guestPhone: "1727008888888", roomInfo: "Table 1",
  total: 500, amountPaid: 500, amountRefunded: 0, status: "served", createdAt: "2026-11-13T10:00:00.000Z",
};

function dbReturning(firstRows: (typeof paidTableOrder)[], tableRows: (typeof paidTableOrder)[]) {
  let select = 0;
  return {
    select: () => ({ from: () => ({ where: () => {
      select += 1;
      return select === 1 ? Promise.resolve(firstRows) : { orderBy: async () => tableRows };
    } }) }),
  };
}

describe("autoReleasePaidCafeTables", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    q.getPendingPriceOrderIds.mockResolvedValue(new Set());
    q.updateFoodOrder.mockResolvedValue(undefined);
    q.addAuditEntry.mockResolvedValue(undefined);
  });

  it("preserves the manual release flow while the setting is off", async () => {
    q.getSetting.mockResolvedValue("false");
    await expect(autoReleasePaidCafeTables([10], "Admin")).resolves.toEqual([]);
    expect(q.getDb).not.toHaveBeenCalled();
  });

  it("releases a complete paid table session when enabled", async () => {
    q.getSetting.mockResolvedValue("true");
    q.getDb.mockReturnValue(dbReturning([paidTableOrder], [paidTableOrder]));
    await expect(autoReleasePaidCafeTables([10], "Admin")).resolves.toEqual([10]);
    expect(q.updateFoodOrder).toHaveBeenCalledWith(10, { guestPhone: "r:1727008888888" });
    expect(q.addAuditEntry).toHaveBeenCalledWith(expect.objectContaining({ action: "food_table_auto_released" }));
  });

  it("waits for every order in the table session to be settled", async () => {
    q.getSetting.mockResolvedValue("true");
    q.getDb.mockReturnValue(dbReturning([paidTableOrder], [paidTableOrder, { ...paidTableOrder, id: 11, amountPaid: 0 }]));
    await expect(autoReleasePaidCafeTables([10], "Admin")).resolves.toEqual([]);
    expect(q.updateFoodOrder).not.toHaveBeenCalled();
  });
});
