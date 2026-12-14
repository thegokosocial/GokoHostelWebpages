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

for (const width of [390, 1280]) {
  test(`verified balances precede history at ${width}px, and partial results cannot be billed`, async ({
    page,
  }) => {
    const { foodRequests } = await mockAdminShell(page);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/admin/food-orders", async (route) => {
      if (route.request().postDataJSON().paymentStatus === "paid") await pending;
      await route.fallback();
    });
    await loginAdmin(page);
    await page.setViewportSize({ width, height: 844 });
    const card = page.getByRole("button", { name: /Pawan test/ });
    try {
      await expect(card).toContainText("₹400 due");
      await expect(card).toBeDisabled();
      await expect(page.getByText("No unpaid or recent paid orders")).toHaveCount(0);
      expect(foodRequests.some((b) => b.action === "getOrderDetails")).toBe(false);
    } finally {
      release();
    }
    await expect(card).toBeEnabled();
    await card.click();
    await expect(page.locator('[data-order-id="10"]')).toBeVisible();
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
  await expect(page.getByRole("alert").filter({ hasText: "Could not" })).toContainText(
    "Could not load paid history",
  );
  await expect(page.getByRole("button", { name: /Pawan test/ })).toBeDisabled();
  await expect(page.getByText("Recent fixture")).toHaveCount(0);
  const initial = foodRequests.slice();
  fail = false;
  await page.getByRole("button", { name: "Retry summary" }).click();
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
  await expect(page.getByRole("alert").filter({ hasText: "Could not" })).toContainText("complete summary");
  await expect(page.getByText("No unpaid or recent paid orders")).toHaveCount(0);
  fail = false;
  await page.getByRole("button", { name: "Retry summary" }).click();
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
  [1, "2026-12-14"],
  [7, "2026-12-08"],
  [90, "2026-09-16"],
] as const) {
  test(`paid history uses a fixed IST range for the ${days} day setting`, async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-14T18:31:00Z"));
    const { foodRequests } = await mockAdminShell(page, {
      onFoodOrders: (body) => {
        if (body.action === "getMenu") return { json: { paymentHistoryDays: days, items: [], categories: [] } };
        if (body.paymentStatus === "paid") return { json: { orders: body.offset === 0 ? paid(200) : [] } };
        return null;
      },
    });
    await loginAdmin(page);
    await expect(page.getByRole("button", { name: /Pawan test/ })).toBeEnabled();
    expect(foodRequests.filter((r) => r.paymentStatus === "paid")).toMatchObject(
      [0, 200].map((offset) => ({
        action: "listOrders",
        dateFrom,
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
  await expect(page.getByText(/Could not load paid history/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Pawan test/ })).toBeDisabled();
  expect(foodRequests.filter((r) => r.paymentStatus === "paid").map((r) => r.offset)).toEqual([0, 200]);
});
