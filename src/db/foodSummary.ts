import { and, desc, eq, isNotNull, ne, or, sql } from "drizzle-orm";
import { getDb } from "./index";
import { foodOrders as orders, foodOrderItems as items } from "./schema";

// SQL counterpart of foodDue. Legacy NULL collections use payment_status.
// Keep the generated comparison test in sync with any payment changes.
export const foodDueSql = sql<number>`max(0, ${orders.total} -
  case when ${orders.amountPaid} is null then
    case when ${orders.paymentStatus} = 'paid' then ${orders.total} else 0 end
  else min(${orders.total}, max(0, max(0, ${orders.amountPaid}) -
    max(0, coalesce(${orders.amountRefunded}, 0)))) end -
  max(0, coalesce(${orders.writeOffAmount}, 0)))`;

// Build the pending ID set once per statement, independent of settled history size.
export const pendingFoodPrice = sql<number>`${orders.id} in (
  select ${items.orderId} from ${items}
  where ${items.pricingStatus} = 'pending' and ${items.status} != 'voided'
)`;
const openFoodOrder = and(ne(orders.status, "cancelled"), or(sql`${foodDueSql} > 0`, pendingFoodPrice));

// For a single drawer, probe the indexed item rows for this guest only.
// Explicitly qualify the outer id because the inner table also has an id.
export function getOpenGuestOrders(checkinId: number) {
  return getDb()
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.checkinId, checkinId),
        ne(orders.status, "cancelled"),
        or(
          sql`${foodDueSql} > 0`,
          sql`exists (
      select 1 from ${items}
      where ${items.orderId} = ${orders}.id and ${items.pricingStatus} = 'pending' and ${items.status} != 'voided'
    )`,
        ),
      ),
    )
    .orderBy(orders.createdAt);
}

export function getOpenFoodTabs() {
  return getDb()
    .select({
      id: orders.id,
      checkinId: orders.checkinId,
      createdAt: orders.createdAt,
      due: foodDueSql,
      total: orders.total,
      amountPaid: orders.amountPaid,
      amountRefunded: orders.amountRefunded,
      paymentStatus: orders.paymentStatus,
      hasPendingPrice: pendingFoodPrice,
    })
    .from(orders)
    .where(and(isNotNull(orders.checkinId), openFoodOrder));
}

export async function getWalkinSummary(includeHeldCafeTables: boolean) {
  const db = getDb();
  const walkin = eq(orders.guestType, "walkin");
  const [payable, tables] = await Promise.all([
    db
      .select({ order: orders, hasPendingPrice: pendingFoodPrice })
      .from(orders)
      .where(and(walkin, openFoodOrder))
      .orderBy(desc(orders.createdAt)),
    // A paid table can still be occupied. Leave session validation to the identity helper.
    includeHeldCafeTables
      ? db
          .select({
            id: orders.id,
            guestPhone: orders.guestPhone,
            guestName: orders.guestName,
            roomInfo: orders.roomInfo,
          })
          .from(orders)
          .where(and(walkin, ne(orders.status, "cancelled"), sql`instr(lower(${orders.roomInfo}), 'table') > 0`))
          .orderBy(desc(orders.createdAt))
      : [],
  ]);
  return { payable, tables };
}
