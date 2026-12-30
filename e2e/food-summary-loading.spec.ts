import { expect, test } from "@playwright/test";
import { mockAdminShell, loginAdmin, SAMPLE_ORDER } from "./helpers/foodMocks";

const guest = { ...SAMPLE_ORDER, guestType: "hostel", checkinId: 7, guestName: "Hostel fixture" };
const summary = {
  name: guest.guestName,
  checkinId: 7,
  tabTotal: guest.total,
  orderCount: 1,
  latestOrderTime: guest.createdAt,
};
const paid = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    ...SAMPLE_ORDER,
    id: 200 + i,
    guestName: "Recent fixture",
    paymentStatus: "paid",
    amountPaid: SAMPLE_ORDER.total,
    items: [],
  }));

for (const width of [390, 768, 1280]) {
  test(`open balances need no paid reads at ${width}px, including refresh and scroll`, async ({ page }) => {
    const { foodRequests } = await mockAdminShell(page, {
      onFoodOrders: body => {
        if (body.action === "getGuestsWithTabs") return { json: { guests: [{ ...summary, tabTotal: 50000, openPaidAmount: 30000 }] } };
        if (body.action === "getGuestTab") return { json: { orders: [{ ...guest, total: 80000, amountPaid: 30000, paymentStatus: "partial" }] } };
        if (body.action === "getWalkinOrders") return { json: { orders: [{ ...SAMPLE_ORDER, amountPaid: 25000, amountRefunded: 5000, createdAt: "2020-01-01", paymentStatus: "partial" }] } };
        return null;
      },
    });
    await loginAdmin(page);
    await page.setViewportSize({ width, height: 844 });
    const card = page.getByRole("button", { name: /Hostel fixture/ });
    await expect(card).toBeEnabled();
    await expect(card).toContainText("₹300 paid");
    await expect(card).toContainText("₹500 unpaid");
    await expect(page.getByRole("button", { name: /Pawan test/ })).toContainText("₹200 unpaid");
    const fetch = page.getByRole("button", { name: "Fetch Paid Orders" });
    await fetch.scrollIntoViewIfNeeded();
    await page.getByRole("button", { name: "Refresh", exact: true }).first().click();
    await expect(card).toBeEnabled();
    await card.click();
    await expect(page.locator('[data-order-id="10"]')).toBeVisible();
    await page.getByRole("button", { name: "Bill", exact: true }).click();
    await expect(page.getByRole("button", { name: /Pay · ₹500/ })).toBeVisible();
    expect(foodRequests.filter(r => r.paymentStatus === "paid")).toHaveLength(0);
  });
}

test("failed page two discards partial history and retries just history", async ({ page }) => {
  const rows = paid(201);
  let fail = true;
  const { foodRequests } = await mockAdminShell(page, {
    onFoodOrders: (body) => {
      if (body.paymentStatus !== "paid") return null;
      const offset = Number(body.offset);
      if (offset && fail) {
        return { status: 503, json: { error: "Unavailable" } };
      }
      return { json: { orders: rows.slice(offset, offset + 200) } };
    },
  });
  await loginAdmin(page);
  await page.getByRole("button", { name: "Fetch Paid Orders" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Could not" })).toContainText(
    "Could not load paid history",
  );
  await expect(page.getByRole("button", { name: /Pawan test/ })).toBeEnabled();
  await expect(page.getByText("Recent fixture")).toHaveCount(0);
  const initial = foodRequests.slice();
  fail = false;
  await page.getByRole("button", { name: "Retry paid orders" }).click();
  await expect(page.getByRole("button", { name: /Recent fixture/ })).toContainText("201 orders");
  expect(initial.filter((r) => r.paymentStatus === "paid").map((r) => r.offset).slice(-2)).toEqual([0, 200]);
  const retry = foodRequests.slice(initial.length);
  expect(retry.filter((r) => r.paymentStatus === "paid").map((r) => r.offset)).toEqual([0, 200]);
  expect(retry.filter((r) => r.action === "getWalkinOrders")).toHaveLength(0);
});

test("a guest with only open items needs no second detail read", async ({ page }) => {
  const { foodRequests } = await mockAdminShell(page, {
    onFoodOrders: (body) => {
      if (body.action === "getGuestsWithTabs") return { json: { guests: [summary] } };
      if (body.action === "getGuestTab") return { json: { orders: [guest] } };
      return null;
    },
  });
  await loginAdmin(page);
  await page.getByRole("button", { name: /Hostel fixture/ }).click();
  await expect(page.locator('[data-order-id="10"]')).toContainText("Shampoo");
  expect(foodRequests.filter((r) => r.action === "getGuestTab")).toMatchObject([{ checkinId: 7 }]);
  expect(foodRequests.filter((r) => r.action === "getOrderDetails")).toHaveLength(0);
});

test("search filters guest order cards by guest details and shows an empty state", async ({ page }) => {
  await mockAdminShell(page, {
    onFoodOrders: (body) => {
      if (body.action === "getGuestsWithTabs") return { json: { guests: [{ ...summary, name: "Anita Sharma", contact: "9876543210" }] } };
      if (body.action === "getWalkinOrders") return { json: { orders: [{ ...SAMPLE_ORDER, guestName: "Ravi Kumar", guestPhone: "9123456780", orderNumber: "D265-99" }] } };
      return null;
    },
  });
  await loginAdmin(page);
  await expect(page.getByRole("button", { name: /Anita Sharma/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Ravi Kumar/ })).toBeVisible();

  const search = page.getByRole("searchbox", { name: "Search guest orders" });
  await search.fill("9123456780");
  await expect(page.getByRole("button", { name: /Ravi Kumar/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Anita Sharma/ })).toHaveCount(0);

  await search.fill("does-not-exist");
  await expect(page.getByText("No guest orders match your search")).toBeVisible();
});

test("failed open balance read never appears as a clean empty summary", async ({ page }) => {
  let fail = true;
  await mockAdminShell(page, {
    onFoodOrders: (body) => {
      if (body.action === "getWalkinOrders" && fail) {
        return { status: 503, json: {} };
      }
      return null;
    },
  });
  await loginAdmin(page);
  await expect(page.getByRole("alert").filter({ hasText: "Could not" })).toContainText("walk-ins");
  await expect(page.getByText("No outstanding orders for this filter")).toHaveCount(0);
  fail = false;
  await page.getByRole("button", { name: "Retry walk-ins" }).click();
  await expect(page.getByRole("button", { name: /Pawan test/ })).toBeEnabled();
});

test("incomplete detail responses fail closed and a retry reloads the whole group", async ({ page }) => {
  let attempt = 0;
  const other = { ...SAMPLE_ORDER, id: 11, orderNumber: "D265-11" };
  await mockAdminShell(page, {
    onFoodOrders: (body) => {
      if (body.action === "getWalkinOrders") return { json: { orders: [SAMPLE_ORDER, other] } };
      if (body.action === "getOrderDetails")
        return { json: { orders: ++attempt === 1 ? [other] : [other, SAMPLE_ORDER] } };
      return null;
    },
  });
  await loginAdmin(page);
  await page.getByRole("button", { name: /Pawan test/ }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Could not" })).toContainText(
    "Could not load order details",
  );
  await expect(page.getByRole("button", { name: "Bill", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Retry details" }).click();
  await expect(page.locator("[data-order-id]")).toHaveCount(2);
});

test("a delayed guest response cannot replace a different open drawer", async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await mockAdminShell(page, {
    onFoodOrders: (body) => {
      if (body.action === "getGuestsWithTabs") return { json: { guests: [summary] } };
      return null;
    },
  });
  await page.route("**/api/admin/food-orders", async (route) => {
    if (route.request().postDataJSON().action !== "getGuestTab") return route.fallback();
    await pending;
    await route.fulfill({ json: { orders: [{ ...guest, id: 42 }] } });
  });
  await loginAdmin(page);
  const started = page.waitForRequest(
    (r) => r.url().endsWith("/api/admin/food-orders") && r.postDataJSON()?.action === "getGuestTab",
  );
  await page.getByRole("button", { name: /Hostel fixture/ }).click();
  await started;
  await page.locator(".fixed.inset-0.z-50 button").first().click();
  await page.getByRole("button", { name: /Pawan test/ }).click();
  await expect(page.locator('[data-order-id="10"]')).toBeVisible();
  const finished = page.waitForResponse(
    (r) => r.url().endsWith("/api/admin/food-orders") && r.request().postDataJSON()?.action === "getGuestTab",
  );
  release();
  await finished;
  await expect(page.locator('[data-order-id="42"]')).toHaveCount(0);
  await expect(page.locator('[data-order-id="10"]')).toBeVisible();
});

test("rapid reopen shares only the in-flight read and later opens revalidate", async ({ page }) => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { foodRequests } = await mockAdminShell(page);
  let runs = 0;
  await page.route("**/api/admin/food-orders", async (route) => {
    if (route.request().postDataJSON().action === "getOrderDetails" && ++runs === 1) await hold;
    await route.fallback();
  });
  await loginAdmin(page);
  const open = page.getByRole("button", { name: /Pawan test/ });
  const close = page.locator(".fixed.inset-0.z-50 button").first();
  await open.click();
  await expect.poll(() => runs).toBe(1);
  await close.click();
  await open.click();
  await expect(close).toBeVisible();
  release();
  await expect(page.locator('[data-order-id="10"]')).toBeVisible();
  await close.click();
  await open.click();
  await expect(page.locator('[data-order-id="10"]')).toBeVisible();
  expect(foodRequests.filter((r) => r.action === "getOrderDetails")).toHaveLength(2);
});

test("a concurrent guest payment forces fresh membership before showing the bill", async ({ page }) => {
  let updated = false;
  const { foodRequests } = await mockAdminShell(page, {
    onFoodOrders: (body) => {
      if (body.action === "getGuestsWithTabs")
        return { json: { guests: [{ ...summary, tabTotal: updated ? 20000 : 40000 }] } };
      if (body.action === "getGuestTab") {
        updated = true;
        return { json: { orders: [{ ...guest, amountPaid: 20000 }] } };
      }
      return null;
    },
  });
  await loginAdmin(page);
  await page.getByRole("button", { name: /Hostel fixture/ }).click();
  await expect(page.getByText(/Orders changed/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Bill", exact: true })).toHaveCount(0);
  const beforeRetry = foodRequests.length;
  await page.getByRole("button", { name: "Retry details" }).click();
  await expect(page.locator('[data-order-id="10"]')).toBeVisible();
  const retry = foodRequests.slice(beforeRetry);
  expect(retry.filter((r) => r.action === "getGuestsWithTabs")).toHaveLength(1);
  expect(retry.filter((r) => r.action === "getWalkinOrders")).toHaveLength(0);
});

test("changed walk-in identity cannot expose another guest's items", async ({ page }) => {
  await mockAdminShell(page, {
    onFoodOrders: (body) =>
      body.action === "getOrderDetails"
        ? { json: { orders: [{ ...SAMPLE_ORDER, guestName: "Wrong person" }] } }
        : null,
  });
  await loginAdmin(page);
  await page.getByRole("button", { name: /Pawan test/ }).click();
  await expect(page.getByText(/Orders changed/)).toBeVisible();
  await expect(page.getByText("Shampoo")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Bill", exact: true })).toHaveCount(0);
});

for (const [days, dateFrom] of [
  [1, "2026-12-15"],
  [7, "2026-12-09"],
  [90, "2026-09-17"],
] as const) {
  test(`paid history uses a fixed IST range for the ${days} day setting`, async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-14T18:31:00Z"));
    const { foodRequests } = await mockAdminShell(page, {
      onFoodOrders: (body) => {
        if (body.action === "getPaymentHistoryDays") return { json: { paymentHistoryDays: days, items: [], categories: [] } };
        if (body.paymentStatus === "paid") return { json: { orders: body.offset === 0 ? paid(200) : [] } };
        return null;
      },
    });
    await loginAdmin(page);
    await expect(page.getByRole("button", { name: /Pawan test/ })).toBeEnabled();
    await page.getByRole("button", { name: "Fetch Paid Orders" }).click();
    await expect(page.getByRole("button", { name: "Hide Paid Orders" })).toBeVisible();
    expect(foodRequests.filter((r) => r.paymentStatus === "paid")).toMatchObject(
      [0, 200].map((offset) => ({
        action: "listOrders",
        paidSummary: true, dateFrom,
        dateTo: "2026-12-15",
        offset,
        limit: 200,
        includeItems: false,
        includeModifications: false,
      })),
    );
  });
}

test("overlapping history pages stop safely instead of enabling a partial group", async ({ page }) => {
  const rows = paid(200);
  const { foodRequests } = await mockAdminShell(page, {
    onFoodOrders: (body) => (body.paymentStatus === "paid" ? { json: { orders: rows } } : null),
  });
  await loginAdmin(page);
  await page.getByRole("button", { name: "Fetch Paid Orders" }).click();
  await expect(page.getByText(/Could not load paid history/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Pawan test/ })).toBeEnabled();
  expect(foodRequests.filter((r) => r.paymentStatus === "paid").map((r) => r.offset)).toEqual([0, 200]);
});

for (const width of [390, 1280]) {
  test(`manual paid controls, range validation and filters at ${width}px`, async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-14T18:31:00Z"));
    const { foodRequests } = await mockAdminShell(page, {
      onFoodOrders: body => body.action === "getWalkinOrders" ? { json: { orders: [] } }
        : body.paidSummary ? { json: { orders: body.dateFrom === body.dateTo ? [] : paid(1) } } : null,
    });
    await loginAdmin(page);
    await page.setViewportSize({ width, height: 844 });
    const reads = () => foodRequests.filter(r => r.paymentStatus === "paid");
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const fetch = button("Fetch Paid Orders");
    await expect(page.getByText("No outstanding orders for this filter")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Order Summary (0)" })).toBeVisible();
    await expect(button("1W")).toHaveAttribute("aria-pressed", "true");
    await button("2W").click();
    await expect(button("2W")).toHaveAttribute("aria-pressed", "true");
    expect(reads()).toHaveLength(0);
    await fetch.click();
    await expect(page.getByRole("heading", { name: "Paid (1)" })).toBeVisible();
    expect(reads()).toMatchObject([{ dateFrom: "2026-12-02", dateTo: "2026-12-15" }]);
    await button("Goko Guest").click();
    await expect(page.getByText("Recent fixture")).toHaveCount(0);
    await button("Walk-in").click();
    await expect(page.getByText("Recent fixture")).toBeVisible();
    await button("Hide Paid Orders").click();
    await expect(page.getByText("Recent fixture")).toHaveCount(0);
    await button("Custom").click();
    const from = page.getByLabel("From date");
    const to = page.getByLabel("To date");
    await from.fill("");
    await expect(fetch).toBeDisabled();
    await from.fill("2026-12-12");
    await to.fill("2026-12-11");
    await expect(fetch).toBeDisabled();
    await to.fill("2026-12-16");
    await expect(fetch).toBeDisabled();
    await to.fill("2026-12-12");
    expect(reads()).toHaveLength(1);
    await fetch.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText(/No paid orders for these dates/)).toBeVisible();
    expect(reads()[1]).toMatchObject({ dateFrom: "2026-12-12", dateTo: "2026-12-12" });
    await button("1W").click();
    await expect(to).toHaveCount(0);
    await expect(button("Hide Paid Orders")).toHaveCount(0);
    expect(reads()).toHaveLength(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

for (const action of ["Cancel fetch", "2W", "open drawer"]) {
  test(`late paid page cannot overwrite ${action}`, async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let count = 0;
    await mockAdminShell(page);
    await page.route("**/api/admin/food-orders", async route => {
      if (!route.request().postDataJSON().paidSummary) return route.fallback();
      count++;
      await gate;
      await route.fulfill({ json: { orders: paid(200) } });
    });
    await loginAdmin(page);
    const response = page.waitForResponse(r => r.url().endsWith("/api/admin/food-orders") && r.request().postDataJSON().paidSummary);
    try {
      await page.getByRole("button", { name: "Fetch Paid Orders" }).evaluate(el => {
        (el as HTMLButtonElement).click();
        (el as HTMLButtonElement).click();
      });
      await expect.poll(() => count).toBe(1);
      await expect(page.getByRole("button", { name: "Fetching…" })).toBeDisabled();
      await page.getByRole("button", { name: action === "open drawer" ? /Pawan test/ : action }).click();
    } finally {
      release();
    }
    await response;
    if (action === "open drawer") await expect(page.locator('[data-order-id="10"]')).toBeVisible();
    await expect(page.getByText("Recent fixture")).toHaveCount(0);
    await expect(page.getByText(/Could not load paid history/)).toHaveCount(0);
    expect(count).toBe(1);
  });
}

test("the existing page gate denies tabs-only staff access to paid history", async ({ page }) => {
  const { foodRequests } = await mockAdminShell(page, {
    role: "staff", permissions: { canViewFoodTabs: true },
    onFoodOrders: body => body.action === "getGuestsWithTabs" ? { json: { guests: [summary] } } : null,
  });
  await loginAdmin(page);
  await expect(page.getByRole("heading", { name: "Management", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Fetch Paid Orders" })).toHaveCount(0);
  expect(foodRequests.some(r => r.action === "listOrders")).toBe(false);
});

test("paid history merges once without changing the walk-in amount to collect", async ({ page }) => {
  const partial = { ...SAMPLE_ORDER, paymentStatus: "partial", amountPaid: 15000 };
  const settled = { ...SAMPLE_ORDER, id: 11, paymentStatus: "paid", amountPaid: 40000, orderNumber: "D265-11" };
  const { foodRequests } = await mockAdminShell(page, {
    onFoodOrders: body => {
      if (body.action === "getWalkinOrders") return { json: { orders: [partial] } };
      if (body.paidSummary) return { json: { orders: [settled] } };
      if (body.action === "getOrderDetails") return { json: { orders: [partial, settled] } };
      return null;
    },
  });
  await loginAdmin(page);
  const card = page.getByRole("button", { name: /Pawan test/ });
  await expect(card).toContainText("₹250 unpaid");
  await page.getByRole("button", { name: "Fetch Paid Orders" }).click();
  await expect(card).toContainText("₹550 paid");
  await expect(card).toContainText("₹250 unpaid");
  await expect(card).toContainText("2 orders");
  await page.getByRole("button", { name: "2W" }).click();
  await expect(card).toContainText("₹150 paid");
  await expect(card).toContainText("₹250 unpaid");
  expect(foodRequests.filter(r => r.paidSummary)).toHaveLength(1);
  await page.getByRole("button", { name: "Fetch Paid Orders" }).click();
  await expect(card).toContainText("2 orders");
  await card.click();
  await expect(page.locator("[data-order-id]")).toHaveCount(2);
  await page.getByRole("button", { name: "Bill", exact: true }).click();
  await expect(page.getByRole("button", { name: /Pay · ₹250/ })).toBeVisible();
});

test("a payment between fetch and open blocks the stale bill and refreshes open balances", async ({ page }) => {
  const settled = { ...SAMPLE_ORDER, amountPaid: 40000, paymentStatus: "paid" };
  let reopened = false;
  const { foodRequests } = await mockAdminShell(page, {
    onFoodOrders: body => {
      if (body.action === "getWalkinOrders") return { json: { orders: reopened ? [SAMPLE_ORDER] : [] } };
      if (body.paidSummary) return { json: { orders: [settled] } };
      if (body.action === "getOrderDetails") {
        reopened = true;
        return { json: { orders: [SAMPLE_ORDER] } };
      }
      return null;
    },
  });
  await loginAdmin(page);
  await page.getByRole("button", { name: "Fetch Paid Orders" }).click();
  await page.getByRole("button", { name: /Pawan test/ }).click();
  await expect(page.getByText(/Orders changed/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Bill", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Retry details" }).click();
  await expect(page.getByRole("button", { name: "Bill", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Pawan test/ })).toContainText("₹400 unpaid");
  expect(foodRequests.filter(r => r.paidSummary)).toHaveLength(1);
});

for (const table of [false, true]) {
  test(`Order More after paid fetch preserves ${table ? "cafe session" : "walk-in identity"}`, async ({ page }) => {
    const settled = { ...SAMPLE_ORDER, paymentStatus: "paid", amountPaid: 40000, roomInfo: table ? "Table 3" : "" };
    await mockAdminShell(page, {
      onFoodOrders: body => {
        if (body.action === "getWalkinOrders") return { json: { orders: [] } };
        if (body.paidSummary || body.action === "getOrderDetails") return { json: { orders: [settled] } };
        return null;
      },
    });
    await loginAdmin(page);
    await page.getByRole("button", { name: "Fetch Paid Orders" }).click();
    await page.getByRole("button", { name: /Pawan test/ }).click();
    await expect(page.getByRole("button", { name: "Release Table" })).toHaveCount(table ? 1 : 0);
    await page.getByRole("button", { name: "Order More" }).click();
    await expect(page.getByText("Ordering for")).toBeVisible();
    await expect(page.getByText(table ? /Table 3/ : /Pawan test/).first()).toBeVisible();
  });
}

test("time to usable hostel card and validated drawer with slow supporting reads", async ({page}) => {
  await mockAdminShell(page, {onFoodOrders: body => {
    if (body.action === "getGuestsWithTabs") return {json:{guests:[summary]}};
    if (body.action === "getGuestTab") return {json:{orders:[guest]}};
    return null;
  }});
  let start = 0;
  await page.route("**/api/admin/food-orders", async route => {
    const {action, status} = route.request().postDataJSON();
    if (action === "getGuestsWithTabs") start = Date.now();
    if (action === "getWalkinOrders" || status === "active") await new Promise(resolve => setTimeout(resolve, 1200));
    await route.fallback();
  });
  await loginAdmin(page);
  const card = page.getByRole("button",{name:/Hostel fixture/});
  await card.click();
  const clicked = Date.now();
  await page.locator('[data-order-id="10"]').waitFor();
  console.log({cardMs:clicked-start, drawerMs:Date.now()-clicked});
});

for (const width of [390, 1280]) {
  test(`cards and details load independently at ${width}px`, async ({ page }) => {
    let showCards!: () => void, showDetails!: () => void, finish!: () => void;
    const cards = new Promise<void>(resolve => { showCards = resolve; });
    const details = new Promise<void>(resolve => { showDetails = resolve; });
    const background = new Promise<void>(resolve => { finish = resolve; });
    const requests: Record<string, unknown>[] = [];
    await mockAdminShell(page);
    await page.route("**/api/admin/food-orders", async route => {
      const body = route.request().postDataJSON();
      requests.push(body);
      if (body.action === "getGuestsWithTabs") {
        await cards;
        return route.fulfill({ json: { guests: [summary] } });
      }
      if (body.action === "getGuestTab") {
        await details;
        return route.fulfill({ json: { orders: [guest] } });
      }
      await background;
      return route.fulfill({ status: 503, json: {} });
    });
    await loginAdmin(page, "foodOrders", { width, height: 844 });
    for (const name of ["Refresh", "Goko Guest", "Add New Order", "Quick Sell"]) {
      await expect(page.getByRole("button", { name, exact: true }).first()).toBeVisible();
    }
    const placeholders = page.getByRole("status").filter({ hasText: /Loading (orders|Goko guests|walk-ins)…/ });
    await expect(placeholders).toContainText("Loading orders…");
    await expect(page.getByRole("heading", { name: "Order Summary", exact: true })).toBeVisible();
    const blanks = placeholders.locator('[aria-hidden="true"] > div');
    await expect(blanks).toHaveCount(8);
    await expect(blanks.first()).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(blanks.first()).toBeInViewport();
    await expect(placeholders.getByRole("button")).toHaveCount(0);
    await page.getByRole("button", {name:"Goko Guest", exact:true}).click();
    await expect(placeholders).toContainText("Loading Goko guests…");
    await page.getByRole("button", {name:"All", exact:true}).click();
    showCards();
    const card = page.getByRole("button", { name: /Hostel fixture/ });
    await expect(card).toBeEnabled();
    await expect(placeholders).toContainText("Loading walk-ins…");
    await expect(card).toBeInViewport();
    const reads = () => requests.filter(r => ["getGuestTab", "getOrderDetails", "getMenu"].includes(String(r.action)));
    expect(reads()).toHaveLength(0);
    await card.click();
    await expect(page.getByRole("status", { name: "Loading order details" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^(Bill|Pay|Print|Edit)$/ })).toHaveCount(0);
    await expect.poll(reads).toMatchObject([{ action: "getGuestTab", checkinId: 7 }]);
    finish();
    await expect(page.getByText("Could not load approvals.", {exact:false})).toBeVisible();
    await expect(placeholders).toHaveCount(0);
    showDetails();
    await expect(page.locator('[data-order-id="10"]')).toBeVisible();
    await expect(page.getByRole("button", { name: "Bill", exact: true })).toBeEnabled();
    expect(reads()).toHaveLength(1);
    expect(requests).toContainEqual(expect.objectContaining({ action: "getWalkinOrders", cardsOnly: true }));
  });
}

test("failed refresh retains flagged cards, retries only walk-ins and revalidates on open", async ({ page }) => {
  let fail = false;
  const {foodRequests} = await mockAdminShell(page, {
    onFoodOrders: body => body.action === "getWalkinOrders" && fail ? {status:503, json:{}} : null,
  });
  await loginAdmin(page);
  const card = page.getByRole("button", {name:/Pawan test/});
  await expect(card).toBeEnabled();
  fail = true;
  await page.getByRole("button",{name:"Refresh",exact:true}).first().click();
  await expect(page.getByText(/Showing stale balances/)).toBeVisible();
  await card.click();
  await expect(page.locator('[data-order-id="10"]')).toBeVisible();
  expect(foodRequests.filter(r => r.action === "getOrderDetails")).toMatchObject([{orderIds:[10]}]);
  await page.locator(".fixed.inset-0.z-50 button").first().click();
  fail = false;
  const count = foodRequests.length;
  await page.getByRole("button",{name:"Retry walk-ins"}).click();
  await expect(card).toBeEnabled();
  await expect(page.getByText(/Showing stale balances/)).toHaveCount(0);
  expect(foodRequests.slice(count)).toMatchObject([{action:"getWalkinOrders"}]);
});

for (const [label, status] of [["Approve", "placed"], ["Reject", "cancelled"]]) {
  test(`${label} after an isolated approval retry`, async ({page}) => {
    let failed = true;
    let pending = true;
    const { foodRequests } = await mockAdminShell(page, {
      onFoodOrders: body => {
        if (body.action === "listOrders" && body.status === "active") {
          if (failed) return {status: 503, json: {}};
          return {json:{orders: pending ? [{...SAMPLE_ORDER, status: "pending_approval", items: []}] : []}};
        }
        if (body.action === "updateOrderStatus") {
          pending = false;
          return {json:{success:true}};
        }
        return null;
      },
    });
    await loginAdmin(page);
    await expect(page.getByRole("button", {name:/Pawan test/})).toBeEnabled();
    failed = false;
    await page.getByRole("button", {name:"Retry approvals"}).click();
    await expect(page.getByText("Pending Approval (1)")).toBeVisible();
    expect(foodRequests.filter(r => r.action === "getWalkinOrders")).toHaveLength(1);
    await page.getByRole("button", {name:label, exact:true}).click();
    await expect(page.getByText("Pending Approval (1)")).toHaveCount(0);
    expect(foodRequests.filter(r => r.action === "updateOrderStatus")).toMatchObject([{orderId:10, status}]);
  });
}

test("authorization failure clears previously visible guest balances", async ({page}) => {
  let denied = false;
  await mockAdminShell(page, {onFoodOrders: body => {
    if (body.action !== "getGuestsWithTabs") return null;
    return denied ? {status:403,json:{}} : {json:{guests:[summary]}};
  }});
  await loginAdmin(page);
  const card = page.getByRole("button", {name:/Hostel fixture/});
  await expect(card).toBeEnabled();
  denied = true;
  await page.getByRole("button", {name:"Refresh", exact:true}).first().click();
  await expect(page.getByRole("button", {name:"Retry Goko guests"})).toBeVisible();
  await expect(card).toHaveCount(0);
  await expect(page.getByRole("button", {name:/Pawan test/})).toBeEnabled();
});
