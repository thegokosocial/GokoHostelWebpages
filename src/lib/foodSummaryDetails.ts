type Detail = { id: number; items: unknown[]; status: string };

// Tab rows already contain the items and modification flags. Never let a
// header-only history row overwrite one, even when a price is pending.
export async function completeFoodDetails<T extends Detail>(
  tab: T[],
  headers: T[],
  fetchMissing: (ids: number[]) => Promise<T[]>,
): Promise<T[]> {
  const details = new Map<number, T>();
  const invalid = () => new Error("Could not load order details");
  function add(order: T) {
    if (
      !Number.isSafeInteger(order.id) ||
      order.id <= 0 ||
      details.has(order.id) ||
      !Array.isArray(order.items) ||
      order.status === "cancelled"
    )
      throw invalid();
    details.set(order.id, order);
  }
  tab.forEach(add);
  const missing = new Set(headers.map((o) => o.id).filter((id) => !details.has(id)));
  if (missing.size) {
    const rows = await fetchMissing([...missing]);
    if (!Array.isArray(rows)) throw invalid();
    for (const row of rows) {
      if (!missing.delete(row.id)) throw invalid();
      add(row);
    }
  }
  if (missing.size || !details.size) throw invalid();
  return [...details.values()];
}
