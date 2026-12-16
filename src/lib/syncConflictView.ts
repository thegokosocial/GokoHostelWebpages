type Snapshot = Record<string, unknown>;

function snapshot(value: unknown): Snapshot | null {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length
    ? value as Snapshot : null;
}

// A sync row can contain identity documents, credentials or nested payloads.
// Only display scalar operational fields, never the serialized record.
const visibleFields = [
  "status", "paymentStatus", "isActive", "isAvailable", "quantity", "stockQuantity",
  "amount", "total", "syncSource", "syncUpdatedAt", "updatedAt", "deletedAt",
];

function preview(data: Snapshot | null, updatedAt: unknown) {
  const fields: Record<string, string> = {};
  if (typeof updatedAt === "string" && updatedAt) fields.updated = updatedAt;
  for (const key of visibleFields) {
    const value = data?.[key];
    if (typeof value === "string" || typeof value === "boolean" || typeof value === "number") {
      fields[key] = String(value).slice(0, 120);
    }
  }
  return fields;
}

export function syncConflictView(value: unknown) {
  const row = snapshot(value);
  const cloud = snapshot(row?.cloudData ?? row?.cloudValue);
  const pi = snapshot(row?.piData ?? row?.piValue);
  const table = row?.tableName ?? row?.table;
  const identifier = row?.syncId ?? row?.identifier;
  const id = typeof row?.id === "number" ? row.id : NaN;
  const valid = Number.isSafeInteger(id) && id > 0 && typeof table === "string" && !!table &&
    typeof identifier === "string" && !!identifier;
  const cloudValue = preview(cloud, row?.cloudUpdatedAt);
  const piValue = preview(pi, row?.piUpdatedAt);
  const supported = row?.conflictType === "update_update" || row?.conflictType === "update_delete";
  return {
    id, table: typeof table === "string" ? table : "Unknown table",
    identifier: typeof identifier === "string" ? identifier : "Unknown record",
    cloudValue, piValue,
    canResolve: Boolean(valid && supported && cloud && pi &&
      Object.keys(cloudValue).length && Object.keys(piValue).length),
  };
}
