import { expect, test } from "@playwright/test";
import {
  SAMPLE_ORDER,
  defaultFoodOrdersResponse,
  loginAdmin,
  mockBluetoothTicketPrinter,
  mockAdminShell,
  openWalkinOrderDrawer,
  readMockBluetoothTicketPrinter,
} from "./helpers/foodMocks";

test.describe.configure({ timeout: 90_000 });

test("Summary defers item details until a card opens", async ({ page }) => {
  const { foodRequests } = await mockAdminShell(page);
  await loginAdmin(page);
  await expect(page.getByRole("heading", { name: /Order Summary/ })).toBeVisible();
  expect(foodRequests.filter((r) => r.action === "getOrderDetails")).toHaveLength(0);
  expect(foodRequests.find((r) => r.action === "getWalkinOrders")).toMatchObject({ includeItems: false, includeModifications: false });
  await openWalkinOrderDrawer(page);
  await expect.poll(() => foodRequests.some((r) => r.action === "getOrderDetails")).toBe(true);
});

test("Guest summary keeps the card total until mixed order details load", async ({ page }) => {
  const guest = { ...SAMPLE_ORDER, guestType: "hostel", checkinId: 7, guestName: "Mixed Guest" };
  const paid = { ...guest, id: 11, total: 0, paymentStatus: "paid" };
  const unpaid = [guest, { ...guest, id: 12 }];
  let attempts = 0;
  const { foodRequests } = await mockAdminShell(page, {
    onFoodOrders: (body) => {
      if (body.action === "getGuestsWithTabs") return { json: { guests: [
        { checkinId: 7, name: guest.guestName, contact: guest.guestPhone, tabTotal: 80000, orderCount: 2, latestOrderTime: guest.createdAt },
      ] } };
      if (body.action === "listOrders" && body.status === "all_history") return { json: { orders: [paid] } };
      if (body.action === "getGuestTab") return { json: { orders: unpaid } };
      if (body.action === "getOrderDetails") return ++attempts === 1
        ? { status: 503, json: { error: "Unavailable" } }
        : { json: { orders: [paid] } };
      return null;
    },
  });
  await loginAdmin(page);
  await page.getByRole("button", { name: "Fetch Paid Orders" }).click();
  await expect(page.getByRole("button", { name: "Hide Paid Orders" })).toBeVisible();
  const drawer = await openWalkinOrderDrawer(page, guest.guestName);
  await expect(drawer.getByRole("alert")).toBeVisible();
  await expect(drawer.getByText("₹800", { exact: true })).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Bill", exact: true })).toHaveCount(0);
  await drawer.getByRole("button", { name: "Retry details" }).click();
  await expect(drawer.locator("[data-order-id]")).toHaveCount(3);
  expect(foodRequests.filter((r) => r.action === "getOrderDetails").map((r) => r.orderIds))
    .toEqual([[11], [11]]);
  await expect(drawer.getByRole("button", { name: "Bill", exact: true })).toBeVisible();
});

test("Cancellation refreshes only remaining IDs and retries without repeating the cancellation", async ({ page }) => {
  let cancelled = false;
  let failRefresh = true;
  const remaining = { ...SAMPLE_ORDER, id: 12, orderNumber: "D265-12" };
  const { foodRequests } = await mockAdminShell(page, {
    onFoodOrders: (body) => {
      if (body.action === "cancelUnpaidOrder") {
        cancelled = true;
        return { json: { success: true } };
      }
      if (body.action === "getOrderDetails" && cancelled && failRefresh) {
        failRefresh = false;
        return { status: 503, json: { error: "Unavailable" } };
      }
      if (body.action === "getWalkinOrders" || body.action === "getOrderDetails") {
        return { json: { orders: cancelled ? [remaining] : [SAMPLE_ORDER, remaining] } };
      }
      return null;
    },
  });
  await loginAdmin(page);
  const drawer = await openWalkinOrderDrawer(page);
  await drawer.getByRole("button", { name: "Cancel order D265-10" }).click();
  await drawer.getByRole("button", { name: "Yes, cancel order" }).click();
  await expect(drawer.getByRole("alert")).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Bill", exact: true })).toHaveCount(0);
  await drawer.getByRole("button", { name: "Retry details" }).click();
  await expect(drawer.locator('[data-order-id="12"]')).toBeVisible();
  await expect(drawer.locator('[data-order-id="10"]')).toHaveCount(0);
  expect(foodRequests.filter((r) => r.action === "getOrderDetails").map((r) => r.orderIds))
    .toEqual([[10, 12], [12], [12]]);
  expect(foodRequests.filter((r) => r.action === "cancelUnpaidOrder")).toHaveLength(1);
});

test("Summary detail failure retries and caches a successful load on mobile", async ({ page }) => {
  let attempts = 0;
  const { foodRequests } = await mockAdminShell(page, {
    onFoodOrders: (body) => {
      if (body.action === "getOrderDetails" && ++attempts === 1) return { status: 503, json: { error: "Unavailable" } };
      return null;
    },
  });
  await loginAdmin(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const drawer = await openWalkinOrderDrawer(page);
  await drawer.getByRole("button", { name: "Retry details" }).click();
  await expect(drawer.locator('[data-order-id="10"]')).toBeVisible();
  expect(foodRequests.filter((r) => r.action === "getOrderDetails")).toHaveLength(2);
});

for (const stage of ["cart", "payment"]) {
  test(`Quick Sell cancels at ${stage} without saving`, async ({ page }) => {
    if (stage === "payment") await page.setViewportSize({ width: 384, height: 777 });
    const { foodRequests } = await mockAdminShell(page, {});
    await loginAdmin(page);
    await page.getByRole("button", { name: "Quick Sell", exact: true }).click();
    await page.getByText("Shampoo", { exact: true }).locator("../..").getByRole("button").click();
    if (stage === "payment") {
      await page.getByRole("button", { name: /Sell & Collect/ }).click();
      await page.getByRole("button", { name: "Cash", exact: true }).click();
    }
    await page.getByRole("button", { name: "Cancel", exact: true }).last().click();
    await expect(page.getByRole("heading", { name: /Order Summary/ })).toBeVisible();
    await expect(page.getByText("Quick sale saved unpaid")).toHaveCount(0);
    expect(foodRequests.filter(r => r.action === "placeOrderForGuest" || r.action === "markOrderPaid")).toHaveLength(0);
  });
}

test("Quick Sell payment failure retries the same order", async ({ page }) => {
  let payments = 0;
  const { foodRequests } = await mockAdminShell(page, {
    onFoodOrders: (body) => {
      if (body.action === "placeOrderForGuest") return { json: { success: true, orderId: 99, orderNumber: "Q-99", total: 21000 } };
      if (body.action === "markOrderPaid" && ++payments === 1) return { status: 503, json: { error: "Please retry" } };
      return null;
    },
  });
  await loginAdmin(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Quick Sell", exact: true }).click();
  await page.getByText("Shampoo", { exact: true }).locator("../..").getByRole("button").click();
  await page.getByRole("button", { name: /Sell & Collect/ }).click();
  await page.getByRole("button", { name: "Cash", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Quick sale payment", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: /Order Summary/ })).toBeVisible();
  expect(foodRequests.filter((r) => r.action === "placeOrderForGuest")).toHaveLength(1);
  expect(foodRequests.filter((r) => r.action === "markOrderPaid")).toHaveLength(2);
});

for (const entry of ["Quick Sell", "Place Order"]) {
  test(`${entry} reads one menu on demand and none on return`, async ({page}) => {
    const {foodRequests} = await mockAdminShell(page);
    const menus = () => foodRequests.filter(r=>r.action === "getMenu").length;
    await loginAdmin(page);
    if (entry === "Quick Sell") await page.setViewportSize({width:390,height:844});
    await expect(page.getByRole("button",{name:/Pawan test/})).toBeEnabled();
    expect(menus()).toBe(0);
    await page.getByRole("button",{name:entry,exact:true}).click();
    await expect(page.getByText("Shampoo",{exact:true})).toBeVisible();
    expect(menus()).toBe(1);
    await page.getByRole("button",{name:"Order Summary",exact:true}).click();
    await expect(page.getByRole("button",{name:/Pawan test/})).toBeEnabled();
    expect(menus()).toBe(1);
  });
}

test("Quick Sell recovers a failed menu without creating an order",async({page})=>{
  let failed = true;
  const {foodRequests} = await mockAdminShell(page, {
    onFoodOrders: body => body.action === "getMenu" && failed ? {status:503,json:{error:"offline"}} : null,
  });
  await loginAdmin(page);
  await page.getByRole("button",{name:"Quick Sell",exact:true}).click();
  await expect(page.getByText("Could not load the menu.")).toBeVisible();
  failed = false;
  await page.getByRole("button",{name:"Retry menu"}).click();
  await expect(page.getByText("Shampoo",{exact:true})).toBeVisible();
  expect(foodRequests.filter((r) => r.action === "placeOrderForGuest" || r.action === "markOrderPaid")).toHaveLength(0);
});

for (const method of ["Cash", "Online", "Split"] as const) {
  test(`Quick Sell collects ${method} without customer details`, async ({ page }) => {
    const { foodRequests } = await mockAdminShell(page, {
      onFoodOrders: (body) => body.action === "placeOrderForGuest"
        ? { json: { success: true, orderId: 99, orderNumber: "Q-99", total: 21000 } }
        : null,
    });
    await loginAdmin(page);
    await expect(page.getByRole("heading", { name: /Order Summary/ })).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: "Quick Sell", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Quick Sell" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByPlaceholder("Guest name", { exact: true })).toHaveCount(0);
    await page.getByText("Shampoo", { exact: true }).locator("../..").getByRole("button").click();
    await page.getByRole("button", { name: /Sell & Collect/ }).click();
    await expect(page.getByRole("heading", { name: "Record Payment" })).toBeVisible();
    await page.getByRole("button", { name: method === "Split" ? /Split$/ : method, exact: true }).click();
    if (method === "Split") await page.getByPlaceholder("0", { exact: true }).first().fill("100");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => foodRequests.some((r) => r.action === "markOrderPaid")).toBe(true);
    expect(foodRequests.filter(r => r.action === "placeOrderForGuest")).toHaveLength(1);
    expect(foodRequests.filter(r => r.action === "markOrderPaid")).toHaveLength(1);
    expect(foodRequests.find((r) => r.action === "placeOrderForGuest")).toMatchObject({ quickSale: true });
    expect(foodRequests.find((r) => r.action === "markOrderPaid")).toMatchObject({ orderIds: [99], paymentMethod: method.toLowerCase() });
  });
}

test("Payment History loads every page in the selected date range", async ({ page }) => {
  const historyOrders = Array.from({ length: 201 }, (_, index) => ({
    ...SAMPLE_ORDER,
    id: 1_000 + index,
    orderNumber: `D278-${index + 1}`,
    guestName: `History guest ${index + 1}`,
    createdAt: "2026-10-05T06:00:00.000Z",
  }));
  const { foodRequests } = await mockAdminShell(page, {
    permissions: { canViewFoodOrders: true, canViewFoodTabs: true, canMarkPaid: true },
    onFoodOrders: (body) => {
      if (body.action === "listOrders" && body.status === "all_history" && !body.paymentStatus) {
        const offset = Number(body.offset || 0);
        return { json: { orders: historyOrders.slice(offset, offset + 200) } };
      }
      return null;
    },
  });
  await loginAdmin(page);
  await page.getByRole("button", { name: "Payment History", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Payment History" })).toBeVisible();
  await expect(page.getByText("201 orders · 201 guests")).toBeVisible();

  const historyRequests = () => foodRequests.filter((request) => request.action === "listOrders" && request.status === "all_history" && !request.paymentStatus);
  expect(historyRequests()).toEqual(expect.arrayContaining([
    expect.objectContaining({ limit: 200, offset: 0, includeItems: false, includeModifications: false }),
    expect.objectContaining({ limit: 200, offset: 200, includeItems: false, includeModifications: false }),
  ]));

  const requestsBeforeRangeChange = historyRequests().length;
  await page.getByRole("button", { name: "15 days", exact: true }).click();
  await expect.poll(() => historyRequests().slice(requestsBeforeRangeChange).some((request) => request.offset === 200)).toBe(true);
});

test("Order Summary cash pay records markOrderPaid", async ({ page }) => {
  const { foodRequests } = await mockAdminShell(page, {
    permissions: { canViewFoodOrders: true, canViewFoodTabs: true, canMarkPaid: true },
  });
  await loginAdmin(page);
  const drawer = await openWalkinOrderDrawer(page);
  await drawer.getByRole("button", { name: "Bill" }).click();
  await expect(drawer.getByText("Unpaid bill")).toBeVisible();
  await drawer.getByRole("button", { name: /Pay · ₹/ }).click();
  await expect(page.getByRole("heading", { name: "Record Payment" })).toBeVisible();
  await page.getByRole("button", { name: "Cash", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => foodRequests.filter((r) => r.action === "markOrderPaid")).toHaveLength(1);
  expect(foodRequests.find((r) => r.action === "markOrderPaid")).toMatchObject({
    orderIds: [10],
    paymentMethod: "cash",
  });
});

test("Admin Order Summary prints Kannada as an ESC/POS image kitchen-ticket line when enabled", async ({ page }) => {
  await mockBluetoothTicketPrinter(page);
  const order = {
    ...SAMPLE_ORDER,
    status: "placed",
    items: [
      { ...SAMPLE_ORDER.items[0], itemName: "Aloo Paratha" },
      { ...SAMPLE_ORDER.items[0], id: 21, menuItemId: 5, itemName: "Veg Fried Rice" },
    ],
  };
  await mockAdminShell(page, {
    permissions: { canViewFoodOrders: true, canViewFoodTabs: true },
    onFoodOrders: (body) => {
      if (body.action === "getMenu") {
        return {
          json: {
            categories: [{ id: 1, name: "Snacks", discountExempt: 0 }],
            items: [
              { id: 4, categoryId: 1, name: "Aloo Paratha", nameKannada: "ಆಲೂ ಪರಾಠ", description: "", price: 20000, priceText: "", tags: "[]", isAvailable: 1 },
              { id: 5, categoryId: 1, name: "Veg Fried Rice", nameKannada: "ವೆಜ್ ಫ್ರೈಡ್ ರೈಸ್", description: "", price: 20000, priceText: "", tags: "[]", isAvailable: 1 },
            ],
            paymentHistoryDays: 7,
            kannadaPrint: true,
          },
        };
      }
      return { json: defaultFoodOrdersResponse(body, order) };
    },
  });

  await loginAdmin(page);
  const drawer = await openWalkinOrderDrawer(page);
  await drawer.locator('[data-order-id="10"] button[title="Print kitchen ticket"]').click();
  await expect.poll(async () => {
    const bytes = (await readMockBluetoothTicketPrinter(page)).chunks.flat();
    return bytes.length >= 3 && bytes.slice(-3).every((byte) => byte === 0x0a);
  }).toBe(true);
  const ticket = await readMockBluetoothTicketPrinter(page);
  const bytes = ticket.chunks.flat();
  expect(ticket.renderedText).toContain("ಆಲೂ ಪರಾಠ");
  const imageStart = bytes.findIndex((byte, index) => byte === 0x1b && bytes[index + 1] === 0x2a && bytes[index + 2] === 0x21);
  expect(imageStart).toBeGreaterThanOrEqual(0);
  let afterKannada = imageStart;
  let hasInk = false;
  while (bytes[afterKannada] === 0x1b && bytes[afterKannada + 1] === 0x2a && bytes[afterKannada + 2] === 0x21) {
    const imageLength = (bytes[afterKannada + 3] + bytes[afterKannada + 4] * 256) * 3;
    hasInk ||= bytes.slice(afterKannada + 5, afterKannada + 5 + imageLength).some(Boolean);
    afterKannada += 5 + imageLength;
    expect(bytes[afterKannada]).toBe(0x0a);
    afterKannada += 1;
  }
  expect(hasInk).toBe(true);
  const nextItem = Array.from(new TextEncoder().encode("  2x Veg Fried Rice"));
  expect(Array.from(bytes.slice(afterKannada, afterKannada + 3))).toEqual([0x1b, 0x45, 1]);
  expect(Array.from(bytes.slice(afterKannada + 3, afterKannada + 3 + nextItem.length))).toEqual(nextItem);
});

test("Admin Order Summary omits Kannada image data when kitchen-ticket Kannada is disabled", async ({ page }) => {
  await mockBluetoothTicketPrinter(page);
  const order = {
    ...SAMPLE_ORDER,
    status: "placed",
    items: [{ ...SAMPLE_ORDER.items[0], itemName: "Aloo Paratha" }],
  };
  await mockAdminShell(page, {
    permissions: { canViewFoodOrders: true, canViewFoodTabs: true },
    onFoodOrders: (body) => body.action === "getMenu"
      ? {
        json: {
          categories: [{ id: 1, name: "Snacks", discountExempt: 0 }],
          items: [{ id: 4, categoryId: 1, name: "Aloo Paratha", nameKannada: "ಆಲೂ ಪರಾಠ", description: "", price: 20000, priceText: "", tags: "[]", isAvailable: 1 }],
          paymentHistoryDays: 7,
          kannadaPrint: false,
        },
      }
      : { json: defaultFoodOrdersResponse(body, order) },
  });

  await loginAdmin(page);
  const drawer = await openWalkinOrderDrawer(page);
  await drawer.locator('[data-order-id="10"] button[title="Print kitchen ticket"]').click();
  await expect.poll(async () => {
    const bytes = (await readMockBluetoothTicketPrinter(page)).chunks.flat();
    return bytes.length >= 3 && bytes.slice(-3).every((byte) => byte === 0x0a);
  }).toBe(true);
  const ticket = await readMockBluetoothTicketPrinter(page);
  const bytes = ticket.chunks.flat();
  expect(ticket.renderedText).not.toContain("ಆಲೂ ಪರಾಠ");
  expect(bytes.some((byte, index) => byte === 0x1b && bytes[index + 1] === 0x2a && bytes[index + 2] === 0x21)).toBe(false);
});

test("Order Summary discount applies via Apply Discount", async ({ page }) => {
  page.on("dialog", (dialog) => dialog.accept());
  const { foodRequests } = await mockAdminShell(page, {
    permissions: { canViewFoodOrders: true, canViewFoodTabs: true, canMarkPaid: true, canApplyFoodDiscounts: true },
  });
  await loginAdmin(page);
  const drawer = await openWalkinOrderDrawer(page);
  await drawer.getByRole("button", { name: "Bill" }).click();
  await expect(drawer.getByText("Unpaid bill")).toBeVisible();
  const discountBtn = drawer.getByRole("button", { name: /^Discount/ });
  await discountBtn.scrollIntoViewIfNeeded();
  await discountBtn.click();
  await expect(page.getByRole("heading", { name: "Bill Adjustment" })).toBeVisible({ timeout: 10_000 });
  const discountModal = page.locator("div.fixed.inset-0").filter({ has: page.getByRole("heading", { name: "Bill Adjustment" }) });
  await expect(discountModal.getByRole("button", { name: "Fixed Amount" })).toHaveClass(/border-purple-600/);
  await discountModal.getByRole("button", { name: "Percentage" }).click();
  await discountModal.getByPlaceholder("0").fill("101");
  await expect(discountModal.getByText("max discount % can be 100 itself.")).toBeVisible();
  await expect(discountModal.getByRole("button", { name: "Apply Discount" })).toBeDisabled();
  await discountModal.getByPlaceholder("0").fill("10");
  await discountModal.locator("select").selectOption("Complimentary");
  await discountModal.getByRole("button", { name: "Apply Discount" }).click();
  await expect.poll(() => foodRequests.filter((r) => r.action === "applyDiscount")).toHaveLength(1);
  expect(foodRequests.find((r) => r.action === "applyDiscount")?.orderIds).toEqual([10]);
});

test("admin records revenue lost separately from a discount", async ({ page }) => {
  const partiallyPaid = { ...SAMPLE_ORDER, total: 120000, subtotal: 120000, amountPaid: 100000, paymentStatus: "partial" as const };
  const { foodRequests } = await mockAdminShell(page, {
    permissions: { canViewFoodOrders: true, canViewFoodTabs: true, canMarkPaid: true, canApplyFoodDiscounts: true },
    onFoodOrders: (body) => {
      if (body.action === "getWalkinOrders" || body.action === "getOrderDetails") return { json: { orders: [partiallyPaid] } };
      if (body.action === "listOrders" && body.status === "all_history") return { json: { orders: [partiallyPaid] } };
      return null;
    },
  });
  await loginAdmin(page);
  const drawer = await openWalkinOrderDrawer(page);
  await drawer.getByRole("button", { name: "Bill" }).click();
  await drawer.getByRole("button", { name: /^Discount/ }).click();
  const modal = page.locator("div.fixed.inset-0").filter({ has: page.getByRole("heading", { name: "Bill Adjustment" }) });
  await modal.getByRole("button", { name: "Revenue Lost" }).click();
  await modal.locator('input[name="writeOffAmount"]').fill("200");
  await modal.getByRole("button", { name: "Record Revenue Lost" }).click();
  await expect.poll(() => foodRequests.filter((r) => r.action === "writeOffRevenue")).toHaveLength(1);
  expect(foodRequests.find((r) => r.action === "writeOffRevenue")).toMatchObject({ orderIds: [10], amountPaise: 20000, reason: "Guest unreachable" });
});

test("manager cannot see the Revenue Lost tab", async ({ page }) => {
  await mockAdminShell(page, {
    role: "manager",
    permissions: { canViewFoodOrders: true, canViewFoodTabs: true, canMarkPaid: true, canApplyFoodDiscounts: true },
  });
  await loginAdmin(page);
  const drawer = await openWalkinOrderDrawer(page);
  await drawer.getByRole("button", { name: "Bill" }).click();
  await drawer.getByRole("button", { name: /^Discount/ }).click();
  const modal = page.locator("div.fixed.inset-0").filter({ has: page.getByRole("heading", { name: "Bill Adjustment" }) });
  await expect(modal.getByRole("button", { name: "Revenue Lost" })).toHaveCount(0);
});

test("Order Summary Remove Discount clears zero-collection discounts", async ({ page }) => {
  const discounted = {
    ...SAMPLE_ORDER,
    discount: 20000,
    discountReason: "Complimentary",
    discountBy: "timo",
    subtotal: 0,
    tax: 0,
    total: 0,
    amountPaid: 0,
    paymentStatus: "paid" as const,
  };
  const { foodRequests } = await mockAdminShell(page, {
    permissions: { canViewFoodOrders: true, canViewFoodTabs: true, canMarkPaid: true, canApplyFoodDiscounts: true },
    onFoodOrders: (body) => {
      if (body.action === "getWalkinOrders") return { json: { orders: [] } };
      if (body.action === "getOrderDetails") return { json: { orders: [discounted] } };
      if (body.action === "listOrders" && body.status === "all_history") return { json: { orders: [discounted] } };
      return null;
    },
  });
  await loginAdmin(page);
  await page.getByRole("button", { name: "Fetch Paid Orders" }).click();
  await expect(page.getByRole("button", { name: "Hide Paid Orders" })).toBeVisible();
  const drawer = await openWalkinOrderDrawer(page);
  await drawer.getByRole("button", { name: "Bill" }).click();
  await expect(drawer.getByRole("button", { name: /^Discount/ })).toBeVisible({ timeout: 10_000 });
  await drawer.getByRole("button", { name: /^Discount/ }).click();
  await expect(page.getByRole("heading", { name: "Bill Adjustment" })).toBeVisible({ timeout: 10_000 });
  const discountModal = page.locator("div.fixed.inset-0").filter({ has: page.getByRole("heading", { name: "Bill Adjustment" }) });
  await discountModal.getByRole("button", { name: "Remove Discount" }).click();
  await expect.poll(() => foodRequests.filter((r) => r.action === "removeDiscount")).toHaveLength(1);
  expect(foodRequests.find((r) => r.action === "removeDiscount")).toMatchObject({ orderIds: [10] });
});

test("Order More keeps Ordering for guest on Place Order", async ({ page }) => {
  await mockAdminShell(page, {
    permissions: { canViewFoodOrders: true, canViewFoodTabs: true, canPlaceOrders: true, canMarkPaid: true },
  });
  await loginAdmin(page);
  const drawer = await openWalkinOrderDrawer(page);
  await drawer.getByRole("button", { name: "Order More" }).click();
  await expect(page.getByRole("heading", { name: "Place Order" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Ordering for")).toBeVisible();
  await expect(page.getByText("Pawan test").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Change guest" })).toBeVisible();
});

test("void line item stages cancel then saveOrderEdits", async ({ page }) => {
  const { foodRequests } = await mockAdminShell(page, {
    permissions: {
      canViewFoodOrders: true,
      canViewFoodTabs: true,
      canEditFoodOrders: true,
      canVoidFoodOrders: true,
    },
  });
  await loginAdmin(page);
  const drawer = await openWalkinOrderDrawer(page);
  const orderCard = drawer.locator('[data-order-id="10"]');
  await orderCard.getByRole("button", { name: "Edit food items for D265-10" }).click();
  await orderCard.locator('[title="Cancel item"]').click();
  await expect(orderCard.getByText(/Cancel "Shampoo"\?/)).toBeVisible();
  await orderCard.getByRole("button", { name: "Wrong order", exact: true }).click();
  await orderCard.getByRole("button", { name: "Cancel Item" }).last().click();
  await orderCard.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => foodRequests.filter((r) => r.action === "saveOrderEdits")).toHaveLength(1);
  const save = foodRequests.find((r) => r.action === "saveOrderEdits");
  expect(save).toMatchObject({ orderId: 10 });
  expect(JSON.stringify(save?.changes || [])).toMatch(/quantity.:0|quantity":0/);
});

for (const qrMode of ["static", "razorpay_test", "razorpay_live"] as const) {
  test(`Set price persists and opens Bill in ${qrMode} mode`, async ({ page }) => {
    let finalized = false;
    const pending = {
      ...SAMPLE_ORDER,
      total: 0,
      subtotal: 0,
      paymentStatus: "paid" as const,
      items: [{ ...SAMPLE_ORDER.items[0], itemPrice: 0, lineTotal: 0, pricingStatus: "pending" }],
    };
    const priced = {
      ...pending,
      total: 500,
      subtotal: 500,
      paymentStatus: "pending" as const,
      items: [{ ...pending.items[0], itemPrice: 500, lineTotal: 1000, pricingStatus: "fixed", notes: "Market" }],
    };
    const { foodRequests, foodPaymentRequests } = await mockAdminShell(page, {
      permissions: { canViewFoodOrders: true, canViewFoodTabs: true, canEditFoodOrders: true, canGenerateFoodBills: true },
      onAdminFood: (body) => body.action === "getBillBranding"
        ? { json: { settings: { food_bill_qr_mode: qrMode } } }
        : null,
      onFoodPayments: (body) => body.action === "ensureFoodQr"
        ? { json: { attempt: { id: "attempt-e2e", state: "active", imageUrl: "https://example.com/qr.png", amountPaise: 500, paymentMethodLabel: "Pay exact amount via UPI" } } }
        : { json: { success: true } },
      onFoodOrders: (body) => {
        if (body.action === "setFoodOrderItemPrice") {
          expect(body).toMatchObject({ orderId: 10, orderItemId: 20, price: 500, label: "Market" });
          finalized = true;
          return { json: { success: true, total: 500 } };
        }
        return { json: defaultFoodOrdersResponse(body, finalized ? priced : pending) };
      },
    });

    await loginAdmin(page);
    const drawer = await openWalkinOrderDrawer(page);
    await drawer.getByRole("button", { name: "Bill" }).click();
    await expect(drawer.getByText(/set price before opening bill/i)).toBeVisible();
    await drawer.getByRole("button", { name: "Set price" }).click();
    await page.getByLabel("Price per unit (₹)").fill("5");
    await page.getByRole("button", { name: "Market", exact: true }).click();
    await page.getByRole("button", { name: "Save price" }).click();
    await expect.poll(() => foodRequests.filter((request) => request.action === "setFoodOrderItemPrice")).toHaveLength(1);
    await expect(drawer.getByText(/set price before opening bill/i)).toHaveCount(0);
    await expect(drawer.getByRole("button", { name: "Set price" })).toHaveCount(0);
    await drawer.getByRole("button", { name: "Bill" }).click();
    await expect(drawer.getByText("Unpaid bill")).toBeVisible();
    if (qrMode === "static") {
      await expect.poll(() => foodPaymentRequests.filter((request) => request.action === "ensureFoodQr")).toHaveLength(0);
    } else {
      await expect.poll(() => foodPaymentRequests.filter((request) => request.action === "ensureFoodQr")).toHaveLength(1);
      expect(foodPaymentRequests.find((request) => request.action === "ensureFoodQr")).toMatchObject({ orderIds: [10] });
    }
  });

  test(`Set price failure keeps the pending-price block in ${qrMode} mode`, async ({ page }) => {
    const pending = {
      ...SAMPLE_ORDER,
      total: 0,
      subtotal: 0,
      paymentStatus: "paid" as const,
      items: [{ ...SAMPLE_ORDER.items[0], itemPrice: 0, lineTotal: 0, pricingStatus: "pending" }],
    };
    const { foodRequests, foodPaymentRequests } = await mockAdminShell(page, {
      permissions: { canViewFoodOrders: true, canViewFoodTabs: true, canEditFoodOrders: true, canGenerateFoodBills: true },
      onAdminFood: (body) => body.action === "getBillBranding"
        ? { json: { settings: { food_bill_qr_mode: qrMode } } }
        : null,
      onFoodOrders: (body) => body.action === "setFoodOrderItemPrice"
        ? { status: 409, json: { error: "Already paid via Razorpay" } }
        : { json: defaultFoodOrdersResponse(body, pending) },
    });

    await loginAdmin(page);
    const drawer = await openWalkinOrderDrawer(page);
    await drawer.getByRole("button", { name: "Set price" }).click();
    await page.getByLabel("Price per unit (₹)").fill("5");
    await page.getByRole("button", { name: "Save price" }).click();
    await expect.poll(() => foodRequests.filter((request) => request.action === "setFoodOrderItemPrice")).toHaveLength(1);
    await expect(page.getByRole("heading", { name: "Set final price" })).toBeVisible();
    await expect(drawer.getByRole("button", { name: "Set price" })).toBeVisible();
    await expect(drawer.getByText(/set price before opening bill/i)).toBeVisible();
    await expect.poll(() => foodPaymentRequests.filter((request) => request.action === "ensureFoodQr")).toHaveLength(0);
  });
}

test("incomplete order banner is shown when items are missing", async ({ page }) => {
  const incomplete = {
    ...SAMPLE_ORDER,
    items: [] as typeof SAMPLE_ORDER.items,
    status: "placed",
  };
  await mockAdminShell(page, {
    permissions: { canViewFoodOrders: true, canViewFoodTabs: true, canVoidFoodOrders: true },
    onFoodOrders: (body) => ({ json: defaultFoodOrdersResponse(body, incomplete) }),
  });
  await loginAdmin(page);
  const drawer = await openWalkinOrderDrawer(page);
  await expect(drawer.getByText(/This order has no line items \(create failed\)/i)).toBeVisible();
});

test("payment method save preserves payment status", async ({ page }) => {
  const paid = {
    ...SAMPLE_ORDER,
    amountPaid: 40000,
    paymentStatus: "paid",
    paymentMethod: "cash",
    cashReceived: 40000,
  };
  const { foodRequests } = await mockAdminShell(page, {
    permissions: { canViewFoodOrders: true, canViewFoodTabs: true, canMarkPaid: true },
    onFoodOrders: (body) => {
      if (body.action === "getWalkinOrders") return { json: { orders: [] } };
      if (body.paidSummary) return { json: { orders: [paid] } };
      return { json: defaultFoodOrdersResponse(body, paid) };
    },
  });
  await loginAdmin(page);
  await page.getByRole("button", { name: "Fetch Paid Orders" }).click();
  await expect(page.getByRole("button", { name: "Hide Paid Orders" })).toBeVisible();
  const drawer = await openWalkinOrderDrawer(page);
  await drawer.getByRole("button", { name: "Edit payment for D265-10" }).click();
  await expect(page.getByRole("heading", { name: "Edit payment method" })).toBeVisible();
  await page.getByRole("button", { name: "Save method" }).click();
  await expect.poll(() => foodRequests.filter((r) => r.action === "updatePaymentDetails")).toHaveLength(1);
  const update = foodRequests.find(r => r.action === "updatePaymentDetails");
  expect(update).toMatchObject({ orderId: 10, paymentMethod: "cash", cashReceived: 40000 });
  expect(update).not.toHaveProperty("paymentStatus");
});

test("Combined Bill preview and cash pay", async ({ page }) => {
  const { foodRequests } = await mockAdminShell(page, {
    permissions: {
      canViewFoodOrders: true,
      canViewFoodTabs: true,
      canGenerateFoodBills: true,
      canMarkPaid: true,
    },
  });
  await loginAdmin(page);
  await page.getByRole("button", { name: "Combined Bill", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Combined Bill" })).toBeVisible();
  await page.getByRole("checkbox", { name: /Pawan test/ }).check();
  await page.getByRole("button", { name: /Preview Combined Bill/ }).click();
  await expect(page.getByRole("heading", { name: "Bill Preview" })).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => foodRequests.some((r) => r.action === "getCombinedBill")).toBe(true);
  await page.getByRole("button", { name: /Pay · ₹/ }).click();
  await expect(page.getByRole("heading", { name: "Record Payment" })).toBeVisible();
  await page.getByRole("button", { name: "Cash", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => foodRequests.filter((r) => r.action === "markOrderPaid")).toHaveLength(1);
});

for (const scenario of [
  {
    name: "static mode keeps the configured static QR without minting Razorpay",
    mode: "static" as const,
    expectEnsure: false,
    caption: "PhonePe static QR",
  },
  {
    name: "Razorpay mode mints an exact-total QR for the combined orders",
    mode: "razorpay_live" as const,
    expectEnsure: true,
    caption: "Razorpay UPI · exact amount",
  },
  {
    name: "Razorpay failure visibly falls back to the configured static QR",
    mode: "razorpay_live" as const,
    expectEnsure: true,
    caption: "Razorpay unavailable · PhonePe static QR",
    ensureError: true,
  },
] as const) {
  test(`Combined Bill QR: ${scenario.name}`, async ({ page }) => {
    const { foodPaymentRequests } = await mockAdminShell(page, {
      permissions: { canViewFoodOrders: true, canViewFoodTabs: true, canGenerateFoodBills: true },
      onAdminFood: (body) => body.action === "getBillBranding"
        ? {
          json: {
            settings: {
              food_bill_qr_mode: scenario.mode,
              food_bill_payment_qr_url: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
              food_bill_upi_id: "goko@ybl",
            },
          },
        }
        : null,
      onFoodPayments: (body) => body.action === "ensureFoodQr"
        ? scenario.ensureError
          ? { status: 503, json: { error: "Razorpay is unavailable" } }
          : {
            json: {
              attempt: {
                attemptId: "11111111-2222-3333-4444-555555555555",
                state: "active",
                upiIntent: "upi://pay?pa=goko.razorpay@hdfcbank&am=400.00&cu=INR",
                amountPaise: 40000,
                closeBy: "2099-01-01T00:00:00.000Z",
              },
            },
          }
        : null,
    });
    await loginAdmin(page);
    await page.getByRole("button", { name: "Combined Bill", exact: true }).click();
    await page.getByRole("checkbox", { name: /Pawan test/ }).check();
    await page.getByRole("button", { name: /Preview Combined Bill/ }).click();

    await expect(page.getByRole("heading", { name: "Bill Preview" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(scenario.caption)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Pay ₹400\.00 via UPI/)).toBeVisible();
    if (scenario.expectEnsure) {
      await expect.poll(() => foodPaymentRequests.filter((r) => r.action === "ensureFoodQr").length).toBe(1);
      expect(foodPaymentRequests.find((r) => r.action === "ensureFoodQr")).toMatchObject({ orderIds: [10] });
    } else {
      expect(foodPaymentRequests.filter((r) => r.action === "ensureFoodQr")).toHaveLength(0);
    }
  });
}

test("Combined Bill QR keeps an actionable session error beside the labelled static fallback and retries", async ({ page }) => {
  const { foodPaymentRequests } = await mockAdminShell(page, {
    permissions: { canViewFoodOrders: true, canViewFoodTabs: true, canGenerateFoodBills: true },
    onAdminFood: (body) => body.action === "getBillBranding" ? {
      json: { settings: {
        food_bill_qr_mode: "razorpay_live",
        food_bill_payment_qr_url: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
        food_bill_upi_id: "goko@ybl",
      } },
    } : null,
    onFoodPayments: (body, requests) => body.action === "ensureFoodQr"
      ? requests.filter((request) => request.action === "ensureFoodQr").length === 1
        ? { status: 401, json: { error: "Unauthorized" } }
        : { json: { attempt: {
          attemptId: "11111111-2222-3333-4444-555555555555", state: "active",
          upiIntent: "upi://pay?pa=goko.razorpay@hdfcbank&am=400.00&cu=INR", amountPaise: 40000,
          closeBy: "2099-01-01T00:00:00.000Z",
        } } }
      : null,
  });
  await loginAdmin(page);
  await page.getByRole("button", { name: "Combined Bill", exact: true }).click();
  await page.getByRole("checkbox", { name: /Pawan test/ }).check();
  await page.getByRole("button", { name: /Preview Combined Bill/ }).click();
  await expect(page.getByText("PhonePe static QR")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Your admin session expired. Sign in again to create a Razorpay QR.")).toBeVisible();
  await page.getByRole("button", { name: "Retry Razorpay QR" }).click();
  await expect.poll(() => foodPaymentRequests.filter((request) => request.action === "ensureFoodQr")).toHaveLength(2);
  await expect(page.getByText("Razorpay UPI · exact amount")).toBeVisible();
});

test("Combined Bill PDF reuses the preview branding without a second authenticated branding request", async ({ page }) => {
  const { adminFoodRequests } = await mockAdminShell(page, {
    permissions: { canViewFoodOrders: true, canViewFoodTabs: true, canGenerateFoodBills: true },
    onAdminFood: (body) => body.action === "getBillBranding" ? {
      json: { settings: {
        food_bill_qr_mode: "static",
        food_bill_hostel_name: "Goko Hostel",
        food_bill_payment_qr_url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADElEQVR42mNk+M/wHwAF/gL+VDbf9QAAAABJRU5ErkJggg==",
        food_bill_upi_id: "goko@ybl",
      } },
    } : null,
  });
  await loginAdmin(page);
  await page.getByRole("button", { name: "Combined Bill", exact: true }).click();
  await page.getByRole("checkbox", { name: /Pawan test/ }).check();
  await page.getByRole("button", { name: /Preview Combined Bill/ }).click();
  await expect(page.getByRole("heading", { name: "Bill Preview" })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => adminFoodRequests.filter((request) => request.action === "getBillBranding")).toHaveLength(1);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download PDF" }).click();
  await download;
  expect(adminFoodRequests.filter((request) => request.action === "getBillBranding")).toHaveLength(1);
});

test("RBAC hides pay, cancel, combined, and place when keys missing", async ({ page }) => {
  await mockAdminShell(page, {
    role: "staff",
    permissions: { canViewFoodOrders: true, canViewFoodTabs: true },
  });
  await loginAdmin(page);
  await expect(page.getByRole("button", { name: "Order Summary", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Place Order", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Combined Bill", exact: true })).toHaveCount(0);
  const drawer = await openWalkinOrderDrawer(page);
  await expect(drawer.getByRole("button", { name: "Cancel order D265-10" })).toHaveCount(0);
  await drawer.getByRole("button", { name: "Bill" }).click();
  await expect(drawer.getByRole("button", { name: /Pay · ₹/ })).toHaveCount(0);
  await expect(drawer.getByRole("button", { name: "Discount", exact: true })).toHaveCount(0);
});

test("RBAC 403 on saveOrderEdits surfaces when staff cannot edit", async ({ page }) => {
  const { foodRequests } = await mockAdminShell(page, {
    role: "staff",
    permissions: { canViewFoodOrders: true, canViewFoodTabs: true, canEditFoodOrders: false },
    onFoodOrders: (body, requests) => {
      if (body.action === "saveOrderEdits") {
        return {
          status: 403,
          json: {
            error: "Missing permission: need Edit food orders (canEditFoodOrders).",
            code: "permission_denied",
            requiredPermissions: ["canEditFoodOrders"],
            howToFix: "Ask an admin to enable this permission under Management → Users.",
          },
        };
      }
      return { json: defaultFoodOrdersResponse(body) };
    },
  });
  await loginAdmin(page);
  const drawer = await openWalkinOrderDrawer(page);
  const orderCard = drawer.locator('[data-order-id="10"]');
  await orderCard.getByRole("button", { name: "Edit food items for D265-10" }).click();
  await orderCard.getByRole("button", { name: "+" }).click();
  await orderCard.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => foodRequests.filter((r) => r.action === "saveOrderEdits")).toHaveLength(1);
  await expect(page.getByText(/Save order edits|Missing permission|canEditFoodOrders|Management → Users/i)).toBeVisible({ timeout: 10_000 });
});

test("Menu Management add item and add stock", async ({ page }) => {
  const { adminFoodRequests } = await mockAdminShell(page, {
    permissions: {
      canViewMenu: true,
      canManageMenuItems: true,
      canManageInventory: true,
      canManageMenuCategories: true,
    },
  });
  await loginAdmin(page, "management&tab=menu");
  await expect(page.getByRole("heading", { name: "Menu Management" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Add Item" }).click();
  await expect(page.getByRole("heading", { name: "Add Item" })).toBeVisible();
  await page.getByPlaceholder("e.g. Masala Dosa").fill("E2E Idli");
  await page.locator('input[type="number"][min="0"]').first().fill("80");
  await page.locator("div").filter({ has: page.getByRole("heading", { name: "Add Item" }) }).getByRole("button", { name: "Add", exact: true }).click();
  await expect.poll(() => adminFoodRequests.filter((r) => r.action === "addMenuItem")).toHaveLength(1);

  await page.getByRole("button", { name: "Add Stock" }).first().click();
  await page.getByPlaceholder("Qty").fill("5");
  await page.getByTitle("Confirm").click();
  await expect.poll(() => adminFoodRequests.filter((r) => r.action === "addStock")).toHaveLength(1);
});

test("Active Orders advances kitchen status via updateStatus", async ({ page }) => {
  const { kitchenRequests } = await mockAdminShell(page, {
    permissions: { canViewFoodOrders: true, canEditFoodOrders: true },
  });
  await loginAdmin(page);
  await page.getByRole("button", { name: "Active Orders", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Kitchen" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("D270-1").first()).toBeVisible();
  await page.getByRole("button", { name: "START PREPARING" }).first().click();
  await expect.poll(() => kitchenRequests.filter((r) => r.action === "updateStatus")).toHaveLength(1);
  expect(kitchenRequests.find((r) => r.action === "updateStatus")).toMatchObject({
    orderId: 42,
    status: "preparing",
    scope: "admin",
  });
});

for (const width of [320, 390, 768, 1366]) {
  test(`Menu Management search and layout at ${width}px`, async ({ page }) => {
    const edit = width !== 320;
    const { adminFoodRequests } = await mockAdminShell(page, {
      role: edit ? "admin" : "staff",
      permissions: {
        canViewMenu: true,
        canViewManagement: true,
        canManageMenuItems: edit,
        canManageMenuCategories: edit,
        canToggleMenuAvailability: edit,
      },
    });
    await loginAdmin(page, "management&tab=menu", { width, height: 844 });
    await page.getByLabel("Filter menu by category").selectOption("1");
    const search = page.getByLabel("Search menu items");
    const item = page.locator('[data-item-id="41"]');
    await expect(item).toBeVisible();
    expect(adminFoodRequests).toContainEqual(expect.objectContaining({ action: "getMenuItems" }));
    await expect(page.getByRole("button", { name: "Mark all unavailable" })).toHaveCount(edit ? 1 : 0);
    await expect(page.getByRole("button", { name: "Add Item" })).toHaveCount(edit ? 1 : 0);
    const checkWidth = async () => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    };
    await checkWidth();
    await search.click({ position: { x: 16, y: 20 } });
    await expect(search).toBeFocused();
    expect((await search.boundingBox())!.width).toBeGreaterThan(180);
    await search.fill(" SOAp ");
    await expect(item).toBeVisible();
    await search.fill("absent");
    await expect(page.getByText("No menu items match your search.")).toBeVisible();
    await search.clear();
    await expect(item).toBeVisible();
    await expect(page.getByLabel("Filter menu by category")).toHaveValue("1");
    await page.getByTitle("Card view", { exact: true }).last().click();
    await item.getByRole("button").first().click();
    await checkWidth();
    await page.getByTitle("Table view", { exact: true }).last().click();
    await expect(page.locator('tr[data-item-id="41"]')).toBeVisible();
    await checkWidth();
  });
}
