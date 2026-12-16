import { beforeEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { NextRequest } from "next/server";

const auth = vi.hoisted(() => ({ authenticateUser: vi.fn(), getDb: vi.fn() }));

vi.mock("@/lib/auth", () => ({ authenticateUser: auth.authenticateUser }));
vi.mock("@/db", () => ({ getDb: auth.getDb }));
vi.mock("@/db/queries", () => ({
  getMonthKey: vi.fn(() => "SEPTEMBER-2026"),
  addSystemLog: vi.fn(async () => {}),
}));

import { POST } from "@/app/api/admin/import/route";

function templateReq() {
  return new NextRequest("http://localhost/api/admin/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "template", username: "staff1" }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.authenticateUser.mockReset();
});

describe("Check-in import template RBAC", () => {
  it("401 without session", async () => {
    auth.authenticateUser.mockResolvedValue(null);
    expect((await POST(templateReq())).status).toBe(401);
  });

  it("403 without canAddCheckin", async () => {
    auth.authenticateUser.mockResolvedValue({
      role: "staff",
      displayName: "Viewer",
      permissions: { canViewRecords: true },
    });
    const res = await POST(templateReq());
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "Insufficient permissions" });
  });

  it("returns xlsx template with canAddCheckin", async () => {
    auth.authenticateUser.mockResolvedValue({
      role: "staff",
      displayName: "Importer",
      permissions: { canAddCheckin: true },
    });
    const res = await POST(templateReq());
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/spreadsheetml/);
  });
});

function upload(bytes: ArrayBuffer) {
  const body = new FormData();
  body.set("file", new Blob([bytes]), "checkins.xlsx");
  return POST(new NextRequest("http://localhost/api/admin/import", { method: "POST", body }));
}

const importer = { role: "staff", permissions: { canAddCheckin: true } };

it("authorizes uploads before opening workbooks and rejects invalid files before database access", async () => {
  const bad = new ArrayBuffer(4);
  auth.authenticateUser.mockResolvedValue(null);
  expect((await upload(bad)).status).toBe(401);
  auth.authenticateUser.mockResolvedValue({ role: "staff", permissions: {} });
  expect((await upload(bad)).status).toBe(403);
  auth.authenticateUser.mockResolvedValue(importer);
  expect((await upload(bad)).status).toBe(400);
  expect(auth.getDb).not.toHaveBeenCalled();
});

it("imports the downloaded split-name template, checks foreign IDs and reports original row numbers", async () => {
  auth.authenticateUser.mockResolvedValue(importer);
  const template = await (await POST(templateReq())).arrayBuffer();
  expect((await upload(template)).status).toBe(400);
  const book = XLSX.read(template);
  const sheet = book.Sheets[book.SheetNames[0]];
  const base = { first_name: "Asha", last_name: "Guest", contact: "0012345678", arrival_date: 46000, dob: 36526 };
  XLSX.utils.sheet_add_json(sheet, [
    { ...base, nationality: "Indian", id_type: "aadhaar" },
    { ...base, nationality: "France", id_type: "driving_licence" },
    { ...base, nationality: "France", id_type: "passport" },
    { ...base, nationality: "France", visa_link: "https://example.com/visa", contact: "0022222222" },
  ], { origin: "A4", skipHeader: true, header: XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1 })[0] });
  const bytes = XLSX.write(book, { type: "array", bookType: "xlsx" });
  const values = vi.fn();
  const limit = vi.fn().mockResolvedValue([]);
  auth.getDb.mockReturnValue({
    select: () => ({ from: () => ({ where: () => ({ limit }) }) }),
    insert: () => ({ values }),
  });
  const result = await (await upload(bytes)).json();
  expect(result).toMatchObject({ total: 4, inserted: 2, failed: [{ row: 5 }, { row: 6 }] });
  expect(values).toHaveBeenNthCalledWith(1, expect.objectContaining({
    name: "Asha Guest", contact: "0012345678", arrivalDate: "2025-12-09", dob: "2000-01-01",
    nationality: "India", idType: "aadhaar",
  }));
  expect(values).toHaveBeenNthCalledWith(2, expect.objectContaining({ idType: "passport", visaLink: "https://example.com/visa" }));
  limit.mockResolvedValue([{ id: 1 }]);
  expect(await (await upload(bytes)).json()).toMatchObject({ skipped: 2, inserted: 0 });
  expect(values).toHaveBeenCalledTimes(2);
});

it("preserves legacy name and date values, limits imports to 500 and reports failed inserts", async () => {
  auth.authenticateUser.mockResolvedValue(importer);
  const build = (count: number) => {
    const book = XLSX.utils.book_new();
    const rows = Array.from({ length: count }, (_, i) => ["Legacy Guest", "010" + i, "09/12/2025"]);
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["name", "contact", "arrival_date"], ...rows]), "Data");
    return XLSX.write(book, { type: "array", bookType: "xlsx" });
  };
  expect((await upload(build(501))).status).toBe(400);
  expect(auth.getDb).not.toHaveBeenCalled();
  const values = vi.fn().mockRejectedValueOnce(new Error("Storage unavailable"));
  auth.getDb.mockReturnValue({
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
    insert: () => ({ values }),
  });
  expect(await (await upload(build(500))).json()).toMatchObject({ inserted: 499, failed: [{ row: 2 }] });
  expect(values).toHaveBeenCalledWith(expect.objectContaining({ name: "Legacy Guest", arrivalDate: "2025-12-09" }));
});
