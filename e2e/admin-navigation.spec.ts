import { expect, test, type Page } from "@playwright/test";
import { DEFAULT_WEBSITE_BOOKING_SETTINGS } from "../src/lib/websiteBookingSettings";

async function mockAdminApi(page: Page) {
  let signedIn = false;
  const admin = { role: "admin", username: "e2e-admin", permissions: {} };
  const foodSettings: Record<string, unknown> = {};
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/login") {
      signedIn = true;
      await route.fulfill({ json: admin });
      return;
    }
    if (url.pathname === "/api/auth/session") {
      await route.fulfill(signedIn ? {json:{...admin,authenticated:true}} : { status: 401, json: { authenticated: false } });
      return;
    }
    if (url.pathname === "/api/auth/logout") {
      signedIn = false;
      await route.fulfill({ json: { success: true } });
      return;
    }
    if (url.pathname === "/api/push") {
      const body = JSON.parse(route.request().postData() || "{}") as { action?: string; mutedNotificationTypes?: string[] };
      await route.fulfill({ json: body.action === "getPreferences"
        ? { allowedCategories: ["checkin","operations"], mutedNotificationTypes: [] }
        : { success: true, allowedCategories: ["checkin","operations"], mutedNotificationTypes: body.mutedNotificationTypes || [] } });
      return;
    }
    if (!url.pathname.startsWith("/api/admin/")) {
      await route.fulfill({ json: {} });
      return;
    }

    if (url.pathname === "/api/admin/website/upload") {
      await route.fulfill({ json: { url: "/api/media/rooms/e2e-upload.jpg" } });
      return;
    }

    // A generic {} response crashes the dashboard when Analytics renders before
    // the next tab click. Return the empty report shape for the requested range.
    if (url.pathname === "/api/admin/analytics") {
      const { fromDate, toDate } = route.request().postDataJSON();
      const days = 1 + (Date.parse(toDate) - Date.parse(fromDate)) / 86400000;
      return route.fulfill({ json: {
        range: { fromDate, toDate, days, timezone: "Asia/Kolkata" },
        summary: {
          bookings: 0, completedBookings: 0, plannedStays: 0, onBooksStays: 0,
          onBooksNights: 0, arrivals: 0, departures: 0, actualCheckIns: 0,
          actualCheckOuts: 0, guests: 0, cancellations: 0, noShows: 0,
          bookedStayValue: 0, obtainedRoomRevenue: 0, foodRevenue: 0, totalRevenue: 0,
          expenses: 0, activityBalance: 0, foodOrders: 0, foodPaid: 0,
          foodPending: 0, postpaidOtaCollectionsPaise: 0, postpaidOtaRefundsPaise: 0, postpaidOtaNetPaise: 0,
          postpaidOtaCashNetPaise: 0, postpaidOtaOnlineNetPaise: 0, expectedRoomRevenue: 0, expectedRoomObtainedRevenue: 0,
          expectedRoomStays: 0, expectedRoomNights: 0, outstandingBalance: 0, cancellationRate: null,
          collectionRate: null, stayRefunds: 0, foodRefunds: 0, stayDiscounts: 0,
          foodDiscounts: 0, averageDailyBookings: 0, averageDailyCompletedBookings: 0, averageDailyRoomValue: 0,
          averageDailyFoodSales: 0, averageDailyExpenses: 0, occupiedBedNights: null, availableBedNights: null,
          occupancy: null, adr: 0, revpar: 0, averageStayLength: 0,
          averageLeadDays: 0,
        },
        trend: [],
        bookings: {
          byHour: [], byWeekday: [], byWeekdayHour: [], stayByWeekday: [],
          byChannel: [], byPayment: [], byBookingWindow: [], checkInsByHour: [], checkOutsByHour: [],
        },
        stays: { byRoomClass: [], byRoomType: [] },
        occupancy: { totalBeds: 0, blockedBedNights: 0, byDate: [] },
        food: { byHour: [], topItems: [], byCategory: [], byGuestType: [], byPaymentMethod: [] },
        finance: { byCategory: [], byMonth: [] },
        dataQuality: { occupancy: false, actualFoodPrepTimes: false, otaCommission: false, expenseBusinessDate: true },
        definitions: {},
      } });
    }

    const rawBody = route.request().postData();
    const body = rawBody ? JSON.parse(rawBody) as { action?: string; content?: unknown } : {};
    const response = body.action === "auth"
      ? { role: "admin", permissions: {} }
      : url.pathname === "/api/admin/booking-settings" && body.action === "getSettings"
        ? { settings: DEFAULT_WEBSITE_BOOKING_SETTINGS, revision: "e2e" }
      : url.pathname === "/api/admin/booking-settings" && body.action === "getAccommodationContent"
        ? {
          rooms: [{ dormId: 1, operationalName: "Dorm 1", publicName: "Beach Dorm", description: "Sea breeze", amenities: ["Locker"], roomPhotos: ["/images/room.jpg"], washroomPhotos: [], revision: "room-e2e", mapped: true }],
          property: { exteriorPhotos: ["/images/exterior.jpg"], commonPhotos: [], washroomPhotos: [], revision: "property-e2e" },
        }
      : url.pathname === "/api/admin/booking-settings" && body.action === "saveRoomContent"
        ? { success: true, content: body.content }
      : url.pathname === "/api/admin/booking-payments" && body.action === "listTestAttempts"
        ? { attempts: [], webhooks: [], previewEnabled: false, nativeCheckoutReady: false }
      : url.pathname === "/api/admin/food-payments" && body.action === "listFoodQrAttempts"
        ? { attempts: [] }
      : body.action === "updateFoodSettings"
        ? { success: true, ...(Object.assign(foodSettings, (body as { settings?: Record<string, unknown> }).settings || {}), {}) }
      : body.action === "getAuditRetention"
        ? { years: 3, months: 0, totalMonths: 36, cutoff: "2023-01-01", eligible: { auditLog: 0, bookingHistory: 0, attendanceHistory: 0, total: 0 } }
      : body.action === "getBedHistory"
        ? { rows: [] }
        : body.action === "getUsers"
          ? { users: [] }
          : body.action === "getFoodSettings"
            ? { settings: foodSettings }
            : {};

    await route.fulfill({ json: response });
  });
}

async function mockFoodOrderWorkflow(page: Page, requests: Array<Record<string, unknown>>, overrides: Record<string, unknown> = {}) {
  await page.route("**/api/admin/food-orders", async (route) => {
    const body = JSON.parse(route.request().postData() || "{}") as Record<string, unknown>;
    requests.push(body);
    const action = body.action;
    if (action === "saveOrderEdits" && overrides.failFirstSave && requests.filter((r) => r.action === action).length === 1) {
      await route.fulfill({ status: 503, json: { error: "Database temporarily unavailable. Please try again." } });
      return;
    }
    const order = {
      id: 10,
      orderNumber: "D265-10",
      guestType: "walkin",
      checkinId: null,
      guestName: "Pawan test",
      guestPhone: "123454321",
      roomInfo: "",
      specialInstructions: "",
      subtotal: 400,
      tax: 0,
      total: 400,
      amountPaid: 0,
      amountRefunded: 0,
      status: "served",
      paymentStatus: "pending",
      paymentMethod: "",
      paidBy: "",
      cashReceived: 0,
      changeGiven: 0,
      discount: 0,
      discountReason: "",
      discountBy: "",
      cancelledReason: "",
      createdBy: "admin",
      createdAt: "2026-09-23T06:00:00.000Z",
      updatedAt: "2026-09-23T06:00:00.000Z",
      hasModifications: false,
      items: [{ id: 20, menuItemId: 4, itemName: "Shampoo", itemPrice: 200, quantity: 2, lineTotal: 400, status: "active", pricingStatus: "fixed", notes: "" }],
      ...overrides,
    };
    const response = action === "getPaymentHistoryDays"
      ? { paymentHistoryDays: 7 }
      : action === "getOrderDetails"
      ? { orders: [order], order, items: order.items, modifications: [] }
      : action === "getGuestsWithTabs"
      ? { guests: [] }
      : action === "getWalkinOrders"
        ? { orders: order.paymentStatus === "paid" ? [] : [order] }
        : action === "listOrders" && body.status === "all_history"
          ? { orders: order.paymentStatus === "paid" ? [order] : [] }
          : action === "listOrders"
            ? { orders: [] }
            : action === "getMenu"
              ? { categories: [], items: [], paymentHistoryDays: 7 }
              : action === "saveOrderEdits"
                ? { success: true, duplicate: false, total: 400, refundAmount: 0 }
                : action === "getOrderModifications"
                  ? { modifications: [] }
                  : {};
    await route.fulfill({ json: response });
  });
}

async function signInToManagement(page: Page) {
  await page.goto("/admin?section=management&tab=history");
  await page.locator("#admin-user").fill("e2e-admin");
  await page.locator("#admin-pw").fill("e2e-only-password");
  await page.getByRole("button", { name: "Login" }).click();
  await expect(page.getByRole("heading", { name: "Bed History" })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await mockAdminApi(page);
});

test("mobile drawer closes from blank space, X, and navigation selection", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInToManagement(page);

  await page.getByRole("button", { name: "Open navigation" }).click();
  const drawer = page.locator("#admin-mobile-navigation");
  await expect(drawer).toBeVisible();
  const bookings = drawer.getByRole("navigation", { name: "Admin sections" }).getByRole("button", { name: "Bookings" });
  await expect(bookings).toBeVisible();
  await bookings.click();
  await expect(page).toHaveURL(/section=bookings/, { timeout: 10_000 });
  await expect(drawer).toBeHidden();

  await page.getByRole("button", { name: "Open navigation" }).click();
  await expect(drawer).toBeVisible();
  await drawer.click({ position: { x: 370, y: 800 } });
  await expect(drawer).toBeHidden();

  await page.getByRole("button", { name: "Open navigation" }).click();
  await expect(drawer).toBeVisible();
  await drawer.getByRole("button", { name: "Close", exact: true }).click();
  await expect(drawer).toBeHidden();
});

test("mobile Management options select their tab, including Food Settings children", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInToManagement(page);

  // Mobile picker tiles use role="option" inside #management-mobile-nav (listbox), not button.
  const openManagementPicker = async (currentLabel: string) => {
    await page.getByRole("button", { name: currentLabel, exact: true }).click();
    const picker = page.locator("#management-mobile-nav");
    await expect(picker).toBeVisible();
    return picker;
  };

  let picker = await openManagementPicker("History");
  await picker.getByRole("option", { name: "Users", exact: true }).click();
  await expect(page).toHaveURL(/tab=users/);
  await expect(page.getByRole("heading", { name: "Users & Permissions" })).toBeVisible();

  picker = await openManagementPicker("Users");
  await picker.getByRole("option", { name: "Food Settings", exact: true }).click();
  await expect(page).toHaveURL(/tab=foodSettings/);
  await expect(page.getByRole("tab", { name: "General" })).toHaveAttribute("aria-selected", "true");

  await page.getByRole("tab", { name: "Menu", exact: true }).click();
  await expect(page).toHaveURL(/tab=menu/);
  await expect(page.getByRole("tab", { name: "Menu", exact: true })).toHaveAttribute("aria-selected", "true");

  await page.getByRole("tab", { name: "Bill Settings" }).click();
  await expect(page).toHaveURL(/tab=billSettings/);
  await expect(page.getByRole("tab", { name: "Bill Settings" })).toHaveAttribute("aria-selected", "true");

  await page.getByRole("button", { name: "Open navigation" }).click();
  const drawer = page.locator("#admin-mobile-navigation");
  await expect(drawer).toBeVisible();
  const drawerBackdropFilter = await drawer.evaluate((element) => getComputedStyle(element).backdropFilter);
  expect(drawerBackdropFilter).toContain("blur");
  await drawer.getByRole("button", { name: "Close", exact: true }).click();
});

test("desktop Management tabs still switch directly", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInToManagement(page);

  await page.getByRole("button", { name: "Rates", exact: true }).click();
  await expect(page).toHaveURL(/tab=rates/);
});

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`Booking Settings omits the retired checkout readiness banner at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await signInToManagement(page);
    if (viewport.width < 640) {
      await page.getByRole("button", { name: "History", exact: true }).click();
      await page.locator("#management-mobile-nav").getByRole("option", { name: "Booking Settings", exact: true }).click();
    } else {
      await page.getByRole("button", { name: "Booking Settings", exact: true }).click();
    }
    await expect(page.getByRole("navigation", { name: "Booking settings sections" })).toBeVisible();
    await expect(page.getByText("Native checkout ready", { exact: false })).toHaveCount(0);
    await expect(page.getByText("Native booking setup", { exact: false })).toHaveCount(0);
  });
}

test("mobile Booking Settings uses Management-style section buttons", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInToManagement(page);

  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.locator("#management-mobile-nav").getByRole("option", { name: "Booking Settings", exact: true }).click();

  await expect(page.getByLabel("Booking settings section")).toHaveCount(0);
  const sections = page.getByRole("navigation", { name: "Booking settings sections" });
  const calendar = sections.getByRole("button", { name: "Calendar & Holidays" });
  await expect(calendar).toBeVisible();
  await calendar.click();
  await expect(calendar).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("heading", { name: "Calendar & holidays" })).toBeVisible();
});

test("Booking Settings saves automatic released no-show opt-in", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInToManagement(page);
  await page.getByRole("button", { name: "Booking Settings", exact: true }).click();
  const toggle = page.getByLabel("Automatically mark released Booking.com stays as no-show");
  await expect(toggle).not.toBeChecked();
  const saved = page.waitForRequest((request) => request.url().includes("/api/admin/booking-settings")
    && JSON.parse(request.postData() || "{}").action === "saveSettings"
    && JSON.parse(request.postData() || "{}").settings.autoMarkReleasedNoShows === true);
  await toggle.check();
  await page.getByRole("button", { name: "Save booking settings" }).click();
  await saved;
});

test("Website Rooms & Photos reuses the accommodation editor", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInToManagement(page);

  await page.getByRole("button", { name: "Website", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Website" })).toBeVisible();
  const accommodationRequest = page.waitForRequest((request) => request.url().includes("/api/admin/booking-settings")
    && JSON.parse(request.postData() || "{}").action === "getAccommodationContent");
  await page.getByRole("tab", { name: "Rooms & Photos" }).click();
  await accommodationRequest;

  await expect(page.getByText("Room photos & details")).toBeVisible();
  await expect(page.getByText("Beach Dorm")).toBeVisible();
  await expect(page.getByText("Property photos")).toBeVisible();
});

test("Website Rooms & Photos saves an uploaded room photo", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInToManagement(page);
  await page.getByRole("button", { name: "Website", exact: true }).click();
  await page.getByRole("tab", { name: "Rooms & Photos" }).click();
  await page.getByLabel("Edit Beach Dorm").click();

  await page.locator('input[type="file"][multiple]').first().setInputFiles("public/images/stay/luxury-dorm-8bed/mixed-dorm1.jpg");
  const save = page.getByRole("button", { name: "Save changes" });
  await expect(save).toBeEnabled();
  const saved = page.waitForRequest((request) => request.url().includes("/api/admin/booking-settings")
    && (JSON.parse(request.postData() || "{}") as { action?: string }).action === "saveRoomContent");
  await save.click();
  const request = await saved;
  expect((JSON.parse(request.postData() || "{}") as { content: Record<string, unknown> }).content).not.toHaveProperty("operationalName");
  expect((JSON.parse(request.postData() || "{}") as { content: Record<string, unknown> }).content).not.toHaveProperty("mapped");
  await expect(page.getByRole("heading", { name: "Edit room" })).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("Room content published");
});

test("Website Rooms & Photos keeps a failed room-photo save visible and recoverable", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInToManagement(page);
  await page.getByRole("button", { name: "Website", exact: true }).click();
  await page.getByRole("tab", { name: "Rooms & Photos" }).click();
  await page.getByLabel("Edit Beach Dorm").click();

  await page.locator('input[type="file"][multiple]').first().setInputFiles("public/images/stay/luxury-dorm-8bed/mixed-dorm1.jpg");
  const save = page.getByRole("button", { name: "Save changes" });
  await expect(save).toBeEnabled();

  await page.route("**/api/admin/booking-settings", async (route) => {
    const body = JSON.parse(route.request().postData() || "{}") as { action?: string };
    if (body.action === "saveRoomContent") {
      await route.fulfill({ status: 409, json: { error: "Room content changed in another session. Reload before saving.", code: "ACCOMMODATION_CONTENT_CONFLICT" } });
      return;
    }
    await route.fallback();
  });
  await save.click();
  await expect(page.getByText("Room content changed in another session. Reload before saving.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Reload latest room" })).toBeVisible();
  await page.getByRole("button", { name: "Reload latest room" }).click();
  await expect(page.getByRole("heading", { name: "Edit room" })).toHaveCount(0);
});

test("notification preferences expose and save the actionable check-in alert", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: {
      ready: Promise.resolve({ pushManager: { getSubscription: async () => ({ endpoint: "https://push.example/e2e" }) } }),
    } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await signInToManagement(page);
  const picker = page.getByRole("button", { name: "History", exact: true });
  await picker.click();
  await page.locator("#management-mobile-nav").getByRole("option", { name: "My Preferences", exact: true }).click();
  const review = page.getByLabel("Check-in needs review");
  const enquiry = page.getByLabel("Enquiry delivery needs review");
  await expect(enquiry).toBeChecked();
  await enquiry.uncheck();
  await expect(review).toBeChecked();
  await review.uncheck();
  await page.getByRole("button", { name: "Save notification preferences" }).click();
  await expect(page.getByRole("status")).toContainText("Notification preferences saved");
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.getByLabel("Check-in needs review")).toBeVisible();
  await expect(enquiry).not.toBeChecked();
});

test("Food Settings confirms Save All completion", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInToManagement(page);

  await page.getByRole("button", { name: "Food Settings", exact: true }).click();
  await page.locator('input[type="number"][min="1"][max="90"]').fill("30");
  await expect(page.getByText("Unsaved changes")).toBeVisible();
  await page.getByRole("button", { name: "Save All" }).click();

  await expect(page.getByText("Food settings saved")).toBeVisible();
  await expect(page.getByText("Unsaved changes")).toBeHidden();
  await expect(page.getByRole("button", { name: "Save All" })).toBeDisabled();
});

test("Food Settings saves the auto-release paid tables toggle", async ({ page }) => {
  const saves: Array<Record<string, unknown>> = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname !== "/api/admin/food") return;
    const body = JSON.parse(request.postData() || "{}") as Record<string, unknown>;
    if (body.action === "updateFoodSettings") saves.push(body);
  });
  await signInToManagement(page);
  await page.getByRole("button", { name: "Food Settings", exact: true }).click();
  await page.getByRole("button", { name: "Auto-release paid tables" }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({ settings: { food_auto_release_paid_tables: "true" } });
  await expect(page.getByRole("button", { name: "Auto-release paid tables" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByRole("button", { name: "Food Settings", exact: true }).click();
  await expect(page.getByRole("button", { name: "Auto-release paid tables" })).toHaveAttribute("aria-pressed", "true");
});

test("Food Orders browser workflow stages a served quantity modification and saves it without a reason", async ({ page }) => {
  const requests: Array<Record<string, unknown>> = [];
  await mockFoodOrderWorkflow(page, requests);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInToManagement(page);

  await page.getByRole("button", { name: "Food Orders", exact: true }).click();
  await expect(page.getByRole("heading", { name: /Order Summary/ })).toBeVisible();
  await page.getByRole("button", { name: "Pawan test" }).click();

  const drawer = page.locator(".fixed.inset-0.z-50");
  await expect(drawer).toBeVisible();
  await drawer.getByRole("button", { name: "Edit food items for D265-10" }).click();
  const orderCard = drawer.locator('[data-order-id="10"]');

  await expect(orderCard.getByRole("button", { name: "Cancel editing" })).toBeVisible();
  await expect(orderCard.getByRole("button", { name: "Edit food items for D265-10" })).toBeDisabled();
  await orderCard.getByRole("button", { name: "Cancel editing" }).click();
  await expect(orderCard.getByRole("button", { name: "Cancel editing" })).toBeHidden();
  expect(requests.filter((body) => body.action === "saveOrderEdits")).toHaveLength(0);
  await drawer.getByRole("button", { name: "Edit food items for D265-10" }).click();

  await orderCard.getByRole("button", { name: "+" }).click();

  await expect(orderCard).toContainText("Modify order quantities?");
  await expect(orderCard).toContainText("Shampoo: 2 → 3");
  await expect(orderCard.getByRole("button", { name: "Save modification" })).toHaveCount(0);
  await expect(orderCard.getByText("3", { exact: true })).toBeVisible();
  await orderCard.getByRole("button", { name: "+" }).click();
  await expect(orderCard).toContainText("Shampoo: 2 → 4");
  await expect(orderCard.getByText("4", { exact: true })).toBeVisible();
  await orderCard.getByRole("button", { name: "−" }).click();
  await expect(orderCard).toContainText("Shampoo: 2 → 3");
  await expect(orderCard.getByText("3", { exact: true })).toBeVisible();
  await expect(orderCard).toContainText("Shampoo");
  await orderCard.getByRole("button", { name: "Save changes" }).click();

  await expect.poll(() => requests.filter((body) => body.action === "saveOrderEdits")).toHaveLength(1);
  expect(requests.find((body) => body.action === "saveOrderEdits")).toMatchObject({
    orderId: 10,
    changes: [{ itemId: 20, quantity: 3, reason: "" }],
  });
});

test("Food Orders mobile edit controls stay in the action row", async ({ page }) => {
  await mockFoodOrderWorkflow(page, [], { amountPaid: 400, paymentStatus: "paid", paymentMethod: "cash" });
  await page.setViewportSize({ width: 390, height: 844 });
  await signInToManagement(page);

  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.locator("#admin-mobile-navigation").getByRole("button", { name: "Food Orders", exact: true }).click();
  await page.getByRole("button", { name: "Fetch Paid Orders" }).click();
  await page.getByRole("button", { name: "Pawan test" }).click();
  const drawer = page.locator(".fixed.inset-0.z-50");
  const orderCard = drawer.locator('[data-order-id="10"]');
  const actions = orderCard.getByTestId("food-order-actions-10");
  const editActions = orderCard.getByTestId("food-order-edit-actions-10");
  const paymentEdit = editActions.getByRole("button", { name: "Edit payment for D265-10" });
  const edit = orderCard.getByRole("button", { name: "Edit food items for D265-10" });

  await expect(actions).toBeVisible();
  await expect(actions).toContainText("23 Sep");
  await expect(editActions).toBeVisible();
  await expect(paymentEdit).toBeVisible();
  await expect(editActions.getByRole("button", { name: "Edit food items for D265-10" })).toBeVisible();
  await edit.click();
  await expect(actions).toBeVisible();
  await expect(actions.getByRole("button", { name: "Edit food items for D265-10" })).toBeDisabled();
  await expect(orderCard.getByRole("button", { name: "Cancel editing" })).toBeVisible();
});

test("Food Orders batch served edit lists every item and saves once", async ({ page }) => {
  const requests: Array<Record<string, unknown>> = [];
  await mockFoodOrderWorkflow(page, requests, {
    items: [
      { id: 20, menuItemId: 4, itemName: "Carts", itemPrice: 300, quantity: 1, lineTotal: 300, status: "active", pricingStatus: "fixed", notes: "" },
      { id: 21, menuItemId: 5, itemName: "Staff Food", itemPrice: 150, quantity: 1, lineTotal: 150, status: "active", pricingStatus: "fixed", notes: "" },
      { id: 22, menuItemId: 6, itemName: "Chicken Kebab", itemPrice: 220, quantity: 1, lineTotal: 220, status: "active", pricingStatus: "fixed", notes: "" },
    ],
    subtotal: 670,
    total: 670,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await signInToManagement(page);
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.locator("#admin-mobile-navigation").getByRole("button", { name: "Food Orders", exact: true }).click();
  await page.getByRole("button", { name: "Pawan test" }).click();

  const orderCard = page.locator('[data-order-id="10"]');
  await orderCard.getByRole("button", { name: "Edit food items for D265-10" }).click();
  await orderCard.getByRole("button", { name: "+" }).nth(0).click();
  await orderCard.getByRole("button", { name: "+" }).nth(1).click();
  await orderCard.getByRole("button", { name: "+" }).nth(2).click();
  await expect(orderCard).toContainText("Carts: 1 → 2");
  await expect(orderCard).toContainText("Staff Food: 1 → 2");
  await expect(orderCard).toContainText("Chicken Kebab: 1 → 2");
  await orderCard.getByRole("button", { name: "Guest complaint" }).click();
  await orderCard.getByRole("button", { name: "Save changes" }).click();

  await expect.poll(() => requests.filter((body) => body.action === "saveOrderEdits")).toHaveLength(1);
  expect(requests.find((body) => body.action === "saveOrderEdits")).toMatchObject({
    orderId: 10,
    changes: expect.arrayContaining([
      { itemId: 20, quantity: 2, reason: "Guest complaint" },
      { itemId: 21, quantity: 2, reason: "Guest complaint" },
      { itemId: 22, quantity: 2, reason: "Guest complaint" },
    ]),
  });
});

test("Food Orders retries the same draft safely and reverses quantities without a no-op summary", async ({ page }) => {
  const requests: Array<Record<string, unknown>> = [];
  await mockFoodOrderWorkflow(page, requests, { failFirstSave: true });
  await signInToManagement(page);
  await page.getByRole("button", { name: "Food Orders", exact: true }).click();
  await page.getByRole("button", { name: "Pawan test" }).click();
  const card = page.locator('[data-order-id="10"]');
  await card.getByRole("button", { name: "Edit food items for D265-10" }).click();
  for (let i = 0; i < 3; i++) await card.getByRole("button", { name: "+", exact: true }).click();
  await expect(card).toContainText("Shampoo: 2 → 5");
  await expect(card.getByText("5", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Guest complaint" }).click();
  await card.getByPlaceholder("Additional notes (optional)").fill("Keep this reason");
  for (let i = 0; i < 3; i++) await card.getByRole("button", { name: "−", exact: true }).click();
  await expect(card.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  await expect(card.getByText("Modify order quantities?", { exact: true })).toBeHidden();
  await card.getByRole("button", { name: "+", exact: true }).click();
  await expect(card.getByPlaceholder("Additional notes (optional)")).toHaveValue("Keep this reason");
  await card.getByRole("button", { name: "Save changes" }).click();
  await expect(card.getByRole("button", { name: "Save changes" })).toBeEnabled();
  await expect(card).toContainText("Shampoo: 2 → 3");
  await card.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => requests.filter((r) => r.action === "saveOrderEdits").length).toBe(2);
  const saves = requests.filter((r) => r.action === "saveOrderEdits");
  expect(saves[0].operationId).toBe(saves[1].operationId);
  expect(saves[0].changes).toEqual(saves[1].changes);
  expect(saves[0].changes).toEqual([{ itemId: 20, quantity: 3, reason: "Guest complaint — Keep this reason" }]);
});

test("Food Orders placed-order changes revert or cancel without saving", async ({ page }) => {
  const requests: Array<Record<string, unknown>> = [];
  await mockFoodOrderWorkflow(page, requests, { status: "placed" });
  await signInToManagement(page);
  await page.getByRole("button", { name: "Food Orders", exact: true }).click();
  await page.getByRole("button", { name: "Pawan test" }).click();
  const card = page.locator('[data-order-id="10"]');
  await card.getByRole("button", { name: "Edit food items for D265-10" }).click();
  await card.getByRole("button", { name: "+", exact: true }).click();
  await card.getByRole("button", { name: "−", exact: true }).click();
  await expect(card.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  await card.getByRole("button", { name: "+", exact: true }).click();
  await card.getByRole("button", { name: "Cancel editing" }).click();
  await card.getByRole("button", { name: "Edit food items for D265-10" }).click();
  await expect(card.getByText("2", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  expect(requests.filter((r) => r.action === "saveOrderEdits")).toHaveLength(0);
});

test("Food Orders shows unpaid cancel confirmation beside edit", async ({ page }) => {
  const requests: Array<Record<string, unknown>> = [];
  await mockFoodOrderWorkflow(page, requests);
  await page.setViewportSize({ width: 390, height: 844 });
  await signInToManagement(page);
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.locator("#admin-mobile-navigation").getByRole("button", { name: "Food Orders", exact: true }).click();
  await page.getByRole("button", { name: "Pawan test" }).click();

  const orderCard = page.locator('[data-order-id="10"]');
  const cancel = orderCard.getByRole("button", { name: "Cancel order D265-10" });
  await expect(cancel).toBeVisible();
  await cancel.click();
  await expect(orderCard).toContainText("Cancel order D265-10 for Pawan test?");
  await orderCard.getByRole("button", { name: "No" }).click();
  await expect(cancel).toBeVisible();
  await cancel.click();
  await orderCard.getByRole("button", { name: "Yes, cancel order" }).click();
  await expect.poll(() => requests.filter((body) => body.action === "cancelUnpaidOrder")).toHaveLength(1);
});

test("Food Orders hides whole-order cancellation for paid orders", async ({ page }) => {
  await mockFoodOrderWorkflow(page, [], { amountPaid: 400, paymentStatus: "paid", paymentMethod: "cash" });
  await page.setViewportSize({ width: 390, height: 844 });
  await signInToManagement(page);
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.locator("#admin-mobile-navigation").getByRole("button", { name: "Food Orders", exact: true }).click();
  await page.getByRole("button", { name: "Fetch Paid Orders" }).click();
  await page.getByRole("button", { name: "Pawan test" }).click();
  await expect(page.locator('[data-order-id="10"]').getByRole("button", { name: "Cancel order D265-10" })).toBeHidden();
});

for (const paymentState of [
  { name: "partial", paymentStatus: "partial", amountPaid: 200 },
  { name: "paid", paymentStatus: "paid", amountPaid: 400 },
] as const) {
  test(`Food Orders ${paymentState.name} orders support the same explicit edit lifecycle`, async ({ page }) => {
    const requests: Array<Record<string, unknown>> = [];
    await mockFoodOrderWorkflow(page, requests, paymentState);
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInToManagement(page);

    await page.getByRole("button", { name: "Food Orders", exact: true }).click();
    if (paymentState.name === "paid") await page.getByRole("button", { name: "Fetch Paid Orders" }).click();
    await page.getByRole("button", { name: "Pawan test" }).click();
    const drawer = page.locator(".fixed.inset-0.z-50");
    const orderCard = drawer.locator('[data-order-id="10"]');
    await orderCard.getByRole("button", { name: "Edit food items for D265-10" }).click();
    await expect(orderCard.getByRole("button", { name: "Cancel editing" })).toBeVisible();
    await orderCard.getByRole("button", { name: "+" }).click();
    await expect(orderCard).toContainText("Modify order quantities?");
    await expect(orderCard).toContainText("Shampoo: 2 → 3");
    await orderCard.getByRole("button", { name: "Save changes" }).click();

    await expect.poll(() => requests.filter((body) => body.action === "saveOrderEdits")).toHaveLength(1);
    expect(requests.find((body) => body.action === "saveOrderEdits")).toMatchObject({
      orderId: 10,
      changes: [{ itemId: 20, quantity: 3, reason: "" }],
    });
  });
}

test("in-page Management selectors keep their own selected state", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInToManagement(page);

  await page.getByRole("button", { name: "Account Settings", exact: true }).click();
  const employees = page.getByRole("button", { name: "Employees", exact: true });
  await expect(page.getByRole("button", { name: "Accounts", exact: true })).toBeVisible();
  await employees.click();
  await expect(employees).toHaveClass(/bg-brand-green text-white/);

  await page.getByRole("button", { name: "Booking Settings", exact: true }).click();
  const bookingSection = page.getByRole("navigation", { name: "Booking settings sections" }).getByRole("button", { name: "Payments & Readiness" });
  await bookingSection.click();
  await expect(bookingSection).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Channel Manager", exact: true }).click();
  const salesChannels = page.getByRole("button", { name: "Sales Channels", exact: true });
  await salesChannels.click();
  await expect(salesChannels).toHaveClass(/bg-brand-green text-white/);

  await page.getByRole("button", { name: "Audit", exact: true }).click();
  const auditSections = page.getByRole("button", { name: "Room & General", exact: true }).locator("..");
  const inventoryAudit = auditSections.getByRole("button", { name: "Inventory", exact: true });
  await inventoryAudit.click();
  await expect(inventoryAudit).toHaveClass(/bg-brand-green text-white/);

  await page.getByRole("button", { name: "Logs", exact: true }).click();
  const pmsLogs = page.getByRole("button", { name: "PMS", exact: true });
  await pmsLogs.click();
  await expect(pmsLogs).toHaveClass(/bg-brand-green text-white/);

  await page.getByRole("button", { name: "Website", exact: true }).click();
  const community = page.getByRole("tab", { name: "Community Area" });
  await expect(community).toBeEnabled();
  await community.click();
  await expect(community).toHaveAttribute("aria-selected", "true");
});

test("desktop navigation opens every top-level admin page", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInToManagement(page);

  const sections = [
    ["Dashboard", "dashboard"], ["Bookings", "bookings"], ["Beds", "beds"],
    ["Timeline", "timeline"], ["Inventory", "inventory"], ["Records", "records"],
    ["Food Orders", "foodOrders"], ["Accounts", "expenditure"], ["Splits", "splits"],
    ["Reviews", "reviews"], ["Management", "management"],
  ] as const;
  for (const [label, section] of sections) {
    await page.getByRole("button", { name: label, exact: true }).click();
    // The default dashboard section is intentionally represented by an empty
    // query, while every non-default section is encoded explicitly.
    await expect(page).toHaveURL(section === "dashboard"
      ? /\/admin(?:\?|$)/
      : new RegExp(`section=${section}(?:&|$)`), { timeout: 15_000 });
  }
});

test("desktop Management navigation opens every admin tab", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signInToManagement(page);

  const tabs = [
    ["Dorms", "dorms"], ["Users", "users"], ["Backup", "backup"], ["Audit", "audit"],
    ["Logs", "logs"], ["Health & Stats", "health"], ["History", "history"], ["Rates", "rates"],
    ["Website", "website"], ["Food Settings", "foodSettings"],
    ["Bulk Upload", "bulkUpload"], ["QR Codes", "qrGenerator"],
    ["Account Settings", "accountSettings"], ["Attendance", "attendance"], ["To Do", "tasks"],
    ["Server Sync", "serverSync"], ["Channel Manager", "channelManager"],
    ["Booking Settings", "bookingSettings"], ["Razorpay payments", "razorpayPayments"], ["Analytics", "analytics"], ["Links & QRs", "quickLinks"],
  ] as const;
  for (const [label, tab] of tabs) {
    await page.getByRole("button", { name: label, exact: true }).click();
    // Dorms is the default admin tab and therefore removes `tab` from the URL.
    await expect(page).toHaveURL(tab === "dorms"
      ? /section=management(?:$|#)/
      : new RegExp(`section=management&tab=${tab}(?:&|$)`));
    if (tab === "analytics") {
      await expect(page.getByRole("heading", { name: "Business analytics", exact: true })).toBeVisible();
    }
  }

  await page.getByRole("button", { name: "Razorpay payments", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Room", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Food", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Food payments" })).toBeVisible();

  // Menu and Bill Settings are grouped under the Food Settings navigation item.
  await page.getByRole("button", { name: "Food Settings", exact: true }).click();
  await expect(page).toHaveURL(/section=management&tab=foodSettings(?:&|$)/);
  for (const [label, tab] of [["Menu", "menu"], ["Bill Settings", "billSettings"]] as const) {
    await page.getByRole("tab", { name: label, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`section=management&tab=${tab}(?:&|$)`));
  }
});
