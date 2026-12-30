import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

describe("kitchen automatic printing persistence", () => {
  it("creates the hosted station, immutable job, and handoff tables", () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("CREATE TABLE food_orders (id INTEGER PRIMARY KEY);");
    sqlite.exec(readFileSync("migrations/0095_kitchen_auto_print.sql", "utf8"));

    sqlite.exec(readFileSync("migrations/0097_printer_reliability.sql", "utf8"));
    const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>;
    expect(tables.map((row) => row.name)).toEqual(expect.arrayContaining([
      "kitchen_print_stations", "kitchen_print_jobs", "kitchen_print_handoffs", "kitchen_print_sessions", "kitchen_print_disconnects", "kitchen_print_attempts",
    ]));
    const jobColumns = sqlite.prepare("PRAGMA table_info(kitchen_print_jobs)").all() as Array<{ name: string }>;
    expect(jobColumns.map((column) => column.name)).toEqual(expect.arrayContaining([
      "order_id", "ticket_json", "status", "claimed_lease_version", "error_message",
    ]));
  });
});
