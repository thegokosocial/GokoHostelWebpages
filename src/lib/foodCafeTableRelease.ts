import { getDb } from "@/db";
import { addAuditEntry, getPendingPriceOrderIds, getSetting, updateFoodOrder } from "@/db/queries";
import { foodOrders } from "@/db/schema";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { foodDue } from "@/lib/foodPaymentBalance";
import {
  cafeTableSessionKey,
  canonicalCafeTableRoomInfo,
  isCafeTableRoomInfo,
  isCafeTableSessionReleased,
  releasedCafeTableSessionPhone,
} from "@/lib/foodWalkinIdentity";

export const AUTO_RELEASE_PAID_TABLES_SETTING = "food_auto_release_paid_tables";

/** Releases a fully-paid cafe-table session when the Food Settings switch is on. */
export async function autoReleasePaidCafeTables(orderIds: number[], actorName: string): Promise<number[]> {
  if ((await getSetting(AUTO_RELEASE_PAID_TABLES_SETTING)) !== "true" || !orderIds.length) return [];
  const db = getDb();
  const paidOrders = await db.select().from(foodOrders).where(inArray(foodOrders.id, orderIds));
  const candidates = new Map<string, { roomInfo: string; session: string }>();
  for (const order of paidOrders) {
    const roomInfo = canonicalCafeTableRoomInfo(order.roomInfo);
    const session = cafeTableSessionKey(order.guestPhone);
    if (roomInfo && isCafeTableRoomInfo(roomInfo) && session && !isCafeTableSessionReleased(order.guestPhone)) candidates.set(`${roomInfo}|${session}`, { roomInfo, session });
  }
  const released: number[] = [];
  for (const { roomInfo, session } of candidates.values()) {
    const tableOrders = await db.select().from(foodOrders).where(and(
      eq(foodOrders.guestType, "walkin"),
      sql`${foodOrders.status} != 'cancelled'`,
      sql`lower(${foodOrders.roomInfo}) = lower(${roomInfo})`,
    )).orderBy(desc(foodOrders.createdAt));
    const sessionOrders = tableOrders.filter((order) => cafeTableSessionKey(order.guestPhone) === session);
    if (!sessionOrders.length || sessionOrders.some((order) => foodDue(order) > 0)) continue;
    if ((await getPendingPriceOrderIds(sessionOrders.map((order) => order.id))).size) continue;
    const releasedPhone = releasedCafeTableSessionPhone(session);
    for (const order of sessionOrders) {
      if (!isCafeTableSessionReleased(order.guestPhone)) await updateFoodOrder(order.id, { guestPhone: releasedPhone });
    }
    await addAuditEntry({
      username: actorName,
      action: "food_table_auto_released",
      target: `table:${roomInfo}`,
      details: `Automatically released ${roomInfo} session ${session} after payment (${sessionOrders.length} order${sessionOrders.length === 1 ? "" : "s"})`,
    });
    released.push(...sessionOrders.map((order) => order.id));
  }
  return released;
}
