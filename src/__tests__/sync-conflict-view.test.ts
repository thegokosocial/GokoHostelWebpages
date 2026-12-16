import { expect, it } from "vitest";
import { syncConflictView } from "@/lib/syncConflictView";

const row = {
  id: 12, conflictType: "update_update", tableName: "bookings", syncId: "sample",
  cloudData: JSON.stringify({ status: "confirmed", amount: 0, passwordHash: "private", contact: "private" }),
  piData: JSON.stringify({ status: "pending", isActive: false, extra: { nested: true } }),
};

it("maps serialized sync rows into scalar previews without guest details or secrets", () => {
  expect(syncConflictView(row)).toEqual({
    id: 12, table: "bookings", identifier: "sample", canResolve: true,
    cloudValue: { status: "confirmed", amount: "0" }, piValue: { status: "pending", isActive: "false" },
  });
});

it("handles parsed and legacy snapshots", () => {
  const conflict = syncConflictView({ id: "2", table: "beds", identifier: "example",
    cloudValue: { status: "available" }, piValue: { status: "occupied" } });
  expect(conflict.cloudValue.status).toBe("available");
  expect(conflict.piValue.status).toBe("occupied");
});

it("keeps ambiguous or invalid conflicts read-only", () => {
  for (const value of [null, undefined, "not json", "[]", "{}", "null", 3, [], {}]) {
    expect(syncConflictView({ ...row, cloudData: value }).canResolve).toBe(false);
    expect(syncConflictView(value).canResolve).toBe(false);
  }
  expect(syncConflictView({ ...row, id: [12] }).canResolve).toBe(false);
  expect(syncConflictView({ ...row, piData: { secret: "hidden" } }).canResolve).toBe(false);
  expect(syncConflictView({ ...row, conflictType: "unique_violation" }).canResolve).toBe(false);
});
