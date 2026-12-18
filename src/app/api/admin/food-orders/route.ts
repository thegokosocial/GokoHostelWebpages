import { NextRequest, NextResponse } from "next/server";
import {
  getActiveFoodOrders,
  getFoodOrderHistory,
  getFoodOrderById,
  getFoodOrderItems,
  getFoodOrderItemsBatch,
  getPendingPriceOrderIds,
  getOrderModifications,
  updateFoodOrderStatus,
  updateFoodOrder,
  createFoodOrder,
  getFoodOrderByIdempotencyKey,
  addFoodOrderItems,
  countFoodOrderItems,
  abandonIncompleteFoodOrder,
  addOrderModification,
  getNextOrderNumber,
  getMenuItemById,
  getMenuWithCategories,
  getGuestFoodTab,
  getGuestAllFoodOrders,
  getActiveCheckins,
  getRecentlyCheckedOutGuests,
  getAllBeds,
  addAuditEntry,
  getUserByUsername,
  getSetting,
  decrementStock,
  decrementStockIfAvailable,
  restoreStock,
  addStock,
  areAllOrderItemsInventory,
  updateFoodOrderItemQuantity,
  deleteFoodOrderItem,
  getMenuItemCategoryExemptions,
  getAuditRetentionCutoff,
  createFoodBillShareToken,
  getFoodOrdersByCheckinIds,
  getFoodOrderHistoryByIds,
  getFoodOrdersByIds,
} from "@/db/queries";
import { parseFoodCheckoutGraceDays, foodTaxPercent } from "@/lib/foodLookup";
import { normalizePhone, phonesMatch } from "@/lib/phoneUtils";
import { authenticateUser } from "@/lib/auth";
import { actionAllowed, permissionDeniedPayload, type ActionPerm } from "@/lib/actionPermissions";
import { getDb } from "@/db";
import { getOpenFoodTabs, getWalkinSummary, pendingFoodPrice } from "@/db/foodSummary";
import { settings, auditLog, cashPaymentEvents, foodOrders, foodOrderItems, foodOrderEditBatches, foodPaymentEvents, menuItems, checkins, guestReceipts, orderModifications, revenueWriteoffs } from "@/db/schema";
import { eq, and, sql, desc, inArray, like, or, gte, lte } from "drizzle-orm";
import { createGuestReceipt, latestReceiptAccount, receiptBusinessDate, resolveReceiptAccount } from "@/lib/guestReceipts";
import { collectInBatches } from "@/lib/dbBatch";
import { syncInsert, syncUpdate } from "@/db/syncMeta";
import { allocateFoodPayment, type FoodPaymentMethod } from "@/lib/foodPaymentAllocation";
import { dispatchPush, notificationFoodBody } from "@/lib/pushNotify";
import { auditDateBounds } from "@/lib/auditRetention";
import { dbRead } from "@/lib/dbRetry";
import { billShareExpiresAt, generateBillShareToken, publicBillShareUrl } from "@/lib/billShare";
import { paidRangeBounds, paidRangeError } from "@/lib/foodPaidRange";
import { foodAmountPaid, foodDue, foodPaymentState, isFoodDiscountRemovable } from "@/lib/foodPaymentBalance";
import { enqueueKitchenTicket } from "@/lib/kitchenAutoPrint";
import {
  buildOpenCafeTableOccupancy,
  cafeTableDisplayLabel,
  cafeTableNumber,
  cafeTableSessionKey,
  canonicalCafeTableRoomInfo,
  isCafeTableRoomInfo,
  isCafeTableSessionReleased,
  latestWalkinOrder,
  normalizeWalkinGuestName,
  releasedCafeTableSessionPhone,
  walkinOrderGroupKey,
} from "@/lib/foodWalkinIdentity";
import { assertCashDateOpen, assertCashPaymentCorrectionOpen, recordCashPaymentCorrection, recordCashPaymentEvent } from "@/lib/cashPaymentJournal";
import { isUniqueConstraintError, parseCreateIdempotencyKey } from "@/lib/createIdempotency";
import {
  FOOD_ORDER_CREATE_FAILED_MESSAGE,
  foodOrderTotalsMatch,
  isIncompleteFoodOrder,
} from "@/lib/foodOrderCreate";
import { autoReleasePaidCafeTables } from "@/lib/foodCafeTableRelease";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { password, action, username, ...rest } = body;

    const auth = await authenticateUser(password, username);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { role, displayName, permissions } = auth;
    const actorName = username || displayName;

    const ACTION_PERMISSIONS: Record<string, ActionPerm> = {
      listOrders: ["canViewFoodOrders", "canMarkPaid"], getOrderDetails: ["canViewFoodOrders", "canViewFoodTabs", "canMarkPaid"],
      getOrderModifications: "canViewFoodOrders", getActiveGuests: "canViewFoodOrders",
      getGuestsWithTabs: ["canViewFoodTabs", "canViewFoodOrders", "canMarkPaid", "canGenerateFoodBills"], getGuestTab: ["canViewFoodTabs", "canViewFoodOrders", "canMarkPaid", "canGenerateFoodBills"],
      getGuestAllOrders: ["canViewFoodTabs", "canViewFoodOrders", "canMarkPaid"], getWalkinOrders: ["canViewFoodOrders", "canMarkPaid"],
      getCombinedBillOptions: ["canGenerateFoodBills", "canViewFoodOrders"],
      getCombinedBill: ["canGenerateFoodBills", "canViewFoodOrders"], getMenu: ["canViewFoodOrders", "canMarkPaid", "canGenerateFoodBills"],
      createBillShareLink: ["canGenerateFoodBills", "canMarkPaid", "canViewFoodOrders"],
      createCombinedBillShareLink: ["canGenerateFoodBills", "canMarkPaid", "canViewFoodOrders"],
      placeOrderForGuest: "canPlaceOrders",
      releaseCafeTable: "canPlaceOrders",
      cancelUnpaidOrder: "canVoidFoodOrders",
      voidItem: "canVoidFoodOrders",
      updateOrderStatus: ["canEditFoodOrders", "canPlaceOrders"],
      updateItemQuantity: "canEditFoodOrders",
      setFoodOrderItemPrice: "canEditFoodOrders",
      saveOrderEdits: "canEditFoodOrders",
      reassignOrder: "canEditFoodOrders",
      markOrderPaid: "canMarkPaid", updatePaymentDetails: "canMarkPaid",
      applyDiscount: ["canApplyFoodDiscounts", "canMarkPaid"], removeDiscount: ["canApplyFoodDiscounts", "canMarkPaid"],
      writeOffRevenue: "admin_only",
    };

    const gate = actionAllowed(role, permissions, ACTION_PERMISSIONS[action]);
    if (gate === "admin_required") {
      return NextResponse.json({ error: "Admin access required" }, { status: 403 });
    }
    if (gate === "forbidden") {
      return NextResponse.json(permissionDeniedPayload(ACTION_PERMISSIONS[action]), { status: 403 });
    }

    async function getModCountMap(orderIds?: number[]) {
      if (orderIds && orderIds.length === 0) return new Map<number, number>();
      const db = getDb();
      const q = db.select({
        orderId: orderModifications.orderId,
        count: sql<number>`COUNT(*)`,
      }).from(orderModifications);
      const modCounts = orderIds
        ? await collectInBatches(orderIds, async (batch) => q.where(inArray(orderModifications.orderId, batch)).groupBy(orderModifications.orderId))
        : await q.groupBy(orderModifications.orderId);
      return new Map(modCounts.map((r) => [r.orderId, r.count]));
    }

    /** Dynamic QR = Static for ops: retire open unpaid QR before mutators; 409 only on capture race. */
    async function releaseFoodQrOrConflict(orderIds: number[]): Promise<
      | { ok: true; releasedAttemptIds: string[] }
      | { ok: false; response: NextResponse }
    > {
      const { releaseFoodQrForDeskPayment, FoodQrError } = await import("@/lib/foodQrPayment");
      try {
        const { releasedAttemptIds } = await releaseFoodQrForDeskPayment(orderIds);
        return { ok: true, releasedAttemptIds };
      } catch (error) {
        if (error instanceof FoodQrError) {
          return { ok: false, response: NextResponse.json({ error: error.message }, { status: error.status }) };
        }
        throw error;
      }
    }

    function paymentForEditedTotal(order: Awaited<ReturnType<typeof getFoodOrderById>> | null, total: number) {
      if (!order) return {};
      const paid = foodAmountPaid(order);
      if (paid > total) {
        return { overpayment: paid - total, error: `Order total is ₹${(total / 100).toFixed(0)}, but ₹${(paid / 100).toFixed(0)} has already been paid. Choose a correction or refund before saving this reduction.` };
      }
      const state = foodPaymentState(total, paid, order.paymentStatus === "on_tab");
      return {
        // amountPaid is gross collected money. Refunds are tracked separately;
        // foodAmountPaid() exposes the net balance used by bills and due checks.
        amountPaid: Math.max(0, Number(order.amountPaid ?? (order.paymentStatus === "paid" ? order.total : 0)) || 0),
        amountRefunded: Math.max(0, Number((order as any).amountRefunded) || 0),
        paymentStatus: state.paymentStatus,
        paymentMethod: order.paymentMethod,
        paidBy: state.amountPaid > 0 ? order.paidBy : "",
        cashReceived: state.amountPaid > 0 ? order.cashReceived || 0 : 0,
        changeGiven: state.amountPaid > 0 ? order.changeGiven || 0 : 0,
      };
    }

    switch (action) {
      case "listOrders": {
        const { status, paymentStatus, dateFrom, dateTo, guestType, phone, search, auditHistory, limit: rawLimit, offset: rawOffset, includeItems, includeModifications } = rest;
        const limitNum = Math.min(Number(rawLimit) || 50, 200);
        const requestedOffset = Number(rawOffset);
        const offsetNum = Number.isFinite(requestedOffset) ? Math.max(0, Math.floor(requestedOffset)) : 0;
        const withItems = includeItems !== false;
        const withModifications = includeModifications !== false;

        const db = getDb();

        const paidSummary = rest.paidSummary === true;
        if (paidSummary && (status !== "all_history" || paymentStatus !== "paid" || auditHistory || paidRangeError({ dateFrom, dateTo }))) {
          return NextResponse.json({ error: "Invalid paid order range" }, { status: 400 });
        }
        if (status === "active" || (!auditHistory && !status && !dateFrom)) {
          const orders = await dbRead(() => getActiveFoodOrders());
          const orderIds = orders.map((o) => o.id);
          const [itemsMap, modCountMap] = await Promise.all([
            withItems ? getFoodOrderItemsBatch(orderIds) : Promise.resolve(new Map()),
            withModifications ? getModCountMap(orderIds) : Promise.resolve(new Map<number, number>()),
          ]);
          const withItemsRows = orders.map((o) => ({
            ...o,
            hasModifications: (modCountMap.get(o.id) || 0) > 0,
            items: withItems ? (itemsMap.get(o.id) || []) : [],
          }));
          return NextResponse.json({ role, orders: withItemsRows });
        }

        const conditions: any[] = [];
        if (status && status !== "all_history") conditions.push(eq(foodOrders.status, status));
        if (paymentStatus) conditions.push(eq(foodOrders.paymentStatus, paymentStatus));
        if (guestType) conditions.push(eq(foodOrders.guestType, guestType));
        if (paidSummary) {
          const { start, end } = paidRangeBounds({ dateFrom, dateTo });
          conditions.push(sql`${foodOrders.createdAt} >= ${start} AND ${foodOrders.createdAt} < ${end}`,
            sql`${foodOrders.status} != 'cancelled' AND NOT (${pendingFoodPrice})`);
        } else {
          if (dateFrom) conditions.push(sql`${foodOrders.createdAt} >= ${dateFrom}`);
          if (dateTo) conditions.push(sql`${foodOrders.createdAt} <= ${dateTo + "T23:59:59"}`);
        }
        if (phone) conditions.push(sql`${foodOrders.guestPhone} LIKE ${"%" + phone + "%"}`);
        if (search) {
          const pattern = `%${String(search).trim()}%`;
          conditions.push(or(
            like(foodOrders.orderNumber, pattern),
            like(foodOrders.guestName, pattern),
            like(foodOrders.guestPhone, pattern),
            like(foodOrders.roomInfo, pattern),
          ));
        }
        if (auditHistory) {
          const bounds = auditDateBounds(await getAuditRetentionCutoff(), dateFrom, dateTo);
          conditions.push(gte(foodOrders.createdAt, bounds.start));
          if (bounds.end) conditions.push(lte(foodOrders.createdAt, bounds.end));
        }

        const orders = await dbRead(() => {
          const query = conditions.length > 0
            ? db.select().from(foodOrders).where(and(...conditions))
            : db.select().from(foodOrders);
          const ordered = query.orderBy(desc(foodOrders.createdAt), desc(foodOrders.id)).limit(limitNum);
          return offsetNum > 0 ? ordered.offset(offsetNum) : ordered;
        });

        const orderIds = orders.map((o) => o.id);
        const [itemsMap, modCountMap] = await Promise.all([
          withItems ? getFoodOrderItemsBatch(orderIds) : Promise.resolve(new Map()),
          withModifications ? getModCountMap(orderIds) : Promise.resolve(new Map<number, number>()),
        ]);
        const withItemsRows = orders.map((o) => ({
          ...o,
          hasModifications: (modCountMap.get(o.id) || 0) > 0,
          items: withItems ? (itemsMap.get(o.id) || []) : [],
        }));
        return NextResponse.json({ role, orders: withItemsRows });
      }

      case "getOrderDetails": {
        const singleOrderId = rest.orderId;
        const requestedIds: unknown[] = Array.isArray(rest.orderIds) ? rest.orderIds : singleOrderId ? [singleOrderId] : [];
        if (requestedIds.length === 0 || requestedIds.some((id) => !Number.isInteger(id) || (id as number) <= 0)) {
          return NextResponse.json({ error: "orderId or orderIds required" }, { status: 400 });
        }
        const orderIds = [...new Set(requestedIds as number[])];
        const orders = orderIds.length === 1
          ? [await getFoodOrderById(orderIds[0])]
          : await getFoodOrderHistoryByIds(orderIds);
        if (orders.some((order) => !order) || orders.length !== orderIds.length) {
          return NextResponse.json({ error: "Order not found" }, { status: 404 });
        }
        const itemsMap = await getFoodOrderItemsBatch(orderIds);
        const modCounts = await getModCountMap(orderIds);
        const detailedOrders = orderIds.map((id) => {
          const order = orders.find((row) => row!.id === id)!;
          return { ...order, items: itemsMap.get(id) || [], hasModifications: (modCounts.get(id) || 0) > 0 };
        });
        if (singleOrderId && !Array.isArray(rest.orderIds)) {
          const modifications = await getOrderModifications(singleOrderId);
          return NextResponse.json({ role, order: detailedOrders[0], items: detailedOrders[0].items, modifications });
        }
        return NextResponse.json({ role, orders: detailedOrders });
      }

      case "updateOrderStatus": {
        const { orderId, status, cancelledReason } = rest;
        if (!orderId || !status) return NextResponse.json({ error: "orderId and status required" }, { status: 400 });
        const validStatuses = ["pending_approval", "placed", "preparing", "ready", "served", "cancelled"];
        if (!validStatuses.includes(status)) return NextResponse.json({ error: "Invalid status" }, { status: 400 });

        const prevOrder = await getFoodOrderById(orderId);

        let finalStatus = status;
        if (status === "placed" && prevOrder?.status === "pending_approval") {
          const allInventory = await areAllOrderItemsInventory(orderId);
          if (allInventory) finalStatus = "ready";
        }

        await updateFoodOrderStatus(orderId, finalStatus, cancelledReason);

        if (finalStatus === "cancelled") {
          await restoreStock(orderId);
        }

        if (prevOrder?.status === "pending_approval" && (status === "placed" || status === "cancelled")) {
          await addOrderModification({
            orderId,
            action: status === "placed" ? "order_approved" : "order_rejected",
            oldValue: "pending_approval",
            newValue: finalStatus,
            reason: status === "cancelled" ? (cancelledReason || "Rejected by staff") : "",
            modifiedBy: actorName,
          });
        }

        await addAuditEntry({
          username: actorName,
          action: "food_order_status",
          target: `order:${orderId}`,
          details: `Status → ${finalStatus}${finalStatus !== status ? " (inventory auto-skip)" : ""}${cancelledReason ? ` (${cancelledReason})` : ""}`,
        });
        return NextResponse.json({ success: true, role });
      }

      case "cancelUnpaidOrder": {
        const { orderId, cancelledReason } = rest;
        if (!Number.isInteger(orderId)) return NextResponse.json({ error: "orderId required" }, { status: 400 });
        const currentOrder = await getFoodOrderById(orderId);
        if (!currentOrder) return NextResponse.json({ error: "Order not found" }, { status: 404 });
        if (currentOrder.status === "cancelled") return NextResponse.json({ error: "Order is already cancelled" }, { status: 409 });
        if (foodAmountPaid(currentOrder) > 0) return NextResponse.json({ error: "Paid or partially paid orders cannot be cancelled" }, { status: 409 });
        {
          const qrRelease = await releaseFoodQrOrConflict([orderId]);
          if (!qrRelease.ok) return qrRelease.response;
        }

        await updateFoodOrderStatus(orderId, "cancelled", cancelledReason || "Cancelled by admin");
        await restoreStock(orderId);
        await addOrderModification({
          orderId,
          action: "order_cancelled",
          oldValue: currentOrder.status,
          newValue: "cancelled",
          reason: cancelledReason || "Cancelled by admin",
          modifiedBy: actorName,
        });
        await addAuditEntry({
          username: actorName,
          action: "food_order_status",
          target: `order:${orderId}`,
          details: `Unpaid order cancelled${cancelledReason ? ` (${cancelledReason})` : ""}`,
        });
        return NextResponse.json({ success: true, role });
      }

      case "placeOrderForGuest": {
        const quickSale = rest.quickSale === true;
        const { guestType: requestedGuestType, checkinId: requestedCheckinId, guestName: requestedGuestName, guestPhone: requestedGuestPhone, roomInfo: requestedRoomInfo, items, specialInstructions: requestedSpecialInstructions, idempotencyKey: rawIdempotencyKey } = rest;
        if ((!quickSale && !requestedGuestName) || !items || !Array.isArray(items) || items.length === 0) {
          return NextResponse.json({ error: "guestName and items required" }, { status: 400 });
        }
        if (quickSale && actionAllowed(role, permissions, "canMarkPaid") !== "allowed") {
          return NextResponse.json(permissionDeniedPayload("canMarkPaid"), { status: 403 });
        }
        const guestType = quickSale ? "walkin" : requestedGuestType;
        const checkinId = quickSale ? undefined : requestedCheckinId;
        const guestName = quickSale ? "Quick sale" : requestedGuestName;
        const guestPhone = quickSale ? "" : requestedGuestPhone;
        const roomInfo = quickSale ? "" : requestedRoomInfo;
        const specialInstructions = quickSale ? "" : requestedSpecialInstructions;
        const parsedKey = parseCreateIdempotencyKey(rawIdempotencyKey);
        if ("error" in parsedKey) {
          return NextResponse.json({ error: parsedKey.error }, { status: 400 });
        }
        const idempotencyKey = parsedKey.key;
        const isTableOrder = isCafeTableRoomInfo(roomInfo);
        if (!quickSale && guestType === "walkin" && !guestPhone?.trim() && !isTableOrder) {
          return NextResponse.json({ error: "Phone number is required for walk-in orders" }, { status: 400 });
        }

        const validatedItems: Array<{ menuItemId: number; itemName: string; itemPrice: number; quantity: number; lineTotal: number; trackInventory: boolean; pricingStatus: string; notes: string }> = [];
        for (const item of items) {
          const menuItem = await getMenuItemById(item.menuItemId);
          if (!menuItem) return NextResponse.json({ error: `Menu item #${item.menuItemId} not found` }, { status: 400 });
          if (menuItem.price <= 0 && menuItem.priceOnRequest !== 1) return NextResponse.json({ error: `"${menuItem.name}" has invalid price` }, { status: 400 });
          if (quickSale && menuItem.priceOnRequest === 1) return NextResponse.json({ error: `"${menuItem.name}" needs a final price and cannot be quick-sold` }, { status: 400 });
          if (quickSale && (!Number.isSafeInteger(item.quantity) || item.quantity <= 0)) {
            return NextResponse.json({ error: "Quantity must be a positive whole number" }, { status: 400 });
          }
          const qty = item.quantity || 1;
          // Tracked stock may go negative on staff place; guest order API still gates.
          validatedItems.push({
            menuItemId: menuItem.id,
            itemName: menuItem.name,
            itemPrice: menuItem.priceOnRequest === 1 ? 0 : menuItem.price,
            quantity: qty,
            lineTotal: menuItem.priceOnRequest === 1 ? 0 : menuItem.price * qty,
            trackInventory: !!menuItem.trackInventory,
            pricingStatus: menuItem.priceOnRequest === 1 ? "pending" : "fixed",
            notes: typeof item.notes === "string" ? item.notes.trim().slice(0, 500) : "",
          });
        }

        const newItemsSubtotal = validatedItems.reduce((sum, i) => sum + i.lineTotal, 0);
        const taxRate = foodTaxPercent(await getSetting("food_tax_rate"));
        const subtotal = newItemsSubtotal;
        const tax = Math.round((subtotal * taxRate) / 100);
        const total = subtotal + tax;

        let resolvedPhone: string;
        let resolvedGuestName = guestName;
        let resolvedRoomInfo = roomInfo || "";
        if (isTableOrder) {
          // Do not 10-digit-slice table sessions. Continue unreleased hold (paid or due);
          // free table always mints a new session so it cannot merge with a released visit.
          resolvedRoomInfo = canonicalCafeTableRoomInfo(roomInfo) || resolvedRoomInfo;
          const db = getDb();
          const tableOrders = await db
            .select()
            .from(foodOrders)
            .where(and(
              eq(foodOrders.guestType, "walkin"),
              sql`${foodOrders.status} != 'cancelled'`,
              sql`lower(${foodOrders.roomInfo}) = lower(${resolvedRoomInfo})`,
            ))
            .orderBy(desc(foodOrders.createdAt));
          const tableNum = cafeTableNumber(resolvedRoomInfo);
          const open = tableNum != null
            ? buildOpenCafeTableOccupancy(tableOrders).get(tableNum)
            : undefined;
          if (open) {
            resolvedPhone = open.sessionPhone;
            if (!String(guestName || "").trim() || /^Table\s+\d+$/i.test(String(guestName).trim())) {
              resolvedGuestName = open.guestName;
            }
          } else {
            resolvedPhone = `${Date.now()}`;
          }
        } else {
          resolvedPhone = normalizePhone(guestPhone || "");
        }

        async function finalizePlacedOrder(orderRow: { id: number; orderNumber: string; total: number }, opts?: { healed?: boolean; duplicate?: boolean }) {
          for (const v of validatedItems) {
            await decrementStock(v.menuItemId, v.quantity);
          }
          if (!quickSale && validatedItems.length > 0 && validatedItems.every((v) => v.trackInventory)) {
            await updateFoodOrderStatus(orderRow.id, "ready");
          }
          if (!quickSale) await enqueueKitchenTicket(orderRow.id).catch((error) => console.error("Kitchen ticket enqueue failed:", error));
          await addAuditEntry({
            username: actorName,
            action: "food_order_placed",
            target: `order:${orderRow.id}`,
            details: `Placed for ${resolvedGuestName} (${guestType}), total ₹${(total / 100).toFixed(0)}${opts?.healed ? " (healed incomplete create)" : ""}`,
          });
          if (!quickSale) {
            await dispatchPush({
              notificationType: "food.new_order",
              title: "New Food Order",
              body: notificationFoodBody(resolvedGuestName, validatedItems, resolvedRoomInfo, total),
              url: "/admin?section=foodOrders",
              eventId: `admin-food-order-${orderRow.id}`,
            });
          }
          return NextResponse.json({
            success: true,
            role,
            orderId: orderRow.id,
            orderNumber: orderRow.orderNumber,
            total: orderRow.total,
            ...(opts?.duplicate ? { duplicate: true } : {}),
            ...(opts?.healed ? { healed: true } : {}),
          });
        }

        async function resolveExistingCreate(existing: NonNullable<Awaited<ReturnType<typeof getFoodOrderByIdempotencyKey>>>) {
          const itemCount = await countFoodOrderItems(existing.id);
          if (!isIncompleteFoodOrder(existing, itemCount)) {
            return NextResponse.json({
              success: true,
              role,
              orderId: existing.id,
              orderNumber: existing.orderNumber,
              total: existing.total,
              duplicate: true,
            });
          }
          if (!foodOrderTotalsMatch(existing, validatedItems, tax)) {
            if (foodAmountPaid(existing) === 0) {
              await abandonIncompleteFoodOrder(existing.id, actorName, "Incomplete create: totals do not match retry cart");
            }
            return NextResponse.json({
              error: "Incomplete order could not be repaired. Cancel it and place again.",
              code: "incomplete_food_order",
              orderId: existing.id,
              orderNumber: existing.orderNumber,
            }, { status: 409 });
          }
          try {
            await addFoodOrderItems(validatedItems.map((v) => ({
              orderId: existing.id, menuItemId: v.menuItemId, itemName: v.itemName, itemPrice: v.itemPrice,
              quantity: v.quantity, lineTotal: v.lineTotal, pricingStatus: v.pricingStatus, notes: v.notes,
            })));
          } catch (err) {
            await abandonIncompleteFoodOrder(existing.id, actorName);
            throw err;
          }
          return finalizePlacedOrder(existing, { healed: true });
        }

        const existingOrder = await getFoodOrderByIdempotencyKey(idempotencyKey);
        if (existingOrder) return resolveExistingCreate(existingOrder);

        let orderNumber = await getNextOrderNumber();
        let order: any;
        const orderFields = {
          guestType: guestType || "walkin",
          checkinId: checkinId || undefined,
          guestName: resolvedGuestName,
          guestPhone: resolvedPhone,
          roomInfo: resolvedRoomInfo,
          specialInstructions: specialInstructions || "",
          subtotal,
          tax,
          total,
          status: quickSale ? "served" : "placed",
          paymentStatus: guestType === "hostel" && checkinId ? "on_tab" : "pending",
          createdBy: actorName,
          idempotencyKey,
        } as const;
        try {
          const result = await createFoodOrder({ orderNumber, ...orderFields });
          order = result[0];
        } catch (err: unknown) {
          if (!isUniqueConstraintError(err)) throw err;
          const raced = await getFoodOrderByIdempotencyKey(idempotencyKey);
          if (raced) return resolveExistingCreate(raced);
          orderNumber = await getNextOrderNumber();
          const result = await createFoodOrder({ orderNumber, ...orderFields });
          order = result[0];
        }

        try {
          await addFoodOrderItems(validatedItems.map((v) => ({
            orderId: order.id, menuItemId: v.menuItemId, itemName: v.itemName, itemPrice: v.itemPrice,
            quantity: v.quantity, lineTotal: v.lineTotal, pricingStatus: v.pricingStatus, notes: v.notes,
          })));
        } catch (err) {
          await abandonIncompleteFoodOrder(order.id, actorName);
          return NextResponse.json({ error: FOOD_ORDER_CREATE_FAILED_MESSAGE }, { status: 500 });
        }

        return finalizePlacedOrder(order);
      }

      case "getGuestTab": {
        const { checkinId } = rest;
        if (!checkinId) return NextResponse.json({ error: "checkinId required" }, { status: 400 });
        const orders = await getGuestFoodTab(checkinId);
        const orderIds = orders.map((o) => o.id);
        const [itemsMap, modCountMap] = await Promise.all([
          getFoodOrderItemsBatch(orderIds),
          getModCountMap(orderIds),
        ]);
        const withItems = orders.map((o) => ({
          ...o,
          items: itemsMap.get(o.id) || [],
          hasModifications: (modCountMap.get(o.id) || 0) > 0,
        }));
        const tabTotal = orders.reduce((sum, order) => sum + foodDue(order), 0);
        return NextResponse.json({ role, orders: withItems, tabTotal });
      }

      case "markOrderPaid": {
        const { orderIds, paymentMethod, cashReceived, changeGiven, onlineAccountId, receiptId } = rest;
        if (!Array.isArray(orderIds) || orderIds.length === 0 || orderIds.some((id: unknown) => !Number.isInteger(id))) {
          return NextResponse.json({ error: "orderIds required" }, { status: 400 });
        }
        if (!paymentMethod || !["cash", "online", "split"].includes(paymentMethod)) return NextResponse.json({ error: "paymentMethod required" }, { status: 400 });
        if (new Set(orderIds).size !== orderIds.length) return NextResponse.json({ error: "Duplicate orderIds are not allowed" }, { status: 400 });

        const method = paymentMethod as FoodPaymentMethod;
        const tenderCash = cashReceived == null ? 0 : Number(cashReceived);
        const tenderChange = changeGiven == null ? 0 : Number(changeGiven);
        if (!Number.isSafeInteger(tenderCash) || !Number.isSafeInteger(tenderChange) || tenderCash < 0 || tenderChange < 0) {
          return NextResponse.json({ error: "Cash and change must be non-negative integer amounts in paise" }, { status: 400 });
        }
        const orders = await Promise.all(orderIds.map((id: number) => getFoodOrderById(id)));
        if (orders.some((order) => !order)) return NextResponse.json({ error: "Order not found" }, { status: 404 });
        const existingOrders = orders.filter((order): order is NonNullable<typeof order> => !!order);
        if (existingOrders.some((order) => order.status === "cancelled" || foodDue(order) <= 0)) {
          return NextResponse.json({ error: "Every selected order must have an outstanding balance" }, { status: 409 });
        }
        // Desk pay supersedes open Razorpay bill QRs (close + release). Abort if already captured.
        const deskQr = await releaseFoodQrOrConflict(orderIds);
        if (!deskQr.ok) return deskQr.response;
        const releasedFoodQrAttemptIds = deskQr.releasedAttemptIds;
        const itemsByOrder = await getFoodOrderItemsBatch(orderIds);
        if (existingOrders.some((order) => (itemsByOrder.get(order.id) || []).some((item) => item.status !== "voided" && item.pricingStatus === "pending"))) {
          return NextResponse.json({ error: "Set final prices before recording payment" }, { status: 400 });
        }
        const payableOrders = existingOrders.map((order) => ({ id: order.id, total: foodDue(order) }));
        const combinedTotal = payableOrders.reduce((sum, order) => sum + order.total, 0);
        if (method === "cash" && (tenderCash < combinedTotal || tenderChange !== tenderCash - combinedTotal)) {
          return NextResponse.json({ error: "Cash received and change do not match the combined total" }, { status: 400 });
        }
        if (method === "online" && (tenderCash !== 0 || tenderChange !== 0)) {
          return NextResponse.json({ error: "Online payment cannot include cash tender" }, { status: 400 });
        }
        if (method === "split" && (tenderCash <= 0 || tenderCash >= combinedTotal || tenderChange !== 0)) {
          return NextResponse.json({ error: "Split payment must contain both cash and online amounts" }, { status: 400 });
        }
        const allocations = allocateFoodPayment(payableOrders, method, tenderCash, tenderChange);
        const operationId = String(receiptId || crypto.randomUUID());
        const businessDate = receiptBusinessDate();
        if (allocations.some((allocation) => allocation.total - allocation.onlineAmount > 0)) await assertCashDateOpen(businessDate);
        const now = new Date().toISOString();
        const firstReference = existingOrders[0].orderNumber;
        const referenceSnapshot = existingOrders.length > 1 ? `${firstReference} + ${existingOrders.length - 1} more` : firstReference;
        const guestNames = new Set(existingOrders.map((order) => order.guestName || "guest"));
        const guestNameSnapshot = guestNames.size === 1 ? [...guestNames][0] : "Combined bill";
        // After closing a dynamic QR, never silently fall back to food_online_receipt_account_id
        // (guest may have paid reception PhonePe / another bank).
        if (releasedFoodQrAttemptIds.length > 0 && allocations.some((a) => a.onlineAmount > 0)) {
          const explicitAccountId = Number(onlineAccountId);
          if (!Number.isInteger(explicitAccountId) || explicitAccountId <= 0) {
            return NextResponse.json({
              error: "Select Received-in — an open Razorpay bill QR was closed for this payment",
            }, { status: 400 });
          }
        }
        const accountId = allocations.some((allocation) => allocation.onlineAmount > 0)
          ? await resolveReceiptAccount("food", onlineAccountId)
          : undefined;
        const db = getDb() as any;
        const assertCurrentOrders = async (client: any) => {
          const currentRows = await collectInBatches(orderIds, (batch) => client.select().from(foodOrders).where(inArray(foodOrders.id, batch)));
          if (currentRows.length !== orderIds.length || currentRows.some((order: any) => order.status === "cancelled" || foodDue(order) <= 0)) {
            throw Object.assign(new Error("A selected order changed before payment was recorded"), { status: 409 });
          }
        };
        const buildPaymentWrites = (client: any) => {
          const writes: any[] = [];
          for (const allocation of allocations) {
            const order = existingOrders.find((candidate) => candidate.id === allocation.orderId)!;
            const previousPaid = foodAmountPaid(order);
            const previousCash = order.paymentMethod === "cash" ? previousPaid
              : order.paymentMethod === "split" ? Math.min(previousPaid, Number(order.cashReceived) || 0) : 0;
            const combinedCash = previousCash + allocation.total - allocation.onlineAmount;
            const combinedPaid = previousPaid + allocation.total;
            const combinedMethod = previousPaid === 0 ? allocation.paymentMethod
              : combinedCash === 0 ? "online" : combinedCash === combinedPaid ? "cash" : "split";
            const combinedChange = combinedMethod === "cash" ? (Number(order.changeGiven) || 0) + allocation.changeGiven : 0;
            writes.push(client.update(foodOrders).set(syncUpdate({
              amountPaid: sql`CASE WHEN ${foodOrders.total} = ${order.total}
                AND ${foodOrders.amountPaid} = ${Number(order.amountPaid) || 0}
                AND ${foodOrders.amountRefunded} = ${Number(order.amountRefunded) || 0}
                AND ${foodOrders.status} != 'cancelled'
                THEN ${Math.max(0, Number(order.amountPaid) || 0) + allocation.total} ELSE NULL END`,
              paymentStatus: foodPaymentState(order.total, foodAmountPaid(order) + allocation.total, order.paymentStatus === "on_tab").paymentStatus,
              paymentMethod: combinedMethod,
              paidBy: actorName,
              cashReceived: combinedCash + combinedChange,
              changeGiven: combinedChange,
              updatedAt: now,
            })).where(eq(foodOrders.id, allocation.orderId)));
            if (allocation.onlineAmount > 0) {
              writes.push(client.insert(guestReceipts).values(syncInsert({
                receiptId: `${operationId}:food:${allocation.orderId}`,
                operationId,
                sourceType: "food_order",
                sourceId: allocation.orderId,
                kind: "food",
                accountId,
                amount: allocation.onlineAmount,
                businessDate,
                notes: `Food order ${order.orderNumber}`,
                createdBy: actorName,
                createdAt: now,
              })));
            }
            const cashAmount = allocation.total - allocation.onlineAmount;
            if (cashAmount > 0) {
              writes.push(client.insert(cashPaymentEvents).values(syncInsert({
                eventId: `${operationId}:cash:food:${allocation.orderId}`,
                operationId, sourceType: "food_order", sourceId: allocation.orderId,
                eventType: "collection", amountPaise: cashAmount, businessDate,
                guestNameSnapshot, referenceSnapshot, actor: actorName,
                note: `Food payment ${referenceSnapshot}`, createdAt: now,
              })));
            }
          }
          writes.push(client.insert(auditLog).values({
            timestamp: now,
            username: actorName,
            action: "food_order_paid",
            target: `orders:${orderIds.join(",")}`,
            details: `Marked paid via ${method}${tenderCash ? `, cash received ₹${(tenderCash / 100).toFixed(0)}` : ""}${tenderChange ? `, change ₹${(tenderChange / 100).toFixed(0)}` : ""}`,
          }));
          return writes;
        };

        // D1 is auto-commit and exposes atomic multi-statement writes through
        // batch(). Keep the explicit transaction fallback for the Pi SQLite runtime.
        if (typeof db.batch === "function") {
          await assertCurrentOrders(db);
          await db.batch(buildPaymentWrites(db));
        } else {
          await assertCurrentOrders(db);
          db.transaction((tx: any) => {
            for (const write of buildPaymentWrites(tx)) write.run();
          });
        }
        try {
          await autoReleasePaidCafeTables(orderIds, actorName);
        } catch (error) {
          // Payment is already committed; preserve the manual Release Table fallback.
          console.error("Could not automatically release paid cafe table:", error);
        }
        return NextResponse.json({ success: true, role });
      }

      case "saveOrderEdits": {
        const { orderId, changes, operationId, refund } = rest;
        if (!Number.isInteger(orderId) || orderId <= 0) {
          return NextResponse.json({ error: "orderId required" }, { status: 400 });
        }
        if (!Array.isArray(changes) || changes.length === 0) {
          return NextResponse.json({ error: "At least one edit is required" }, { status: 400 });
        }
        if (typeof operationId !== "string" || operationId.length < 8 || operationId.length > 180) {
          return NextResponse.json({ error: "A valid edit operation ID is required" }, { status: 400 });
        }

        const db = getDb();
        const requestedJson = JSON.stringify({ orderId, changes, refund: refund || null });
        const initialOrder = await getFoodOrderById(orderId);
        if (!initialOrder) return NextResponse.json({ error: "Order not found" }, { status: 404 });
        if (initialOrder.status === "cancelled") return NextResponse.json({ error: "This order cannot be edited" }, { status: 400 });
        {
          const qrRelease = await releaseFoodQrOrConflict([orderId]);
          if (!qrRelease.ok) return qrRelease.response;
        }

        const refundAmount = refund ? Number(refund.amountPaise) : 0;
        if (refund && (!Number.isSafeInteger(refundAmount) || refundAmount <= 0)) {
          return NextResponse.json({ error: "A positive refund amount is required" }, { status: 400 });
        }
        if (refund && (typeof refund.operationId !== "string" || refund.operationId.length < 8 || refund.operationId.length > 180)) {
          return NextResponse.json({ error: "A valid refund operation ID is required" }, { status: 400 });
        }
        const refundMethod = refund?.method;
        if (refund && !["cash", "online", "split"].includes(refundMethod)) {
          return NextResponse.json({ error: "Refund method must be cash, online, or split" }, { status: 400 });
        }
        const refundCash = refundMethod === "cash"
          ? refundAmount
          : refundMethod === "split" ? Number(refund.cashReceived) || 0 : 0;
        const refundOnline = refundAmount - refundCash;
        if (refund && (!Number.isSafeInteger(refundCash) || refundCash < 0 || refundCash > refundAmount
          || refundCash + refundOnline !== refundAmount || (refundMethod === "split" && (refundCash <= 0 || refundOnline <= 0)))) {
          return NextResponse.json({ error: "Refund tender must add up to the refund amount" }, { status: 400 });
        }
        const refundAccountId = refundOnline > 0
          ? await resolveReceiptAccount("food", refund?.onlineAccountId)
          : null;

        const taxRate = foodTaxPercent(await getSetting("food_tax_rate"));
        const now = new Date().toISOString();

        const result = await (async () => {
          const tx = db;
          const writes: any[] = [];
          const previousBatch = await tx.select().from(foodOrderEditBatches)
            .where(eq(foodOrderEditBatches.operationId, operationId)).limit(1);
          if (previousBatch[0]) {
            if (previousBatch[0].requestJson !== requestedJson || previousBatch[0].orderId !== orderId) {
              throw Object.assign(new Error("This edit operation ID was already used for a different request"), { status: 409 });
            }
            return { duplicate: true, order: initialOrder };
          }

          const currentRows = await tx.select().from(foodOrders).where(eq(foodOrders.id, orderId)).limit(1);
          const current = currentRows[0];
          if (!current || current.status === "cancelled") throw Object.assign(new Error("Order changed or can no longer be edited"), { status: 409 });
          const currentItems = await tx.select().from(foodOrderItems).where(eq(foodOrderItems.orderId, orderId));
          const byId = new Map(currentItems.map((item: any) => [item.id, item]));
          const seen = new Set<number>();
          const normalizedChanges: Array<{ item: any; quantity: number; price: number; label: string; reason: string; finalizePrice: boolean; removed: boolean }> = [];

          for (const raw of changes) {
            const itemId = Number(raw?.itemId);
            if (!Number.isInteger(itemId) || seen.has(itemId)) throw Object.assign(new Error("Each order item may be edited only once"), { status: 400 });
            seen.add(itemId);
            const item: any = byId.get(itemId);
            if (!item || item.orderId !== orderId) throw Object.assign(new Error("Order item not found"), { status: 404 });
            if (item.status === "voided") throw Object.assign(new Error("A cancelled item cannot be edited"), { status: 400 });
            const quantity = raw.quantity === undefined ? item.quantity : Number(raw.quantity);
            if (!Number.isSafeInteger(quantity) || quantity < 0) throw Object.assign(new Error("Quantity must be a non-negative whole number"), { status: 400 });
            let price = item.itemPrice;
            let label = item.notes || "";
            if (raw.price !== undefined) {
              price = Number(raw.price);
              if (!Number.isSafeInteger(price) || price <= 0 || item.pricingStatus !== "pending") {
                throw Object.assign(new Error("Only pending prices can be finalized"), { status: 400 });
              }
              label = typeof raw.label === "string" ? raw.label.trim().slice(0, 24) : "";
            }
            if (!Number.isSafeInteger(quantity * price)) throw Object.assign(new Error("Item total exceeds the supported amount"), { status: 400 });
            normalizedChanges.push({
              item, quantity, price, label,
              reason: typeof raw.reason === "string" ? raw.reason.trim().slice(0, 240) : "",
              finalizePrice: raw.price !== undefined, removed: quantity === 0,
            });
          }

          const inventoryDeltas = new Map<number, number>();
          const inventoryItems = new Map<number, { name: string; trackInventory: number; stockQuantity: number }>();
          for (const change of normalizedChanges) {
            const delta = change.quantity - change.item.quantity;
            if (delta !== 0) inventoryDeltas.set(
              change.item.menuItemId,
              (inventoryDeltas.get(change.item.menuItemId) || 0) + delta,
            );
          }
          for (const [menuItemId, delta] of inventoryDeltas) {
            if (delta <= 0) continue;
            const [menu] = await tx.select({
              name: menuItems.name,
              trackInventory: menuItems.trackInventory,
              stockQuantity: menuItems.stockQuantity,
            }).from(menuItems).where(eq(menuItems.id, menuItemId)).limit(1);
            if (!menu) {
              throw Object.assign(new Error("Menu item is no longer available"), { status: 409 });
            }
            inventoryItems.set(menuItemId, menu);
          }
          for (const menuItemId of inventoryDeltas.keys()) {
            if (inventoryItems.has(menuItemId)) continue;
            const [menu] = await tx.select({
              name: menuItems.name,
              trackInventory: menuItems.trackInventory,
              stockQuantity: menuItems.stockQuantity,
            }).from(menuItems).where(eq(menuItems.id, menuItemId)).limit(1);
            if (!menu) throw Object.assign(new Error("Menu item is no longer available"), { status: 409 });
            inventoryItems.set(menuItemId, menu);
          }

          const projectedItems = currentItems
            .filter((item: any) => item.status !== "voided")
            .map((item: any) => {
              const change = normalizedChanges.find((c) => c.item.id === item.id);
              if (!change || change.removed) return change?.removed ? null : item;
              return { ...item, quantity: change.quantity, itemPrice: change.price, lineTotal: change.quantity * change.price };
            })
            .filter(Boolean);
          const projectedGross = projectedItems.reduce((sum: number, item: any) => sum + item.lineTotal, 0);
          const exemptions = await getMenuItemCategoryExemptions(projectedItems.map((item: any) => item.menuItemId));
          const discountable = projectedItems
            .filter((item: any) => !exemptions.get(item.menuItemId))
            .reduce((sum: number, item: any) => sum + item.lineTotal, 0);
          const discount = Math.min(current.discount || 0, discountable);
          const subtotal = projectedGross - discount;
          const tax = Math.round((subtotal * taxRate) / 100);
          const total = subtotal + tax;
          const currentPaid = foodAmountPaid(current);

          if (total < currentPaid && refundAmount !== currentPaid - total) {
            throw Object.assign(new Error(`This edit requires a refund of ₹${((currentPaid - total) / 100).toFixed(2)} before it can be saved.`), {
              status: 409, requiresRefund: true, refundAmount: currentPaid - total,
            });
          }
          if (total >= currentPaid && refundAmount > 0) {
            throw Object.assign(new Error("The selected refund is no longer required. Reload the order and try again."), { status: 409 });
          }
          if (refundAmount > currentPaid) throw Object.assign(new Error("Refund exceeds the amount collected for this order"), { status: 409 });

          // The NOT NULL guard is evaluated inside the atomic batch. A stale
          // snapshot must fail a statement, not silently update zero rows.
          const guards = [sql`EXISTS (SELECT 1 FROM ${foodOrders} WHERE ${foodOrders.id} = ${orderId}
            AND ${foodOrders.updatedAt} = ${current.updatedAt}
            AND ${foodOrders.status} = ${current.status}
            AND ${foodOrders.total} = ${current.total}
            AND ${foodOrders.amountPaid} IS ${current.amountPaid}
            AND ${foodOrders.amountRefunded} IS ${current.amountRefunded})`,
            sql`(SELECT COUNT(*) FROM ${foodOrderItems} WHERE ${foodOrderItems.orderId} = ${orderId}) = ${currentItems.length}`];
          for (const item of currentItems) guards.push(sql`EXISTS (SELECT 1 FROM ${foodOrderItems}
            WHERE ${foodOrderItems.id} = ${item.id} AND ${foodOrderItems.orderId} = ${orderId}
            AND ${foodOrderItems.quantity} = ${item.quantity} AND ${foodOrderItems.itemPrice} = ${item.itemPrice}
            AND ${foodOrderItems.status} = ${item.status} AND ${foodOrderItems.pricingStatus} = ${item.pricingStatus})`);
          for (const [id, delta] of inventoryDeltas) guards.push(sql`EXISTS (SELECT 1 FROM ${menuItems}
            WHERE ${menuItems.id} = ${id} AND ${menuItems.trackInventory} = ${inventoryItems.get(id)!.trackInventory})`);
          writes.push(tx.insert(foodOrderEditBatches).values(syncInsert({
            operationId, orderId: sql`CASE WHEN ${guards[0]} THEN ${orderId} ELSE NULL END`,
            requestJson: requestedJson, actor: actorName, createdAt: now,
          })));
          // Bounded statements also keep large orders below D1's bind limit.
          for (const guard of guards.slice(1)) writes.push(tx.update(foodOrderEditBatches)
            .set({ orderId: sql`CASE WHEN ${guard} THEN ${orderId} ELSE NULL END` })
            .where(eq(foodOrderEditBatches.operationId, operationId)));

          for (const change of normalizedChanges) {
            const { item } = change;
            const delta = change.quantity - item.quantity;
            if (change.removed) {
              writes.push(tx.update(foodOrderItems).set(syncUpdate({ status: "voided", updatedAt: now })).where(eq(foodOrderItems.id, item.id)));
              writes.push(tx.insert(orderModifications).values(syncInsert({
                orderId, action: "item_removed", itemId: item.id, oldValue: String(item.quantity), newValue: "0",
                reason: change.reason, modifiedBy: actorName, createdAt: now,
              })));
            } else {
              const itemUpdate: Record<string, unknown> = { quantity: change.quantity, lineTotal: change.quantity * change.price };
              if (change.finalizePrice) {
                itemUpdate.itemPrice = change.price;
                itemUpdate.pricingStatus = "fixed";
                itemUpdate.notes = change.label;
                writes.push(tx.insert(orderModifications).values(syncInsert({
                  orderId, action: "price_finalized", itemId: item.id, oldValue: String(item.itemPrice), newValue: String(change.price),
                  reason: change.label ? `Final market price · ${change.label}` : "Final market price", modifiedBy: actorName, createdAt: now,
                })));
              }
              writes.push(tx.update(foodOrderItems).set(syncUpdate({ ...itemUpdate, updatedAt: now })).where(eq(foodOrderItems.id, item.id)));
              if (delta !== 0) {
                writes.push(tx.insert(orderModifications).values(syncInsert({
                  orderId, action: "quantity_changed", itemId: item.id, oldValue: String(item.quantity), newValue: String(change.quantity),
                  reason: change.reason, modifiedBy: actorName, createdAt: now,
                })));
              }
            }
          }

          for (const [menuItemId, delta] of inventoryDeltas) {
            if (!inventoryItems.get(menuItemId)?.trackInventory) continue;
            if (delta > 0) {
              writes.push(tx.update(menuItems).set({
                stockQuantity: sql`${menuItems.stockQuantity} - ${delta}`,
                isAvailable: sql`CASE WHEN ${menuItems.stockQuantity} - ${delta} <= 0 THEN 0 ELSE ${menuItems.isAvailable} END`,
              }).where(and(
                eq(menuItems.id, menuItemId),
                eq(menuItems.trackInventory, 1),
              )));
            } else if (delta < 0) {
              const restoreQty = Math.abs(delta);
              writes.push(tx.update(menuItems).set({
                stockQuantity: sql`${menuItems.stockQuantity} + ${restoreQty}`,
                isAvailable: sql`CASE WHEN ${menuItems.stockQuantity} + ${restoreQty} > 0 THEN 1 ELSE 0 END`,
              }).where(and(eq(menuItems.id, menuItemId), eq(menuItems.trackInventory, 1))));
            }
          }

          const netPaid = Math.max(0, currentPaid - refundAmount);
          const state = foodPaymentState(total, netPaid, current.paymentStatus === "on_tab");
          const nextRefunded = Math.max(0, Number((current as any).amountRefunded) || 0) + refundAmount;
          const orderUpdate: Record<string, unknown> = {
            subtotal, tax, total, discount,
            amountPaid: Math.max(0, Number(current.amountPaid) || 0),
            amountRefunded: nextRefunded,
            paymentStatus: state.paymentStatus,
            paymentMethod: state.amountPaid > 0 ? current.paymentMethod : "",
            paidBy: state.amountPaid > 0 ? current.paidBy : "",
            cashReceived: state.amountPaid > 0 ? current.cashReceived || 0 : 0,
            changeGiven: state.amountPaid > 0 ? current.changeGiven || 0 : 0,
            updatedAt: now,
          };
          if (refundAmount > 0) {
            orderUpdate.refundMethod = refundMethod;
            orderUpdate.refundCash = (Number((current as any).refundCash) || 0) + refundCash;
            orderUpdate.refundedAt = now;
            orderUpdate.refundedBy = actorName;
          }
          writes.push(tx.update(foodOrders).set(syncUpdate(orderUpdate)).where(eq(foodOrders.id, orderId)));

          if (refundAmount > 0) {
            if (refundCash > 0) await assertCashDateOpen(receiptBusinessDate());
            writes.push(tx.insert(foodPaymentEvents).values(syncInsert({
              eventId: String(refund.operationId), orderId, eventType: "refund", amountPaise: refundAmount,
              cashPaise: refundCash, onlinePaise: refundOnline, accountId: refundAccountId,
              note: typeof refund.note === "string" ? refund.note.trim().slice(0, 240) : "Manual refund for food-order edit",
              actor: actorName, createdAt: now,
            })));
            if (refundCash > 0) {
              writes.push(tx.insert(cashPaymentEvents).values(syncInsert({
                eventId: `${refund.operationId}:cash:food:${orderId}`,
                operationId: String(refund.operationId), sourceType: "food_order", sourceId: orderId,
                eventType: "refund", amountPaise: -refundCash, businessDate: receiptBusinessDate(),
                guestNameSnapshot: current.guestName || "guest", referenceSnapshot: current.orderNumber,
                note: typeof refund.note === "string" ? refund.note.trim().slice(0, 240) : "Food refund",
                actor: actorName, createdAt: now,
              })));
            }
            if (refundOnline > 0 && refundAccountId) {
              writes.push(tx.insert(guestReceipts).values(syncInsert({
                receiptId: String(refund.receiptId || refund.operationId), sourceType: "food_order", sourceId: orderId,
                kind: "refund", accountId: refundAccountId, amount: -refundOnline, businessDate: receiptBusinessDate(),
                notes: `Food order ${current.orderNumber} manual refund`, createdBy: actorName, createdAt: now,
              })));
            }
          }
          writes.push(tx.insert(auditLog).values({
            timestamp: now, username: actorName, action: refundAmount > 0 ? "food_order_edited_refunded" : "food_order_edited",
            target: `order:${orderId}`, details: `Saved ${normalizedChanges.length} food-order edit${normalizedChanges.length === 1 ? "" : "s"}${refundAmount > 0 ? ` and refunded ₹${(refundAmount / 100).toFixed(2)} via ${refundMethod}` : ""}`,
          }));
          try {
            if (typeof (db as any).batch === "function") {
              await (db as any).batch(writes);
            } else {
              // better-sqlite3 commits when its callback returns; never async.
              db.transaction(() => { for (const write of writes) write.run(); });
            }
          } catch (error) {
            const previous = await db.select().from(foodOrderEditBatches)
              .where(eq(foodOrderEditBatches.operationId, operationId)).limit(1);
            if (previous[0]?.requestJson === requestedJson && previous[0]?.orderId === orderId) return { duplicate: true, orderId };
            const cause = error instanceof Error ? `${error.message} ${String(error.cause || "")}` : String(error);
            if (previous[0] || cause.includes("NOT NULL constraint failed: food_order_edit_batches.order_id")) {
              throw Object.assign(new Error("Order or inventory changed while saving. Reload the order and try again."), { status: 409 });
            }
            throw error;
          }
          return { duplicate: false, orderId, subtotal, tax, total, refundAmount };
        })();

        return NextResponse.json({ success: true, role, ...result });
      }

      case "voidItem": {
        const { orderId, orderItemId, reason } = rest;
        if (!orderId || !orderItemId) return NextResponse.json({ error: "orderId and orderItemId required" }, { status: 400 });
        {
          const qrRelease = await releaseFoodQrOrConflict([orderId]);
          if (!qrRelease.ok) return qrRelease.response;
        }

        const db = getDb();
        const itemRows = await db.select().from(foodOrderItems).where(eq(foodOrderItems.id, orderItemId)).limit(1);
        const item = itemRows[0];
        if (!item || item.orderId !== orderId) return NextResponse.json({ error: "Item not found" }, { status: 404 });

        const activeItems = await db.select().from(foodOrderItems)
          .where(and(eq(foodOrderItems.orderId, orderId), sql`${foodOrderItems.status} != 'voided'`, sql`${foodOrderItems.id} != ${orderItemId}`));
        const grossSubtotal = activeItems.reduce((sum, i) => sum + i.lineTotal, 0);
        const currentOrder = await getFoodOrderById(orderId);
        const exemptions = await getMenuItemCategoryExemptions(activeItems.map((i) => i.menuItemId));
        const discountableSubtotal = activeItems.filter((i) => !exemptions.get(i.menuItemId)).reduce((sum, i) => sum + i.lineTotal, 0);
        const existingDiscount = Math.min(currentOrder?.discount || 0, discountableSubtotal);
        const newSubtotal = grossSubtotal - existingDiscount;
        const voidTaxRate = foodTaxPercent(await getSetting("food_tax_rate"));
        const newTax = Math.round((newSubtotal * voidTaxRate) / 100);
        const newTotal = newSubtotal + newTax;
        const paymentUpdate = paymentForEditedTotal(currentOrder, newTotal);
        if (paymentUpdate.error) return NextResponse.json({ error: paymentUpdate.error, requiresPaymentAdjustment: true }, { status: 409 });

        await db.update(foodOrderItems).set({ status: "voided" }).where(eq(foodOrderItems.id, orderItemId));
        await addStock(item.menuItemId, item.quantity);
        await addOrderModification({
          orderId,
          action: "void_item",
          itemId: orderItemId,
          oldValue: `${item.itemName} x${item.quantity} = ₹${item.lineTotal}`,
          newValue: "voided",
          reason: reason || "",
          modifiedBy: actorName,
        });
        await updateFoodOrder(orderId, { subtotal: newSubtotal, tax: newTax, total: newTotal, discount: existingDiscount, ...paymentUpdate });

        await addAuditEntry({
          username: actorName,
          action: "food_item_voided",
          target: `order:${orderId}/item:${orderItemId}`,
          details: `Cancelled ${item.itemName}${reason ? `: ${reason}` : ""}`,
        });
        return NextResponse.json({ success: true, role, newTotal });
      }

      case "setFoodOrderItemPrice": {
        const { orderId, orderItemId, price, label } = rest;
        const finalPrice = Number(price);
        if (!Number.isInteger(orderId) || !Number.isInteger(orderItemId) || !Number.isInteger(finalPrice) || finalPrice <= 0) {
          return NextResponse.json({ error: "A positive final price is required" }, { status: 400 });
        }
        {
          const qrRelease = await releaseFoodQrOrConflict([orderId]);
          if (!qrRelease.ok) return qrRelease.response;
        }
        const order = await getFoodOrderById(orderId);
        const [item] = await getDb().select().from(foodOrderItems).where(and(eq(foodOrderItems.id, orderItemId), eq(foodOrderItems.orderId, orderId))).limit(1);
        if (!order || !item) return NextResponse.json({ error: "Order item not found" }, { status: 404 });
        if (item.pricingStatus !== "pending") return NextResponse.json({ error: "Only pending prices can be finalized" }, { status: 400 });
        if (order.status === "cancelled") return NextResponse.json({ error: "This order cannot be repriced" }, { status: 400 });
        const customLabel = typeof label === "string" ? label.trim().slice(0, 24) : "";
        const oldPrice = item.itemPrice;
        const activeItems = (await getFoodOrderItems(orderId)).filter((i) => i.status !== "voided");
        const projectedItems = activeItems.map((line) => line.id === orderItemId
          ? { ...line, itemPrice: finalPrice, lineTotal: finalPrice * line.quantity }
          : line);
        const grossSubtotal = projectedItems.reduce((sum, i) => sum + i.lineTotal, 0);
        const exemptions = await getMenuItemCategoryExemptions(projectedItems.map((i) => i.menuItemId));
        const discountableSubtotal = projectedItems.filter((i) => !exemptions.get(i.menuItemId)).reduce((sum, i) => sum + i.lineTotal, 0);
        const discount = Math.min(order.discount || 0, discountableSubtotal);
        const subtotal = grossSubtotal - discount;
        const tax = Math.round((subtotal * foodTaxPercent(await getSetting("food_tax_rate"))) / 100);
        const total = subtotal + tax;
        const paymentUpdate = paymentForEditedTotal(order, total);
        if (paymentUpdate.error) return NextResponse.json({ error: paymentUpdate.error, requiresPaymentAdjustment: true }, { status: 409 });
        await getDb().update(foodOrderItems).set({
          itemPrice: finalPrice,
          lineTotal: finalPrice * item.quantity,
          pricingStatus: "fixed",
          notes: customLabel,
        }).where(eq(foodOrderItems.id, orderItemId));
        await updateFoodOrder(orderId, { subtotal, tax, total, discount, ...paymentUpdate });
        await addOrderModification({
          orderId,
          action: "price_finalized",
          itemId: orderItemId,
          oldValue: String(oldPrice),
          newValue: String(finalPrice),
          reason: customLabel ? `Final market price · ${customLabel}` : "Final market price",
          modifiedBy: actorName,
        });
        await addAuditEntry({
          username: actorName,
          action: "food_item_price_finalized",
          target: `order:${orderId}/item:${orderItemId}`,
          details: `Finalized ${item.itemName} at ₹${(finalPrice / 100).toFixed(2)} per unit${customLabel ? ` [${customLabel}]` : ""}`,
        });
        return NextResponse.json({ success: true, role, subtotal, tax, total, notes: customLabel });
      }

      case "updateItemQuantity": {
        const { orderId, orderItemId, newQuantity, reason: qtyReason } = rest;
        if (!orderId || !orderItemId || newQuantity === undefined) {
          return NextResponse.json({ error: "Missing orderId, orderItemId, or newQuantity" }, { status: 400 });
        }
        if (!Number.isInteger(newQuantity) || newQuantity < 0) {
          return NextResponse.json({ error: "newQuantity must be a non-negative whole number" }, { status: 400 });
        }
        {
          const qrRelease = await releaseFoodQrOrConflict([orderId]);
          if (!qrRelease.ok) return qrRelease.response;
        }
        const db = getDb();

        const allOrderItems = await getFoodOrderItems(orderId);
        const targetItem = allOrderItems.find((i) => i.id === orderItemId);
        if (!targetItem) {
          return NextResponse.json({ error: "Order item not found" }, { status: 404 });
        }

        const oldQty = targetItem.quantity;
        const qtyDiff = oldQty - (newQuantity > 0 ? newQuantity : 0);
        let stockReserved = false;
        let trackedMenuItem: { name: string; trackInventory: number; stockQuantity: number } | null = null;
        if (newQuantity > oldQty) {
          trackedMenuItem = await getMenuItemById(targetItem.menuItemId);
          if (!trackedMenuItem) return NextResponse.json({ error: "Menu item not found" }, { status: 404 });
        }
        const currentOrder = await getFoodOrderById(orderId);
        const projectedItems = allOrderItems
          .filter((item) => item.id !== orderItemId && item.status !== "voided")
          .concat(newQuantity > 0 ? [{ ...targetItem, quantity: newQuantity, lineTotal: newQuantity * targetItem.itemPrice }] : []);
        const projectedGross = projectedItems.reduce((sum, item) => sum + item.lineTotal, 0);
        const projectedExemptions = await getMenuItemCategoryExemptions(projectedItems.map((item) => item.menuItemId));
        const projectedDiscountable = projectedItems.filter((item) => !projectedExemptions.get(item.menuItemId)).reduce((sum, item) => sum + item.lineTotal, 0);
        const projectedDiscount = Math.min(currentOrder?.discount || 0, projectedDiscountable);
        const projectedSubtotal = projectedGross - projectedDiscount;
        const projectedTax = Math.round((projectedSubtotal * foodTaxPercent(await getSetting("food_tax_rate"))) / 100);
        const projectedTotal = projectedSubtotal + projectedTax;
        const paymentUpdate = paymentForEditedTotal(currentOrder, projectedTotal);
        if (paymentUpdate.error) return NextResponse.json({ error: paymentUpdate.error, requiresPaymentAdjustment: true }, { status: 409 });

        if (newQuantity > oldQty && trackedMenuItem?.trackInventory) {
          stockReserved = await decrementStockIfAvailable(targetItem.menuItemId, newQuantity - oldQty);
        }

        if (newQuantity <= 0) {
          await deleteFoodOrderItem(orderItemId);
          await addOrderModification({ orderId, action: "item_removed", itemId: orderItemId, oldValue: String(oldQty), newValue: "0", reason: typeof qtyReason === "string" ? qtyReason.trim() : "", modifiedBy: actorName });
        } else {
          await updateFoodOrderItemQuantity(orderItemId, newQuantity, targetItem.itemPrice);
          await addOrderModification({ orderId, action: "quantity_changed", itemId: orderItemId, oldValue: String(oldQty), newValue: String(newQuantity), reason: qtyReason || "", modifiedBy: actorName });
        }

        if (qtyDiff > 0) await addStock(targetItem.menuItemId, qtyDiff);
        else if (qtyDiff < 0 && !stockReserved) await decrementStock(targetItem.menuItemId, Math.abs(qtyDiff));

        const updItems = await getFoodOrderItems(orderId);
        const actItems = updItems.filter((i) => i.status !== "voided");
        const grossSub = actItems.reduce((sum, i) => sum + i.lineTotal, 0);
        const curOrd = await getFoodOrderById(orderId);
        const qtyExemptions = await getMenuItemCategoryExemptions(actItems.map((i) => i.menuItemId));
        const qtyDiscountable = actItems.filter((i) => !qtyExemptions.get(i.menuItemId)).reduce((sum, i) => sum + i.lineTotal, 0);
        const disc = Math.min(curOrd?.discount || 0, qtyDiscountable);
        const qtyTaxRate = foodTaxPercent(await getSetting("food_tax_rate"));
        const qtySubtotal = grossSub - disc;
        const qtyTax = Math.round((qtySubtotal * qtyTaxRate) / 100);
        const qtyTotal = qtySubtotal + qtyTax;
        await updateFoodOrder(orderId, { subtotal: qtySubtotal, tax: qtyTax, total: qtyTotal, discount: disc, ...paymentUpdate });

        return NextResponse.json({ success: true, role, data: { subtotal: qtySubtotal, tax: qtyTax, total: qtyTotal } });
      }

      case "applyDiscount": {
        const { orderIds, discountPercent, discountAmount, reason } = rest;
        if (!Array.isArray(orderIds) || orderIds.length === 0 || orderIds.some((id: unknown) => !Number.isInteger(id))) {
          return NextResponse.json({ error: "orderIds required" }, { status: 400 });
        }
        if (new Set(orderIds).size !== orderIds.length) return NextResponse.json({ error: "Duplicate orderIds are not allowed" }, { status: 400 });
        if (discountPercent == null && discountAmount == null) {
          return NextResponse.json({ error: "discountPercent or discountAmount required" }, { status: 400 });
        }
        const discountReason = typeof reason === "string" ? reason.trim().slice(0, 240) : "";

        const existingOrders = await Promise.all(orderIds.map((orderId: number) => getFoodOrderById(orderId)));
        if (existingOrders.some((order) => !order)) return NextResponse.json({ error: "One or more orders were not found" }, { status: 404 });
        {
          const qrRelease = await releaseFoodQrOrConflict(orderIds);
          if (!qrRelease.ok) return qrRelease.response;
        }

        const discTaxRate = foodTaxPercent(await getSetting("food_tax_rate"));

        const orderData: { id: number; grossSubtotal: number; discountableSubtotal: number }[] = [];
        const itemsByOrder = await getFoodOrderItemsBatch(orderIds);
        for (const oid of orderIds) {
          const items = itemsByOrder.get(oid) || [];
          const activeItems = items.filter((i) => i.status !== "voided");
          const exemptions = await getMenuItemCategoryExemptions(activeItems.map((i) => i.menuItemId));
          const grossSubtotal = activeItems.reduce((sum, i) => sum + i.lineTotal, 0);
          const discountableSubtotal = activeItems.filter((i) => !exemptions.get(i.menuItemId)).reduce((sum, i) => sum + i.lineTotal, 0);
          orderData.push({ id: oid, grossSubtotal, discountableSubtotal });
        }

        const grossTotal = orderData.reduce((sum, o) => sum + o.grossSubtotal, 0);
        if (grossTotal <= 0) return NextResponse.json({ error: "No billable items" }, { status: 400 });

        const discountableTotal = orderData.reduce((sum, o) => sum + o.discountableSubtotal, 0);

        let totalDiscount: number;
        if (discountPercent != null) {
          const pct = Number(discountPercent);
          if (!Number.isFinite(pct) || pct < 0) {
            return NextResponse.json({ error: "discountPercent must be between 0 and 100" }, { status: 400 });
          }
          if (pct > 100) {
            return NextResponse.json({ error: "max discount % can be 100 itself" }, { status: 400 });
          }
          totalDiscount = Math.round(discountableTotal * pct / 100);
        } else {
          totalDiscount = Math.max(0, Math.min(discountableTotal, Math.abs(Number(discountAmount))));
        }

        const db = getDb() as any;
        const buildDiscountWrites = (client: any) => {
          const writes: any[] = [];
          let discountAssigned = 0;
          for (let oi = 0; oi < orderData.length; oi++) {
            const od = orderData[oi];
            const isLast = oi === orderData.length - 1;
            const proportion = discountableTotal > 0 ? od.discountableSubtotal / discountableTotal : 0;
            const orderDiscount = isLast ? (totalDiscount - discountAssigned) : Math.round(totalDiscount * proportion);
            discountAssigned += orderDiscount;
            const newSubtotal = Math.max(0, od.grossSubtotal - orderDiscount);
            const newTax = Math.round((newSubtotal * discTaxRate) / 100);
            const newTotal = newSubtotal + newTax;
            const current = existingOrders.find((order) => order?.id === od.id);
            const paymentUpdate = paymentForEditedTotal(current || null, newTotal);
            if (paymentUpdate.error) throw Object.assign(new Error(paymentUpdate.error), { status: 409 });
            writes.push(client.update(foodOrders).set(syncUpdate({
              discount: orderDiscount,
              discountReason,
              discountBy: actorName,
              subtotal: newSubtotal,
              tax: newTax,
              total: newTotal,
              amountPaid: paymentUpdate.amountPaid,
              paymentStatus: paymentUpdate.paymentStatus,
              updatedAt: new Date().toISOString(),
            })).where(eq(foodOrders.id, od.id)));
            writes.push(client.insert(orderModifications).values(syncInsert({
              orderId: od.id,
              action: "discount",
              oldValue: `₹${(od.grossSubtotal / 100).toFixed(0)}`,
              newValue: `₹${(newTotal / 100).toFixed(0)}`,
              reason: `${discountReason ? `${discountReason} ` : ""}(discount ₹${(orderDiscount / 100).toFixed(0)})`,
              modifiedBy: actorName,
              createdAt: new Date().toISOString(),
            })));
          }
          writes.push(client.insert(auditLog).values({
            timestamp: new Date().toISOString(),
            username: actorName,
            action: "food_discount",
            target: `orders:${orderIds.join(",")}`,
            details: `Discount ₹${(totalDiscount / 100).toFixed(0)} on discountable ₹${(discountableTotal / 100).toFixed(0)} of gross ₹${(grossTotal / 100).toFixed(0)}${discountReason ? `. Reason: ${discountReason}` : ""}`,
          }));
          return writes;
        };
        if (typeof db.batch === "function") {
          await db.batch(buildDiscountWrites(db));
        } else {
          await db.transaction(async (tx: any) => {
            for (const write of buildDiscountWrites(tx)) await write;
          });
        }
        return NextResponse.json({ success: true, role });
      }

      case "writeOffRevenue": {
        const { orderIds, amountPaise, reason, note, idempotencyKey } = rest;
        if (!Array.isArray(orderIds) || orderIds.length === 0 || orderIds.some((id: unknown) => !Number.isInteger(id)) || new Set(orderIds).size !== orderIds.length) {
          return NextResponse.json({ error: "Unique orderIds required" }, { status: 400 });
        }
        const amount = Math.round(Number(amountPaise));
        if (!Number.isSafeInteger(amount) || amount <= 0) return NextResponse.json({ error: "A positive write-off amount is required" }, { status: 400 });
        const writeoffReason = typeof reason === "string" ? reason.trim().slice(0, 120) : "";
        const writeoffNote = typeof note === "string" ? note.trim().slice(0, 240) : "";
        const requestKey = typeof idempotencyKey === "string" ? idempotencyKey.trim().slice(0, 120) : "";
        if (!writeoffReason || !requestKey) return NextResponse.json({ error: "Reason and idempotency key are required" }, { status: 400 });
        if (!/^[A-Za-z0-9-]{1,120}$/.test(requestKey)) return NextResponse.json({ error: "Invalid idempotency key" }, { status: 400 });
        if (writeoffReason === "Other" && !writeoffNote) return NextResponse.json({ error: "Add a note when using Other" }, { status: 400 });

        const db = getDb() as any;
        const prior = await db.select({ id: revenueWriteoffs.id }).from(revenueWriteoffs)
          .where(like(revenueWriteoffs.idempotencyKey, `${requestKey}:%`)).limit(1);
        if (prior.length > 0) return NextResponse.json({ success: true, idempotent: true, role });

        const orders = await Promise.all(orderIds.map((id: number) => getFoodOrderById(id)));
        if (orders.some((order) => !order)) return NextResponse.json({ error: "One or more orders were not found" }, { status: 404 });
        const dueByOrder = orders.map((order) => ({ order: order!, due: foodDue(order!) })).filter(({ due }) => due > 0);
        const outstanding = dueByOrder.reduce((sum, entry) => sum + entry.due, 0);
        if (amount > outstanding) return NextResponse.json({ error: `Write-off cannot exceed the remaining ₹${(outstanding / 100).toFixed(0)}` }, { status: 400 });
        const qrRelease = await releaseFoodQrOrConflict(orderIds);
        if (!qrRelease.ok) return qrRelease.response;

        const now = new Date().toISOString();
        const buildWrites = (client: any) => {
          let remaining = amount;
          const writes: any[] = [];
          for (const { order, due } of dueByOrder) {
            const allocated = Math.min(due, remaining);
            remaining -= allocated;
            if (allocated <= 0) continue;
            const currentWriteOff = Math.max(0, Number((order as any).writeOffAmount) || 0);
            writes.push(client.update(foodOrders).set(syncUpdate({ writeOffAmount: currentWriteOff + allocated, updatedAt: now })).where(eq(foodOrders.id, order.id)));
            writes.push(client.insert(revenueWriteoffs).values(syncInsert({
              idempotencyKey: `${requestKey}:${order.id}`,
              sourceType: "food_order",
              sourceId: order.id,
              bookingCycle: null,
              amountPaise: allocated,
              reason: writeoffReason,
              note: writeoffNote,
              actor: actorName,
              guestNameSnapshot: order.guestName || "",
              referenceSnapshot: order.orderNumber || String(order.id),
              createdAt: now,
            })));
            writes.push(client.insert(orderModifications).values(syncInsert({
              orderId: order.id,
              action: "revenue_writeoff",
              oldValue: `₹${(due / 100).toFixed(0)} due`,
              newValue: `₹${((due - allocated) / 100).toFixed(0)} due`,
              reason: `${writeoffReason}${writeoffNote ? `: ${writeoffNote}` : ""} (₹${(allocated / 100).toFixed(0)} written off)`,
              modifiedBy: actorName,
              createdAt: now,
            })));
          }
          writes.push(client.insert(auditLog).values({ timestamp: now, username: actorName, action: "food_revenue_writeoff", target: `orders:${orderIds.join(",")}`, details: `Revenue write-off ₹${(amount / 100).toFixed(0)}. Reason: ${writeoffReason}${writeoffNote ? `. Note: ${writeoffNote}` : ""}` }));
          return writes;
        };
        if (typeof db.batch === "function") await db.batch(buildWrites(db));
        else db.transaction((tx: any) => { for (const write of buildWrites(tx)) write.run(); });
        return NextResponse.json({ success: true, role });
      }

      case "removeDiscount": {
        const { orderIds: removeOrderIds } = rest;
        if (!Array.isArray(removeOrderIds) || removeOrderIds.length === 0 || removeOrderIds.some((id: unknown) => !Number.isInteger(id))) {
          return NextResponse.json({ error: "orderIds required" }, { status: 400 });
        }
        if (new Set(removeOrderIds).size !== removeOrderIds.length) return NextResponse.json({ error: "Duplicate orderIds are not allowed" }, { status: 400 });

        const rmTaxRate = foodTaxPercent(await getSetting("food_tax_rate"));
        const existingOrders = await Promise.all(removeOrderIds.map((orderId: number) => getFoodOrderById(orderId)));
        if (existingOrders.some((order) => !order)) return NextResponse.json({ error: "One or more orders were not found" }, { status: 404 });
        {
          const qrRelease = await releaseFoodQrOrConflict(removeOrderIds);
          if (!qrRelease.ok) return qrRelease.response;
        }

        // Only clear discounts with no real collection (unpaid + 100%-zeroed mistakes).
        const removableIds = removeOrderIds.filter((oid: number, idx: number) => {
          const order = existingOrders[idx];
          return order && isFoodDiscountRemovable(order);
        });
        const blockedPaid = removeOrderIds.filter((oid: number, idx: number) => {
          const order = existingOrders[idx];
          return order && (Number(order.discount) || 0) > 0 && foodAmountPaid(order) > 0;
        });
        if (removableIds.length === 0) {
          if (blockedPaid.length > 0) {
            return NextResponse.json({
              error: "Cannot remove discount on orders that already have payment collected. Refund or correct payment first.",
            }, { status: 409 });
          }
          return NextResponse.json({ error: "No removable discounts on the selected orders" }, { status: 400 });
        }

        const rmItemsByOrder = await getFoodOrderItemsBatch(removableIds);
        const db = getDb() as any;
        const buildRemoveDiscountWrites = (client: any) => {
          const writes: any[] = [];
          for (const oid of removableIds) {
            const items = rmItemsByOrder.get(oid) || [];
            const activeItems = items.filter((i) => i.status !== "voided");
            const grossSubtotal = activeItems.reduce((sum, i) => sum + i.lineTotal, 0);
            const newTax = Math.round((grossSubtotal * rmTaxRate) / 100);
            const newTotal = grossSubtotal + newTax;
            const current = existingOrders.find((order) => order?.id === oid);
            const paymentUpdate = paymentForEditedTotal(current || null, newTotal);
            if (paymentUpdate.error) throw Object.assign(new Error(paymentUpdate.error), { status: 409 });
            writes.push(client.update(foodOrders).set(syncUpdate({
              discount: 0,
              discountReason: "",
              discountBy: "",
              subtotal: grossSubtotal,
              tax: newTax,
              total: newTotal,
              amountPaid: paymentUpdate.amountPaid,
              paymentStatus: paymentUpdate.paymentStatus,
              updatedAt: new Date().toISOString(),
            })).where(eq(foodOrders.id, oid)));
            writes.push(client.insert(orderModifications).values(syncInsert({
              orderId: oid,
              action: "discount",
              oldValue: "discount applied",
              newValue: "discount removed",
              reason: "Discount removed",
              modifiedBy: actorName,
              createdAt: new Date().toISOString(),
            })));
          }
          writes.push(client.insert(auditLog).values({
            timestamp: new Date().toISOString(),
            username: actorName,
            action: "food_discount_removed",
            target: `orders:${removableIds.join(",")}`,
            details: `Discount removed from ${removableIds.length} order(s)${blockedPaid.length ? `; skipped ${blockedPaid.length} with collected payment` : ""}`,
          }));
          return writes;
        };
        if (typeof db.batch === "function") {
          await db.batch(buildRemoveDiscountWrites(db));
        } else {
          await db.transaction(async (tx: any) => {
            for (const write of buildRemoveDiscountWrites(tx)) await write;
          });
        }
        return NextResponse.json({
          success: true,
          role,
          removedOrderIds: removableIds,
          skippedPaidOrderIds: blockedPaid,
        });
      }

      case "reassignOrder": {
        const { orderId, checkinId, guestName, roomInfo } = rest;
        if (!orderId || !checkinId) return NextResponse.json({ error: "orderId and checkinId required" }, { status: 400 });
        {
          const qrRelease = await releaseFoodQrOrConflict([orderId]);
          if (!qrRelease.ok) return qrRelease.response;
        }

        await updateFoodOrder(orderId, {
          checkinId,
          guestType: "hostel",
          guestName: guestName || undefined,
          roomInfo: roomInfo || undefined,
          paymentStatus: "on_tab",
        });
        await addAuditEntry({
          username: actorName,
          action: "food_order_reassigned",
          target: `order:${orderId}`,
          details: `Reassigned to checkin:${checkinId} (${guestName || "unknown"})`,
        });
        return NextResponse.json({ success: true, role });
      }

      case "getActiveGuests": {
        const graceDays = parseFoodCheckoutGraceDays(await getSetting("food_checkout_grace_days"));
        const [guests, allBeds, checkedOutGuests] = await Promise.all([
          getActiveCheckins(),
          getAllBeds(),
          graceDays > 0 ? getRecentlyCheckedOutGuests(graceDays) : Promise.resolve([]),
        ]);
        const occupiedBeds = allBeds.filter((b) => b.status === "occupied");

        const activeIds = new Set(guests.map((g) => g.id));
        const guestList = guests.map((g) => {
          const bed = occupiedBeds.find(
            (b) => b.guestName === g.name || b.guestContact === g.contact
          );
          return {
            id: g.id,
            name: g.name,
            contact: g.contact,
            arrivalDate: g.arrivalDate,
            stayingDays: g.stayingDays,
            bedInfo: bed ? `${bed.dormName} - Bed ${bed.bedId}` : "",
            checkedOut: false,
          };
        });

        for (const g of checkedOutGuests) {
          if (activeIds.has(g.id)) continue;
          guestList.push({
            id: g.id,
            name: g.name,
            contact: g.contact,
            arrivalDate: g.arrivalDate,
            stayingDays: g.stayingDays,
            bedInfo: "",
            checkedOut: true,
          });
        }

        return NextResponse.json({ role, guests: guestList });
      }

      case "getGuestsWithTabs": {
        const db = getDb();
        const tabOrderRows = await getOpenFoodTabs();
        const tabByCheckin = new Map<number, { tabTotal: number; openPaidAmount: number; orderCount: number; latestOrderTime: string; hasPendingPrice: boolean }>();
        for (const order of tabOrderRows) {
          const id = order.checkinId as number;
          const current = tabByCheckin.get(id) || { tabTotal: 0, openPaidAmount: 0, orderCount: 0, latestOrderTime: "", hasPendingPrice: false };
          current.tabTotal += order.due;
          current.openPaidAmount += foodAmountPaid(order);
          current.orderCount += 1;
          current.hasPendingPrice ||= !!order.hasPendingPrice;
          if (order.createdAt > current.latestOrderTime) current.latestOrderTime = order.createdAt;
          tabByCheckin.set(id, current);
        }
        const tabOrders = [...tabByCheckin.entries()].map(([checkinId, summary]) => ({ checkinId, ...summary }));

        const checkinIds = tabOrders.map((r) => r.checkinId).filter((id): id is number => id != null);
        const [allBeds, checkinRows, modCountMap] = await Promise.all([
          checkinIds.length > 0 ? getAllBeds() : Promise.resolve([]),
          checkinIds.length > 0
            ? collectInBatches(checkinIds, (batch) => db.select().from(checkins).where(inArray(checkins.id, batch)))
            : Promise.resolve([]),
          getModCountMap(tabOrderRows.map((order) => order.id)),
        ]);
        const checkinMap = new Map(checkinRows.map((c) => [c.id, c]));
        const checkinHasMods = new Map<number, boolean>();
        for (const row of tabOrderRows) {
          if (row.checkinId && (modCountMap.get(row.id) || 0) > 0) {
            checkinHasMods.set(row.checkinId, true);
          }
        }

        // Preserve the first matching occupied bed, whether it matched by name or contact.
        const byName = new Map<string | null, number>();
        const byContact = new Map<string | null, number>();
        allBeds.forEach((bed, index) => {
          if (bed.status !== "occupied") return;
          if (!byName.has(bed.guestName)) byName.set(bed.guestName, index);
          if (!byContact.has(bed.guestContact)) byContact.set(bed.guestContact, index);
        });
        const guestsWithTabs = [];
        for (const row of tabOrders) {
          if (!row.checkinId) continue;
          const guest = checkinMap.get(row.checkinId);
          if (!guest) continue;

          const bed = allBeds[Math.min(byName.get(guest.name) ?? Infinity, byContact.get(guest.contact) ?? Infinity)];

          guestsWithTabs.push({
            checkinId: row.checkinId,
            name: guest.name,
            contact: guest.contact,
            bedInfo: bed ? `${bed.dormName} - Bed ${bed.bedId}` : "",
            tabTotal: row.tabTotal,
            openPaidAmount: row.openPaidAmount,
            orderCount: row.orderCount,
            latestOrderTime: row.latestOrderTime || "",
            hasPendingPrice: row.hasPendingPrice,
            hasModifications: checkinHasMods.get(row.checkinId) || false,
          });
        }
        return NextResponse.json({ role, guests: guestsWithTabs });
      }

      case "getCombinedBillOptions": {
        const db = getDb();
        const rows = await db.select().from(foodOrders).where(and(
          sql`${foodOrders.status} != 'cancelled'`,
        )).orderBy(desc(foodOrders.createdAt));
        const orders = rows.filter((order) => foodDue(order) > 0);
        const checkinIds = [...new Set(orders.map((o) => o.checkinId).filter((id): id is number => id != null))];
        const [checkinRows, beds] = await Promise.all([
          checkinIds.length ? collectInBatches(checkinIds, (batch) => db.select().from(checkins).where(inArray(checkins.id, batch))) : Promise.resolve([]),
          checkinIds.length ? getAllBeds() : Promise.resolve([]),
        ]);
        const checkinMap = new Map(checkinRows.map((row) => [row.id, row]));
        const options: any[] = [];
        const hostelGroups = new Map<number, typeof orders>();
        const walkinGroups = new Map<string, typeof orders>();
        for (const order of orders) {
          if (order.guestType === "hostel" && order.checkinId) {
            const list = hostelGroups.get(order.checkinId) || [];
            list.push(order); hostelGroups.set(order.checkinId, list);
          } else {
            const key = walkinOrderGroupKey(order);
            const list = walkinGroups.get(key) || [];
            list.push(order); walkinGroups.set(key, list);
          }
        }
        for (const [checkinId, grouped] of hostelGroups) {
          const guest = checkinMap.get(checkinId);
          if (!guest) continue;
          const bed = beds.find((b) => b.status === "occupied" && (b.guestName === guest.name || b.guestContact === guest.contact));
          options.push({
            key: `hostel_${checkinId}`, checkinId, guestType: "hostel", name: guest.name, contact: guest.contact || grouped.find((o) => o.guestPhone)?.guestPhone || "",
            bedInfo: bed ? `${bed.dormName} - Bed ${bed.bedId}` : "", orderIds: grouped.map((o) => o.id),
            tabTotal: grouped.reduce((sum, o) => sum + foodDue(o), 0), orderCount: grouped.length,
          });
        }
        for (const [groupKey, grouped] of walkinGroups) {
          const table = groupKey.startsWith("table_");
          const displayOrder = latestWalkinOrder(grouped);
          options.push({
            key: `walkin_${groupKey}`, checkinId: null, guestType: "walkin",
            name: table ? cafeTableDisplayLabel(displayOrder.roomInfo, displayOrder.guestName) : displayOrder.guestName,
            contact: table ? "" : displayOrder.guestPhone,
            bedInfo: table ? (displayOrder.roomInfo || "") : "", orderIds: grouped.map((o) => o.id),
            tabTotal: grouped.reduce((sum, o) => sum + foodDue(o), 0), orderCount: grouped.length,
          });
        }
        options.sort((a, b) => b.tabTotal - a.tabTotal);
        return NextResponse.json({ role, guests: options });
      }

      case "getCombinedBill": {
        const { checkinIds, orderIds } = rest;
        const rawCheckinIds: unknown[] = Array.isArray(checkinIds) ? checkinIds : [];
        const rawOrderIds: unknown[] = Array.isArray(orderIds) ? orderIds : [];
        const selectedCheckinIds = rawCheckinIds.filter((id): id is number => typeof id === "number" && Number.isInteger(id) && id > 0);
        const selectedOrderIds = rawOrderIds.filter((id): id is number => typeof id === "number" && Number.isInteger(id) && id > 0);
        if (selectedCheckinIds.length === 0 && selectedOrderIds.length === 0) {
          return NextResponse.json({ error: "Select at least one unpaid guest or order" }, { status: 400 });
        }
        // Batched IN loads (D1 ~100 bind cap). Dedupe by order id so crafted
        // overlap of checkinIds + orderIds cannot double-count (OR of two INs
        // returned each row once; naive concat would not).
        const [fromCheckins, fromOrders] = await Promise.all([
          selectedCheckinIds.length ? getFoodOrdersByCheckinIds(selectedCheckinIds) : Promise.resolve([]),
          selectedOrderIds.length ? getFoodOrdersByIds(selectedOrderIds) : Promise.resolve([]),
        ]);
        const byId = new Map<number, (typeof fromCheckins)[number]>();
        for (const order of fromCheckins) byId.set(order.id, order);
        for (const order of fromOrders) byId.set(order.id, order);
        const orders = [...byId.values()];
        const selectedOrderRows = orders.map((o) => o.id);
        const [itemsMap, modCountMap] = await Promise.all([
          getFoodOrderItemsBatch(selectedOrderRows),
          getModCountMap(selectedOrderRows),
        ]);
        const withItems = orders.map((o) => ({
          ...o,
          items: itemsMap.get(o.id) || [],
          hasModifications: (modCountMap.get(o.id) || 0) > 0,
        }));

        if (withItems.some((o) => o.items.some((item: any) => item.status !== "voided" && item.pricingStatus === "pending"))) {
          return NextResponse.json({ error: "Set final prices before generating a combined bill" }, { status: 400 });
        }

        const grouped: Record<string, { key: string; checkinId: number | null; guestName: string; guestPhone: string; roomInfo: string; orders: any[]; subtotal: number; amountDue: number }> = {};
        for (const o of withItems) {
          const groupKey = o.checkinId ? `hostel_${o.checkinId}` : `walkin_${walkinOrderGroupKey(o)}`;
          if (!grouped[groupKey]) {
            grouped[groupKey] = {
              key: groupKey,
              checkinId: o.checkinId || null,
              guestName: o.guestName,
              guestPhone: o.guestPhone || "",
              roomInfo: o.roomInfo || "",
              orders: [],
              subtotal: 0,
              amountDue: 0,
            };
          }
          if (!grouped[groupKey].guestPhone && o.guestPhone) grouped[groupKey].guestPhone = o.guestPhone;
          grouped[groupKey].orders.push(o);
          grouped[groupKey].subtotal += o.subtotal;
          grouped[groupKey].amountDue += foodDue(o);
        }

        const guests = Object.values(grouped);
        const missingPhoneIds = guests.filter((g) => !g.guestPhone && g.checkinId).map((g) => g.checkinId as number);
        if (missingPhoneIds.length > 0) {
          const db = getDb();
          const rows = await collectInBatches(missingPhoneIds, (batch) => db
            .select({ id: checkins.id, contact: checkins.contact })
            .from(checkins)
            .where(inArray(checkins.id, batch)));
          const contactById = new Map(rows.map((r) => [r.id, normalizePhone(r.contact || "")]));
          for (const g of guests) {
            if (!g.guestPhone && g.checkinId) g.guestPhone = contactById.get(g.checkinId) || "";
          }
        }
        const grandTotal = guests.reduce((sum, g) => sum + g.amountDue, 0);
        return NextResponse.json({ role, guests, grandTotal });
      }

      case "createBillShareLink": {
        const { phone, checkinId, guestName } = rest;
        const normalized = normalizePhone(String(phone || ""));
        if (!normalized || normalized.length < 7) {
          return NextResponse.json({ error: "A valid guest phone is required to share the bill" }, { status: 400 });
        }
        const scopedCheckinId = Number.isInteger(checkinId) ? checkinId : null;
        const walkinNameKey = scopedCheckinId ? null : normalizeWalkinGuestName(String(guestName || ""));
        if (!scopedCheckinId && !walkinNameKey) {
          return NextResponse.json({ error: "A walk-in guest name is required to share the bill" }, { status: 400 });
        }
        if (scopedCheckinId) {
          const rows = await getDb().select({ contact: checkins.contact }).from(checkins).where(eq(checkins.id, scopedCheckinId)).limit(1);
          if (!rows[0] || !phonesMatch(rows[0].contact, normalized)) {
            return NextResponse.json({ error: "The selected stay does not match this phone number" }, { status: 400 });
          }
        } else {
          const candidates = await getDb().select({ guestName: foodOrders.guestName }).from(foodOrders).where(and(
            eq(foodOrders.guestType, "walkin"),
            sql`${foodOrders.status} != 'cancelled'`,
            normalized.length === 10
              ? sql`(${foodOrders.guestPhone} = ${normalized} OR ${foodOrders.guestPhone} LIKE ${"%" + normalized})`
              : eq(foodOrders.guestPhone, normalized),
          ));
          if (!candidates.some((order) => normalizeWalkinGuestName(order.guestName) === walkinNameKey)) {
            return NextResponse.json({ error: "No matching walk-in bill was found" }, { status: 404 });
          }
        }
        const token = generateBillShareToken();
        const expiresAt = billShareExpiresAt(7);
        await createFoodBillShareToken({
          token,
          phone: normalized,
          checkinId: scopedCheckinId,
          walkinNameKey,
          expiresAt,
          createdBy: actorName,
        });
        const origin = req.nextUrl.origin;
        const url = publicBillShareUrl(origin, token);
        await addAuditEntry({
          username: actorName,
          action: "food_bill_share_created",
          target: `phone:${normalized}`,
          details: `Bill share link expires ${expiresAt}`,
        });
        return NextResponse.json({ role, token, url, expiresAt, phone: normalized });
      }

      case "createCombinedBillShareLink": {
        const requested = Array.isArray(rest.orderIds) ? rest.orderIds : [];
        const orderIds = [...new Set(requested.filter((id: unknown) => typeof id === "number" && Number.isInteger(id) && id > 0) as number[])].sort((a, b) => a - b);
        if (!orderIds.length || orderIds.length > 200) {
          return NextResponse.json({ error: "Select between 1 and 200 unpaid orders" }, { status: 400 });
        }
        const orders = await getFoodOrdersByIds(orderIds);
        if (orders.length !== orderIds.length || orders.some((order) => order.status === "cancelled" || foodDue(order) <= 0)) {
          return NextResponse.json({ error: "Combined bill changed; refresh before sharing" }, { status: 409 });
        }
        const token = generateBillShareToken();
        const expiresAt = billShareExpiresAt(7);
        await createFoodBillShareToken({
          token,
          // Legacy non-null column; combined-token authorization is selectedOrderIds only.
          phone: normalizePhone(orders[0]?.guestPhone || ""),
          selectedOrderIds: orderIds,
          expiresAt,
          createdBy: actorName,
        });
        const url = publicBillShareUrl(req.nextUrl.origin, token);
        await addAuditEntry({
          username: actorName,
          action: "food_combined_bill_share_created",
          target: `orders:${orderIds.join(",")}`,
          details: `Combined bill share link expires ${expiresAt}`,
        });
        return NextResponse.json({ role, token, url, expiresAt });
      }

      case "getMenu": {
        const [data, rows] = await Promise.all([
          getMenuWithCategories(true),
          dbRead(() => getDb().select({ key: settings.key, value: settings.value }).from(settings)
            .where(inArray(settings.key, [
              "food_cafe_tables", "food_confirm_with_guest", "food_payment_history_days",
              "food_kannada_kitchen_print", "food_kannada_kitchen_display", "food_tax_rate",
            ]))),
        ]);
        const values = new Map(rows.map((row) => [row.key, row.value]));
        const cafeTablesStr = values.get("food_cafe_tables");
        const cafeTableCount = parseInt(cafeTablesStr || "6") || 0;
        const confirmStr = values.get("food_confirm_with_guest");
        const confirmWithGuest = confirmStr === "true";
        const histDaysStr = values.get("food_payment_history_days");
        const paymentHistoryDays = parseInt(histDaysStr || "7") || 7;
        const kannadaPrint = values.get("food_kannada_kitchen_print") !== "false";
        const kannadaDisplay = values.get("food_kannada_kitchen_display") !== "false";
        return NextResponse.json({ role, ...data, cafeTableCount, confirmWithGuest, paymentHistoryDays, kannadaPrint, kannadaDisplay, taxRate: foodTaxPercent(values.get("food_tax_rate") ?? null) });
      }

      case "getWalkinOrders": {
        const { includeItems = true, includeModifications = true } = rest;
        const { payable, tables } = await getWalkinSummary(rest.includeHeldCafeTables !== false);
        const orderIds = payable.map(({ order }) => order.id);
        const [itemsMap, modCountMap] = await Promise.all([
          includeItems !== false ? getFoodOrderItemsBatch(orderIds) : Promise.resolve(new Map()),
          includeModifications !== false ? getModCountMap(orderIds) : Promise.resolve(new Map<number, number>()),
        ]);
        const withItems = payable.map(({ order: o, hasPendingPrice }) => ({
          ...o,
          items: includeItems !== false ? (itemsMap.get(o.id) || []) : [],
          hasModifications: (modCountMap.get(o.id) || 0) > 0,
          hasPendingPrice: !!hasPendingPrice,
        }));
        // Unreleased cafe sessions (including paid-but-not-released) for Occupied map.
        const heldCafeTables = rest.includeHeldCafeTables === false ? undefined : [...buildOpenCafeTableOccupancy(tables).values()];
        return NextResponse.json({ role, orders: withItems, heldCafeTables });
      }

      case "releaseCafeTable": {
        const room = canonicalCafeTableRoomInfo(rest.roomInfo);
        const session = cafeTableSessionKey(rest.guestPhone);
        if (!room || !session) {
          return NextResponse.json({ error: "Cafe table and session required" }, { status: 400 });
        }
        const db = getDb();
        const tableOrders = await db
          .select()
          .from(foodOrders)
          .where(and(
            eq(foodOrders.guestType, "walkin"),
            sql`${foodOrders.status} != 'cancelled'`,
            sql`lower(${foodOrders.roomInfo}) = lower(${room})`,
          ))
          .orderBy(desc(foodOrders.createdAt));
        const sessionOrders = tableOrders.filter(
          (order) => cafeTableSessionKey(order.guestPhone) === session,
        );
        if (sessionOrders.length === 0) {
          return NextResponse.json({ error: "No orders found for that table session" }, { status: 404 });
        }
        const pendingPriceOrderIds = await getPendingPriceOrderIds(sessionOrders.map((order) => order.id));
        if (pendingPriceOrderIds.size > 0) {
          return NextResponse.json({ error: "Set final prices before releasing this table" }, { status: 409 });
        }
        if (sessionOrders.some((order) => foodDue(order) > 0)) {
          return NextResponse.json({ error: "Pay the table bill before releasing" }, { status: 409 });
        }
        const releasedPhone = releasedCafeTableSessionPhone(session);
        for (const order of sessionOrders) {
          if (isCafeTableSessionReleased(order.guestPhone)) continue;
          await updateFoodOrder(order.id, { guestPhone: releasedPhone });
        }
        await addAuditEntry({
          username: actorName,
          action: "food_table_released",
          target: `table:${room}`,
          details: `Released ${room} session ${session} (${sessionOrders.length} order${sessionOrders.length === 1 ? "" : "s"})`,
        });
        return NextResponse.json({
          success: true,
          role,
          roomInfo: room,
          sessionPhone: session,
          heldCafeTables: [...buildOpenCafeTableOccupancy(
            tableOrders.map((order) =>
              cafeTableSessionKey(order.guestPhone) === session
                ? { ...order, guestPhone: releasedPhone }
                : order,
            ),
          ).values()],
        });
      }

      case "getOrderModifications": {
        const { orderId } = rest;
        if (!orderId) return NextResponse.json({ error: "orderId required" }, { status: 400 });

        const modifications = await getOrderModifications(orderId);
        const db = getDb();
        const orderItemRows = await db.select({ id: foodOrderItems.id, itemName: foodOrderItems.itemName })
          .from(foodOrderItems)
          .where(eq(foodOrderItems.orderId, orderId));
        const orderItemNameMap = new Map(orderItemRows.map((r) => [r.id, r.itemName]));

        const formatted = modifications.map((m) => ({
          action: m.action,
          itemName: m.itemId ? (orderItemNameMap.get(m.itemId) || `Item #${m.itemId}`) : "",
          oldValue: m.oldValue || "",
          newValue: m.newValue || "",
          modifiedBy: m.modifiedBy,
          createdAt: m.createdAt,
        }));

        return NextResponse.json({ role, modifications: formatted });
      }

      case "getGuestAllOrders": {
        const { checkinId } = rest;
        if (!checkinId) return NextResponse.json({ error: "checkinId required" }, { status: 400 });
        const orders = await getGuestAllFoodOrders(checkinId);
        const orderIds = orders.map((o) => o.id);
        const [itemsMap, modCountMap] = await Promise.all([
          getFoodOrderItemsBatch(orderIds),
          getModCountMap(orderIds),
        ]);
        const withItems = orders.map((o) => ({
          ...o,
          items: itemsMap.get(o.id) || [],
          hasModifications: (modCountMap.get(o.id) || 0) > 0,
        }));
        return NextResponse.json({ role, orders: withItems });
      }

      case "updatePaymentDetails": {
        const { orderId, paymentStatus: newPaymentStatus, paymentMethod: newPaymentMethod, cashReceived: newCashReceived, changeGiven: newChangeGiven, onlineAccountId, receiptId } = rest;
        if (!orderId) return NextResponse.json({ error: "orderId required" }, { status: 400 });

        const order = await getFoodOrderById(orderId);
        if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });
        {
          const qrRelease = await releaseFoodQrOrConflict([orderId]);
          if (!qrRelease.ok) return qrRelease.response;
        }
        const razorpayLocked = order.paymentMethod === "razorpay" || order.paymentMethod === "razorpay_test";
        if (razorpayLocked) {
          if (newPaymentMethod !== undefined && newPaymentMethod !== order.paymentMethod) {
            return NextResponse.json({
              error: "Razorpay food QR payments cannot be rewritten to cash/online. Refund in the Razorpay Dashboard if needed.",
            }, { status: 409 });
          }
          if (newPaymentStatus !== undefined && newPaymentStatus !== "paid") {
            return NextResponse.json({
              error: "Razorpay food QR captures cannot be reversed here. Refund in the Razorpay Dashboard if needed.",
            }, { status: 409 });
          }
        }
        if (newPaymentStatus === "paid") {
          const pendingItems = await getFoodOrderItems(orderId);
          if (pendingItems.some((item) => item.status !== "voided" && item.pricingStatus === "pending")) return NextResponse.json({ error: "Set final prices before recording payment" }, { status: 400 });
        }
        const changes: string[] = [];
        const fmt = (paise: number) => `₹${(paise / 100).toFixed(0)}`;

        if (newPaymentStatus !== undefined && newPaymentStatus !== order.paymentStatus) {
          changes.push(`Status: ${order.paymentStatus} → ${newPaymentStatus}`);
        }
        if (newPaymentMethod !== undefined && newPaymentMethod !== order.paymentMethod) {
          changes.push(`Method: ${order.paymentMethod || "none"} → ${newPaymentMethod}`);
        }
        if (newCashReceived !== undefined && newCashReceived !== order.cashReceived) {
          changes.push(`Cash received: ${fmt(order.cashReceived ?? 0)} → ${fmt(newCashReceived)}`);
        }
        if (newChangeGiven !== undefined && newChangeGiven !== order.changeGiven) {
          changes.push(`Change given: ${fmt(order.changeGiven ?? 0)} → ${fmt(newChangeGiven)}`);
        }

        const nextStatus = newPaymentStatus ?? order.paymentStatus;
        const method = newPaymentMethod ?? order.paymentMethod;
        const cash = Number(newCashReceived ?? order.cashReceived) || 0;
        const currentPaid = foodAmountPaid(order);
        const nextPaid = newPaymentStatus === "paid"
          ? order.total
          : newPaymentStatus !== undefined && newPaymentStatus !== "partial"
            ? 0
            : currentPaid;
        const newPaymentCollection = newPaymentStatus === "paid" && order.paymentStatus !== "paid"
          ? Math.max(0, order.total - currentPaid)
          : 0;
        const replacementAllocation = newPaymentCollection
          || (newPaymentStatus === "paid" || order.paymentStatus === "paid" ? nextPaid : 0);
        const onlineAmount = method === "online"
          ? replacementAllocation
          : method === "split"
            ? Math.max(0, replacementAllocation - cash)
            : 0;
        const oldOnlineAmount = order.paymentMethod === "online"
          ? currentPaid
          : order.paymentMethod === "split"
            ? Math.max(0, currentPaid - (order.cashReceived || 0))
            : 0;
        const oldCashAmount = order.paymentMethod === "cash" ? currentPaid
          : order.paymentMethod === "split" ? Math.min(currentPaid, Number(order.cashReceived) || 0) : 0;
        const newCashAmount = method === "cash" ? replacementAllocation
          : method === "split" ? Math.min(replacementAllocation, cash) : 0;
        const oldAccountId = oldOnlineAmount > 0 ? await latestReceiptAccount("food_order", orderId) : null;
        const accountChanged = order.paymentStatus === "paid" && onlineAmount > 0 && onlineAccountId != null && Number(onlineAccountId) !== oldAccountId;
        if (accountChanged) {
          changes.push(`Receiving account changed`);
        }

        if (changes.length === 0) {
          return NextResponse.json({ success: true, role, message: "No changes" });
        }

        const updateData: Record<string, any> = { updatedAt: new Date().toISOString() };
        if (newPaymentStatus !== undefined) {
          const state = foodPaymentState(order.total, nextPaid, newPaymentStatus === "on_tab");
          updateData.amountPaid = newPaymentStatus === "paid" ? order.total : state.amountPaid;
          if (newPaymentStatus !== "paid" && state.amountPaid === 0) {
            updateData.amountRefunded = 0;
            updateData.refundMethod = "";
            updateData.refundCash = 0;
            updateData.refundedAt = "";
            updateData.refundedBy = "";
          }
          updateData.paymentStatus = state.paymentStatus;
        }
        if (newPaymentMethod !== undefined) updateData.paymentMethod = newPaymentMethod;
        if (newCashReceived !== undefined) updateData.cashReceived = newCashReceived;
        if (newChangeGiven !== undefined) updateData.changeGiven = newChangeGiven;
        if (newPaymentCollection > 0 && currentPaid > 0) {
          const combinedCash = oldCashAmount + newCashAmount;
          updateData.paymentMethod = combinedCash === 0 ? "online" : combinedCash === nextPaid ? "cash" : "split";
          updateData.changeGiven = updateData.paymentMethod === "cash"
            ? (Number(order.changeGiven) || 0) + (Number(newChangeGiven) || 0) : 0;
          updateData.cashReceived = combinedCash + updateData.changeGiven;
        }
        if (newPaymentStatus === "paid" && !order.paidBy) updateData.paidBy = actorName;
        if (newPaymentStatus && newPaymentStatus !== "paid" && nextPaid === 0) updateData.paidBy = "";

        const paymentOperationId = String(receiptId || crypto.randomUUID());
        const db = getDb();
        const cashDelta = newPaymentCollection > 0 ? newCashAmount : newCashAmount - oldCashAmount;
        const correctingCash = oldCashAmount > 0 && newPaymentCollection === 0;
        if (cashDelta !== 0) {
          if (correctingCash) await assertCashPaymentCorrectionOpen("food_order", orderId);
          else await assertCashDateOpen(receiptBusinessDate());
        }
        const changedAllocation = order.paymentStatus === "paid" && (nextStatus !== "paid" || oldOnlineAmount !== onlineAmount || accountChanged);
        const receipts: Array<Parameters<typeof createGuestReceipt>[0]> = [];
        if (changedAllocation && oldOnlineAmount > 0 && oldAccountId) {
          receipts.push({ receiptId: `${paymentOperationId}:reverse`, sourceType: "food_order", sourceId: orderId, kind: "reversal", accountId: oldAccountId, amount: -oldOnlineAmount, createdBy: actorName, notes: `Correction for food order ${order.orderNumber}` });
        }
        if (nextStatus === "paid" && onlineAmount > 0 && (order.paymentStatus !== "paid" || changedAllocation)) {
          const accountId = await resolveReceiptAccount("food", onlineAccountId);
          receipts.push({ receiptId: paymentOperationId, operationId: paymentOperationId, sourceType: "food_order", sourceId: orderId, kind: "food", accountId, amount: onlineAmount, createdBy: actorName, notes: `Food order ${order.orderNumber}` });
        }
        let savedWithCash = false;
        if (cashDelta !== 0) {
          const cashEvent = {
            eventId: `${paymentOperationId}:cash:food:${orderId}`,
            sourceType: "food_order" as const, sourceId: orderId, amountPaise: cashDelta,
            guestNameSnapshot: order.guestName || "guest", referenceSnapshot: order.orderNumber,
            actor: actorName,
          };
          if (correctingCash) {
            const result = await recordCashPaymentCorrection({ ...cashEvent, note: `Payment correction for ${order.orderNumber}` }, { values: updateData, expectedPaid: Number(order.amountPaid) || 0, receipts });
            savedWithCash = !result.skippedLegacy;
          } else {
            await recordCashPaymentEvent({
              ...cashEvent, operationId: paymentOperationId, eventType: "collection",
              note: `Food payment ${order.orderNumber}`,
            }, { values: updateData, expectedPaid: Number(order.amountPaid) || 0, receipts });
            savedWithCash = true;
          }
        }
        if (!savedWithCash) {
          await db.update(foodOrders).set(syncUpdate(updateData)).where(eq(foodOrders.id, orderId));
          for (const receipt of receipts) await createGuestReceipt(receipt);
        }

        await addAuditEntry({
          username: actorName,
          action: "food_payment_modified",
          target: `order:${orderId}`,
          details: `Order ${order.orderNumber}: ${changes.join(", ")}`,
        });

        if (nextStatus === "paid") {
          try {
            await autoReleasePaidCafeTables([orderId], actorName);
          } catch (error) {
            console.error("Could not automatically release paid cafe table:", error);
          }
        }

        return NextResponse.json({ success: true, role });
      }

      default:
        return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
    }
  } catch (error: any) {
    console.error("Admin food orders API error:", error?.message || error);
    const raw = error?.message || "Internal server error";
    const userMessage = raw.includes("Failed query") || raw.includes("D1_ERROR")
      ? "Database temporarily unavailable. Please try again."
      : raw;
    return NextResponse.json({
      error: userMessage,
      ...(error?.requiresRefund ? { requiresRefund: true, refundAmount: error.refundAmount } : {}),
    }, { status: error?.status || (/Receiving bank|Selected receiving bank/.test(raw) ? 400 : 500) });
  }
}
