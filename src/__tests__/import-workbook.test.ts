import { describe, expect, it } from "vitest";
import { zipSync, unzipSync } from "fflate";
import * as XLSX from "xlsx";
import { MAX_FILE_BYTES, readImportForm, readImportRows } from "@/lib/importWorkbook";

function workbook(rows: unknown[][]) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "Data");
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["ignored"]]), "Other");
  return new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx", compression: true }));
}

describe("XLSX import limits and compatibility", () => {
  it("retains raw dates, text contacts, amounts and physical row numbers", () => {
    const bytes = workbook([["name", "contact", "arrival_date"], [], ["Guest", "00123", 46000]]);
    const rows = readImportRows(bytes, "checkins");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "Guest", contact: "00123", arrival_date: 46000, __rowNum__: 2 });
    const money = workbook([["date", "amount"], ["09/12/2025", 12.34]]);
    expect(readImportRows(money, "income")[0].amount).toBe(12.34);
    expect(() => readImportRows(money, "expenses")).toThrow(/Missing required/);
  });

  it("rejects missing or repeated headers, wrong ledger and oversized ranges", () => {
    expect(() => readImportRows(workbook([["date", "amount", "amount"]]), "income")).toThrow(/duplicate/);
    expect(() => readImportRows(workbook([["date", "amount", "category"]]), "income")).toThrow(/income template/);
    expect(() => readImportRows(workbook([["date", "amount"]]), "checkins")).toThrow(/Missing required/);
    expect(() => readImportRows(workbook([Array.from({ length: 65 }, (_, i) => "col" + i)]), "income")).toThrow(/64 columns/);
    const rows = Array.from({ length: 2049 }, () => ["date", "amount"]);
    expect(() => readImportRows(workbook(rows), "income")).toThrow(/2048 rows/);
  });

  it("rejects unrelated, corrupt, macro-enabled and excessive archives", () => {
    const read = (bytes: Uint8Array) => readImportRows(bytes, "income");
    expect(() => read(new TextEncoder().encode("date,amount"))).toThrow(/xlsx/);
    const data = workbook([["date", "amount"]]);
    expect(() => read(data.slice(0, -40))).toThrow(/xlsx/);
    expect(() => read(zipSync({ "test.txt": new Uint8Array(1) }))).toThrow(/xlsx/);
    const files = unzipSync(data);
    expect(() => read(zipSync({ ...files, "xl/vbaProject.bin": new Uint8Array(1) }))).toThrow(/Unsupported/);
    const expanded = zipSync({ ...files, "padding": new Uint8Array(8 * 1024 * 1024) }, { level: 1 });
    expect(() => read(expanded)).toThrow(/expanded/);
    expect(() => read(new Uint8Array(MAX_FILE_BYTES + 1))).toThrow(/File too large/);
  });

  it("allows a 5 MiB file in its envelope and bounds bodies without Content-Length", async () => {
    const request = (size: number) => {
      const data = new FormData();
      data.set("file", new Blob([new ArrayBuffer(size)]), "test.xlsx");
      return new Request("http://localhost", { method: "POST", body: data });
    };
    const form = await readImportForm(request(MAX_FILE_BYTES));
    expect((form.get("file") as File).size).toBe(MAX_FILE_BYTES);
    const oversized = new Request("http://localhost", {
      method: "POST", headers: { "content-type": "multipart/form-data; boundary=test" },
      body: new Uint8Array(MAX_FILE_BYTES + 65537),
    });
    await expect(readImportForm(oversized)).rejects.toMatchObject({ status: 413 });
    const announced = request(1);
    announced.headers.set("content-length", "6000000");
    await expect(readImportForm(announced)).rejects.toMatchObject({ status: 413 });
  });
});
