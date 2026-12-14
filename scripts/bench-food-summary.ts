// Run with tsx against a local production build. All API calls use synthetic data.
import { chromium } from "@playwright/test";
import { mockAdminShell, SAMPLE_ORDER } from "../e2e/helpers/foodMocks";

async function run() {
  const browser = await chromium.launch();
  try {
    const guest = { ...SAMPLE_ORDER, guestType: "hostel", guestName: "Bench guest", checkinId: 7 };
    const guests = Array.from({ length: 58 }, (_, i) => ({
      checkinId: 7 + i,
      name: i ? "Fixture " + i : guest.guestName,
      contact: guest.guestPhone,
      tabTotal: guest.total,
      orderCount: 1,
      latestOrderTime: guest.createdAt,
    }));
    const paid = Array.from({ length: 401 }, (_, i) => ({
      ...guest,
      guestName: "Fixture",
      id: 100 + i,
      checkinId: 8 + (i % 57),
      paymentStatus: "paid",
      amountPaid: guest.total,
      items: [],
    }));
    for (const width of [1280, 390]) {
      const metrics: number[][] = [];
      const cold = process.argv.includes("--cold");
      const port = process.argv.includes("--baseline") ? 3001 : 3000;
      const launch = async () => {
        const context = await browser.newContext({
          baseURL: `http://127.0.0.1:${port}`,
          viewport: { width, height: 900 },
        });
        const page = await context.newPage();
        const { foodRequests } = await mockAdminShell(page, {
          onFoodOrders(body) {
            if (body.action === "getGuestsWithTabs") return { json: { guests } };
            if (body.action === "getWalkinOrders") return { json: { orders: [] } };
            if (body.action === "getGuestTab" || body.action === "getOrderDetails")
              return { json: { orders: [guest] } };
            if (body.action === "listOrders" && body.paymentStatus) {
              const offset = Number(body.offset);
              return { json: { orders: paid.slice(offset, offset + 200) } };
            }
            return null;
          },
        });
        await page.route("**/api/admin/food-orders", async (route) => {
          await new Promise((resolve) => setTimeout(resolve, 80));
          await route.fallback();
        });
        await page.goto("/admin?section=foodOrders");
        await page.locator("#admin-user").fill("e2e-user");
        await page.locator("#admin-pw").fill("e2e-only-password");
        return { context, page, foodRequests };
      };
      const session = cold ? null : await launch();
      if (session) {
        await session.page.getByRole("button", { name: "Login" }).click();
        await session.page.locator("button:enabled").filter({ hasText: "Bench guest" }).waitFor();
      }
      for (let i = 0; i < 30; i++) {
        const { page, context, foodRequests } = session ?? (await launch());
        const card = page.getByRole("button", { name: /Bench guest/ });
        const n = foodRequests.length;
        const start = performance.now();
        await page
          .getByRole("button", { name: cold ? "Login" : "Refresh", exact: true })
          .first()
          .click();
        await page.waitForFunction(() =>
          Array.from(document.querySelectorAll("button")).some((b) => b.textContent?.includes("Bench guest")),
        );
        const shown = performance.now();
        await page.waitForFunction(() =>
          Array.from(document.querySelectorAll("button:enabled")).some((b) =>
            b.textContent?.includes("Bench guest"),
          ),
        );
        const complete = performance.now();
        await card.click();
        await page.waitForFunction(() => document.querySelector('[data-order-id="10"]'));
        const opened = performance.now();
        metrics.push([shown - start, complete - start, opened - complete, foodRequests.length - n]);
        if (cold) await context.close();
        else {
          await page.locator(".fixed.inset-0.z-50 button").first().click();
          await page.locator('[data-order-id="10"]').waitFor({ state: "hidden" });
        }
      }
      const quantiles = metrics[0].map((_, i) => {
        const values = metrics.map((m) => Math.round(m[i])).sort((a, b) => a - b);
        return [values[14], values[28]];
      });
      console.log(
        JSON.stringify({
          cold,
          width,
          samples: metrics.length,
          columns: ["first", "complete", "drawer", "requests"],
          quantiles,
        }),
      );
      await session?.context.close();
    }
  } finally {
    await browser.close();
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
