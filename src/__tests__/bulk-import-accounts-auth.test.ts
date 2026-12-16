import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import * as XLSX from "xlsx";
import { POST } from "@/app/api/admin/bulk-import-accounts/route";

const q = vi.hoisted(() => ({
  authenticateUser: vi.fn(),
  getSetting: vi.fn(async () => null),
  getDb: vi.fn(),
  addSystemLog: vi.fn(async () => {}),
}));
vi.mock("@/lib/auth", () => ({ authenticateUser: q.authenticateUser }));
vi.mock("@/db/queries", () => ({ ...q, getMonthKey: () => "SEPTEMBER-2026" }));
vi.mock("@/db", () => ({ getDb: q.getDb }));

const url = "http://localhost/api/admin/bulk-import-accounts";
function template(action: string) {
  return POST(new NextRequest(url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action }),
  }));
}

function upload(importType: string, bytes: ArrayBuffer) {
  const body = new FormData();
  body.set("importType", importType);
  body.set("file", new Blob([bytes]), "records.xlsx");
  return POST(new NextRequest(url, { method: "POST", body }));
}

beforeEach(() => {
  vi.clearAllMocks();
  q.authenticateUser.mockResolvedValue({ role: "admin", permissions: {} });
});

it("rejects unknown template actions for admins", async () => {
  expect((await template("nope")).status).toBe(400);
});

for (const [kind, action] of [["expenses", "expenseTemplate"], ["income", "incomeTemplate"]]) {
  describe(kind, () => {
    for (const role of [null, "manager", "staff"]) {
      it(`blocks ${role || "anonymous"} before reading categories or processing rows`, async () => {
        q.authenticateUser.mockResolvedValue(role && { role, permissions: {
          canManageAccounts: true, canManageAccountSettings: true, canAddExpense: true, canAddIncome: true,
        } });
        const status = role ? 403 : 401;
        expect((await template(action)).status).toBe(status);
        expect((await upload(kind, new ArrayBuffer(0))).status).toBe(status);
        expect(q.getSetting).not.toHaveBeenCalled();
        expect(q.getDb).not.toHaveBeenCalled();
        expect(q.addSystemLog).not.toHaveBeenCalled();
      });
    }

    it("accepts an admin template, rejects empty data and skips a duplicate retry", async () => {
      const response = await template(action);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toMatch(/spreadsheetml/);
      const bytes = await response.arrayBuffer();
      expect((await upload(kind, bytes)).status).toBe(400);
      const workbook = XLSX.read(bytes);
      XLSX.utils.sheet_add_aoa(workbook.Sheets[workbook.SheetNames[0]], [
        ["2026-09-10", 120.5, kind === "expenses" ? "Rent" : "stay"],
      ], { origin: "A3" });
      const filled = XLSX.write(workbook, { type: "array", bookType: "xlsx" });
      const values = vi.fn();
      const limit = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([{ id: 1 }]);
      q.getDb.mockReturnValue({
        select: () => ({ from: () => ({ where: () => Object.assign([], { limit }) }) }),
        insert: () => ({ values }),
      });
      expect(await (await upload(kind, filled)).json()).toMatchObject({ inserted: 1, failed: [] });
      expect(await (await upload(kind, filled)).json()).toMatchObject({ skipped: 1, inserted: 0 });
      expect(values).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ amount: 12050 }));
    });
  });
}
