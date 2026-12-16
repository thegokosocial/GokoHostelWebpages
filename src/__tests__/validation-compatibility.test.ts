import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { websiteBookingSettingsSchema } from "@/lib/websiteBookingSettings";
import { checkinSchema } from "@/lib/checkinSchema";
import { POST } from "@/app/api/food/bills/qr/route";
import { getSetting } from "@/db/queries";

vi.mock("@/db/queries", () => ({ getSetting: vi.fn(async () => "static") }));
vi.mock("@/lib/runtime", () => ({ isPiRuntime: () => false }));
vi.mock("@/lib/razorpay", () => ({ workerEnv: () => ({}) }));
vi.mock("@/lib/foodQrPayment", () => ({ FoodQrError: class extends Error {} }));

it("rejects oversized holiday collections without evaluating each entry", () => {
  const holiday = { name: "Test", date: "2026-12-01", recurrence: "once" };
  expect(websiteBookingSettingsSchema.safeParse({calendarHolidays: Array(100).fill(holiday)}).success).toBe(true);
  const result = websiteBookingSettingsSchema.safeParse({calendarHolidays: Array(101).fill(null)});
  expect(result.error?.issues.map(i => i.code)).toEqual(["too_big"]);
});

it("keeps required check-in messages", () => {
  const messages = checkinSchema.safeParse({}).error?.issues.map(i => i.message);
  expect(messages).toContain("Please select a booking platform");
  expect(messages).toContain("Please select your ID type");
});

it("validates order count and legacy request keys before accessing payment settings", async () => {
  const key = "11111111-1111-1111-1111-111111111111";
  const submit = (count: number, requestKey = key) => POST(new NextRequest("https://example.test/api/food/bills/qr", {
    method: "POST", body: JSON.stringify({requestKey, orderIds: Array.from({length: count}, (_,i) => i+1), token: "test-link"}),
  }));
  expect((await submit(201)).status).toBe(400);
  expect((await submit(1, "invalid")).status).toBe(400);
  expect(getSetting).not.toHaveBeenCalled();
  expect(await (await submit(200)).json()).toMatchObject({mode: "static"});
  expect(getSetting).toHaveBeenCalledTimes(1);
});
