import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import * as fs from "fs";
import * as path from "path";

const q = vi.hoisted(() => ({
  getActiveCheckins: vi.fn(),
  getCheckinByIdempotencyKey: vi.fn(),
  claimCheckinSubmission: vi.fn(),
  releaseCheckinSubmissionClaim: vi.fn(),
  getAllBeds: vi.fn(),
  getRecentlyCheckedOutGuests: vi.fn(),
  getLatestCheckinByNormalizedPhone: vi.fn(),
  getSetting: vi.fn(),
  addCheckin: vi.fn(),
  incrementStat: vi.fn(),
  getMonthKey: vi.fn(() => "2026-08"),
  addAuditEntry: vi.fn(),
  addSystemLog: vi.fn(),
  dispatchPush: vi.fn(),
  isOfflineMode: vi.fn(() => true),
}));

vi.mock("@/db/queries", () => ({
  getActiveCheckins: q.getActiveCheckins,
  getCheckinByIdempotencyKey: q.getCheckinByIdempotencyKey,
  claimCheckinSubmission: q.claimCheckinSubmission,
  releaseCheckinSubmissionClaim: q.releaseCheckinSubmissionClaim,
  getAllBeds: q.getAllBeds,
  getRecentlyCheckedOutGuests: q.getRecentlyCheckedOutGuests,
  getLatestCheckinByNormalizedPhone: q.getLatestCheckinByNormalizedPhone,
  getSetting: q.getSetting,
  addCheckin: q.addCheckin,
  incrementStat: q.incrementStat,
  getMonthKey: q.getMonthKey,
  addAuditEntry: q.addAuditEntry,
  addSystemLog: q.addSystemLog,
}));

vi.mock("@/lib/googleApiFetch", () => ({
  driveUploadFile: vi.fn(),
  driveGetOrCreateFolder: vi.fn(),
  visionAnalyze: vi.fn(),
}));
vi.mock("@/lib/pushNotify", () => ({ dispatchPush: q.dispatchPush, notificationFirstName: (name: string) => name }));
vi.mock("@/lib/runtime", () => ({ isOfflineMode: q.isOfflineMode }));

import { GET as lookupGET } from "@/app/api/food/lookup/route";
import { POST as checkinPOST } from "@/app/api/checkin/route";
import { foodTaxPercent, parseFoodCheckoutGraceDays } from "@/lib/foodLookup";

const ROOT = path.resolve(__dirname, "../..");

describe("parseFoodCheckoutGraceDays", () => {
  it("keeps 0 and defaults invalid values to 10", () => {
    expect(parseFoodCheckoutGraceDays("0")).toBe(0);
    expect(parseFoodCheckoutGraceDays("10")).toBe(10);
    expect(parseFoodCheckoutGraceDays(null)).toBe(10);
    expect(parseFoodCheckoutGraceDays("")).toBe(10);
    expect(parseFoodCheckoutGraceDays("nope")).toBe(10);
  });
});

describe("foodTaxPercent", () => {
  it("keeps 0% and defaults empty/invalid to 5", () => {
    expect(foodTaxPercent(undefined)).toBe(5);
    expect(foodTaxPercent("")).toBe(5);
    expect(foodTaxPercent("nope")).toBe(5);
    expect(foodTaxPercent("0")).toBe(0);
    expect(foodTaxPercent(0)).toBe(0);
    expect(foodTaxPercent("12")).toBe(12);
  });
});

function lookupReq(phone?: string) {
  const url =
    phone === undefined
      ? "http://localhost/api/food/lookup"
      : `http://localhost/api/food/lookup?phone=${encodeURIComponent(phone)}`;
  return new NextRequest(url);
}

function checkinReq(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  if (!fields.idempotencyKey) fd.set("idempotencyKey", "dddddddd-dddd-4ddd-8ddd-dddddddddddd");
  return new NextRequest("http://localhost/api/checkin", { method: "POST", body: fd });
}

function checkinReqWithFiles(fields: Record<string, string>, visa = false) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  if (!fields.idempotencyKey) fd.set("idempotencyKey", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
  fd.append("idImages", new File(["passport"], "passport.jpg", { type: "image/jpeg" }));
  if (visa) fd.append("visaImages", new File(["visa"], "visa.jpg", { type: "image/jpeg" }));
  return new NextRequest("http://localhost/api/checkin", { method: "POST", body: fd });
}

describe("GET /api/food/lookup", () => {
  beforeEach(() => {
    for (const fn of Object.values(q)) fn.mockReset();
    q.getMonthKey.mockReturnValue("2026-08");
    q.getLatestCheckinByNormalizedPhone.mockResolvedValue(null);
  });

  it("returns found false for empty or invalid phone without querying", async () => {
    for (const phone of [undefined, "", "12", "abc"]) {
      const res = await lookupGET(lookupReq(phone));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ found: false, guests: [] });
    }
    expect(q.getSetting).not.toHaveBeenCalled();
    expect(q.getActiveCheckins).not.toHaveBeenCalled();
    expect(q.getAllBeds).not.toHaveBeenCalled();
    expect(q.getRecentlyCheckedOutGuests).not.toHaveBeenCalled();
    expect(q.getLatestCheckinByNormalizedPhone).not.toHaveBeenCalled();
  });

  it("matches an active checkin via real buildFoodLookupGuests", async () => {
    q.getSetting.mockResolvedValue("10");
    q.getActiveCheckins.mockResolvedValue([{ id: 1, name: "In House", contact: "+919876543210" }]);
    q.getAllBeds.mockResolvedValue([{ guestContact: "9876543210", dormName: "Palm", bedId: "A1" }]);
    q.getRecentlyCheckedOutGuests.mockResolvedValue([{ id: 2, name: "Left", contact: "9876543210" }]);

    const res = await lookupGET(lookupReq("+91 98765 43210"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      found: true,
      guests: [
        { checkinId: 1, name: "In House", phone: "9876543210", roomInfo: "Palm - Bed A1", checkedOut: false },
        { checkinId: 2, name: "Left", phone: "9876543210", roomInfo: "", checkedOut: true },
      ],
    });
    expect(q.getRecentlyCheckedOutGuests).toHaveBeenCalledWith(10);
    expect(q.getLatestCheckinByNormalizedPhone).not.toHaveBeenCalled();
  });

  it("skips getRecentlyCheckedOutGuests when grace days is 0", async () => {
    q.getSetting.mockResolvedValue("0");
    q.getActiveCheckins.mockResolvedValue([{ id: 1, name: "In House", contact: "9876543210" }]);
    q.getAllBeds.mockResolvedValue([]);
    q.getRecentlyCheckedOutGuests.mockResolvedValue([{ id: 9, name: "Should not appear", contact: "9876543210" }]);

    const res = await lookupGET(lookupReq("9876543210"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      found: true,
      guests: [{ checkinId: 1, name: "In House", phone: "9876543210", roomInfo: "", checkedOut: false }],
    });
    expect(q.getRecentlyCheckedOutGuests).not.toHaveBeenCalled();
  });

  it("defaults grace to 10 for null, blank, and NaN settings", async () => {
    q.getActiveCheckins.mockResolvedValue([]);
    q.getAllBeds.mockResolvedValue([]);
    q.getRecentlyCheckedOutGuests.mockResolvedValue([]);
    for (const value of [null, "", "nope"]) {
      q.getSetting.mockResolvedValue(value);
      await lookupGET(lookupReq("9876543210"));
      expect(q.getRecentlyCheckedOutGuests).toHaveBeenLastCalledWith(10);
    }
  });

  it("returns displayName from a past check-in when no active or grace-period guest matches", async () => {
    q.getSetting.mockResolvedValue("10");
    q.getActiveCheckins.mockResolvedValue([]);
    q.getAllBeds.mockResolvedValue([]);
    q.getRecentlyCheckedOutGuests.mockResolvedValue([]);
    q.getLatestCheckinByNormalizedPhone.mockResolvedValue({ id: 42, name: "Pawan", contact: "9876543210" });

    const res = await lookupGET(lookupReq("9876543210"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      found: false,
      guests: [],
      displayName: "Pawan",
    });
    expect(q.getLatestCheckinByNormalizedPhone).toHaveBeenCalledWith("9876543210");
  });

  it("returns found false when a query throws", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    q.getSetting.mockResolvedValue("10");
    q.getActiveCheckins.mockRejectedValue(new Error("d1 down"));
    q.getAllBeds.mockResolvedValue([]);
    q.getRecentlyCheckedOutGuests.mockResolvedValue([]);

    const res = await lookupGET(lookupReq("9876543210"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ found: false, guests: [] });
    err.mockRestore();
  });
});

describe("POST /api/checkin required fields", () => {
  beforeEach(() => {
    for (const fn of Object.values(q)) fn.mockReset();
    q.getMonthKey.mockReturnValue("2026-08");
    q.isOfflineMode.mockReturnValue(true);
    q.getCheckinByIdempotencyKey.mockResolvedValue(null);
    q.claimCheckinSubmission.mockResolvedValue(true);
    q.releaseCheckinSubmissionClaim.mockResolvedValue(undefined);
    q.getActiveCheckins.mockResolvedValue([]);
  });

  it("400s when name or contact is missing", async () => {
    const empty = await checkinPOST(checkinReq({}));
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({ error: "Missing required fields" });

    const noName = await checkinPOST(checkinReq({ contactNumber: "9876543210" }));
    expect(noName.status).toBe(400);
    expect(await noName.json()).toEqual({ error: "Missing required fields" });

    const noContact = await checkinPOST(checkinReq({ name: "Ada" }));
    expect(noContact.status).toBe(400);
    expect(await noContact.json()).toEqual({ error: "Missing required fields" });

    expect(q.addCheckin).not.toHaveBeenCalled();
  });

  it("rejects a foreign check-in without a visa at the API boundary", async () => {
    const res = await checkinPOST(checkinReqWithFiles({
      name: "Jean Dupont",
      contactNumber: "9876543210",
      nationality: "France",
      idType: "passport",
      arrivalDate: "2026-09-11",
      stayingDays: "2",
      comingFrom: "Paris",
      numberOfPersons: "1",
    }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "Visa document is required for non-Indian nationals",
      field: "visaImages",
    });
    expect(q.addCheckin).not.toHaveBeenCalled();
  });

  it("treats a repeated active self check-in as an idempotent success", async () => {
    q.addSystemLog.mockResolvedValue(undefined);
    q.getActiveCheckins.mockResolvedValue([{
      id: 42,
      status: "active",
      name: "Sameer Joshi",
      contact: "+919876543210",
      arrivalDate: "2026-09-11",
      stayingDays: "2",
      bookingId: "GOKO20260911ABC123",
    }]);

    const res = await checkinPOST(checkinReqWithFiles({
      name: "Sameer-Joshi",
      contactNumber: "98765 43210",
      nationality: "India",
      idType: "passport",
      arrivalDate: "2026-09-11",
      stayingDays: "2",
      comingFrom: "Bangalore",
      numberOfPersons: "1",
    }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, duplicate: true, checkinId: 42 });
    expect(q.addCheckin).not.toHaveBeenCalled();
  });

  it("still returns success when post-save notification delivery fails", async () => {
    q.isOfflineMode.mockReturnValue(false);
    q.getActiveCheckins.mockResolvedValue([]);
    q.dispatchPush.mockRejectedValue(new Error("push unavailable"));
    q.incrementStat.mockResolvedValue(undefined);
    q.addAuditEntry.mockResolvedValue(undefined);
    q.addSystemLog.mockResolvedValue(undefined);

    const res = await checkinPOST(checkinReqWithFiles({
      name: "Ada S",
      contactNumber: "98765 43211",
      nationality: "India",
      idType: "passport",
      arrivalDate: "2026-09-12",
      stayingDays: "2",
      comingFrom: "Bangalore",
      numberOfPersons: "1",
    }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(q.addCheckin).toHaveBeenCalledTimes(1);
  });

  it("saves foreign Form C data as a recoverable draft", async () => {
    q.addCheckin.mockResolvedValue(undefined);
    q.getActiveCheckins.mockResolvedValue([]);
    q.incrementStat.mockResolvedValue(undefined);
    q.addSystemLog.mockResolvedValue(undefined);
    q.addAuditEntry.mockResolvedValue(undefined);
    const res = await checkinPOST(checkinReqWithFiles({
      name: "Jean Dupont",
      contactNumber: "9876543210",
      nationality: "France",
      idType: "passport",
      arrivalDate: "2026-09-12",
      stayingDays: "2",
      comingFrom: "Paris",
      numberOfPersons: "1",
      arrivedFromCountry: "France",
      purposeOfVisit: "Tourism",
    }, true));
    expect(res.status).toBe(200);
    const saved = q.addCheckin.mock.calls[0][0];
    const formC = JSON.parse(saved.formCData);
    expect(formC.status).toBe("draft");
    expect(formC.draftId).toMatch(/^FCD-/);
    expect(formC.arrivedFromCountry).toBe("France");
  });
});

describe("Self-checkin, robots, sitemap, my-bills, bare routes", () => {
  const BARE_ROUTES = ["/admin", "/self-checkin", "/food-order", "/kitchen", "/my-bills", "/review"];
  function isBare(pathname: string) {
    return BARE_ROUTES.some((r) => pathname === r || pathname.startsWith(r + "/"));
  }

  it("keeps booking platform required while showing booking ID as optional", () => {
    const form = fs.readFileSync(path.join(ROOT, "src/components/forms/SelfCheckinForm.tsx"), "utf-8");
    const schema = fs.readFileSync(path.join(ROOT, "src/lib/checkinSchema.ts"), "utf-8");
    expect(form).toContain("Booking ID <span className=\"text-xs font-normal text-muted-foreground\">(optional)</span>");
    expect(form).not.toContain("Booking ID <span className=\"text-brand-red\">*</span>");
    expect(schema).not.toContain("Booking ID is required for this platform");
  });

  it("keeps explicit processing and completed states for self check-in", () => {
    const form = fs.readFileSync(path.join(ROOT, "src/components/forms/SelfCheckinForm.tsx"), "utf-8");
    expect(form).toContain('if (submitting)');
    expect(form).toContain("Please wait and do not press the submit button again.");
    expect(form).toContain("Your check-in was saved successfully.");
  });

  it("shows returning guests a usable previous ID preview", () => {
    const form = fs.readFileSync(path.join(ROOT, "src/components/forms/SelfCheckinForm.tsx"), "utf-8");
    expect(form).toContain("function driveFileId");
    expect(form).toContain('url.searchParams.get("id")');
    expect(form).toContain("PreviousDocumentPreview");
    expect(form).toContain("previewAttempt < 2");
    expect(form).toContain("Math.min(attempt + 1, 2)");
    expect(form).toContain('target="_blank"');
    expect(form).toContain('Preview unavailable');
    expect(form).toContain("const reusableId = d.idReuseAttestation ? reusableDriveLinks(d.idCardLink || \"\") : \"\"");
    expect(form).toContain("const reusableVisa = d.visaReuseAttestation ? reusableDriveLinks(d.visaLink || \"\") : \"\"");
    expect(form).toContain("setPrevIdCardLink(reusableId)");
    expect(form).toContain("setPrevVisaLink(reusableVisa)");
  });

  it("keeps foreign guest controls usable on touch screens", () => {
    const form = fs.readFileSync(path.join(ROOT, "src/components/forms/SelfCheckinForm.tsx"), "utf-8");
    expect(form).toContain("onPointerDown={(e) => {");
    expect(form).toContain('id="arrivedFromCountry"');
    expect(form).toContain('sticky bottom-0');
    expect(form).toContain('role="alert"');
  });

  it("keeps FRRO submission desktop-only with visible credential controls", () => {
    const records = fs.readFileSync(path.join(ROOT, "src/components/admin/AdminRecords.tsx"), "utf-8");
    const route = fs.readFileSync(path.join(ROOT, "src/app/api/admin/checkins/route.ts"), "utf-8");
    expect(records).toContain("Review & Submit (Desktop)");
    expect(records).not.toContain("Mobile: Copy Script");
    expect(records).toContain('aria-label={showFrroPassword ? "Hide FRRO password" : "Show FRRO password"}');
    expect(records).toContain("Delete incorrect entry");
    expect(records).toContain("formCSubmissionGuardrails");
    expect(records).not.toContain("India and home-country phone numbers are identical");
    expect(records).toContain("frro-setup-macos-linux.sh");
    expect(records).toContain("frro-setup-windows.ps1");
    expect(records).toContain("do not open the .sh file directly");
    expect(records).toContain("/shutdown");
    const helper = fs.readFileSync(path.join(ROOT, "scripts/frro-server.ts"), "utf-8");
    expect(helper).toContain("activeJobs");
    expect(helper).toContain('app.post("/shutdown"');
    expect(helper).toContain("idle timeout");
    expect(helper).toContain("FRRO_IDLE_TIMEOUT_MS");
    const setup = fs.readFileSync(path.join(ROOT, "public/frro-setup-macos-linux.sh"), "utf-8");
    expect(setup).toContain("npm install --prefix scripts");
    expect(setup).toContain("rev-parse --verify HEAD");
    expect(setup).toContain("incomplete-");
    expect(setup).toContain("already running");
    expect(route).toContain("removeFormCSubmission: \"admin_only\"");
  });

  it("switches Records cleanly between custom and quick month date filters", () => {
    const records = fs.readFileSync(path.join(ROOT, "src/components/admin/AdminRecords.tsx"), "utf-8");
    expect(records).toContain('setActiveRange(null);\n    setRangeStart("");\n    setRangeEnd("");\n    loadTab(month);');
    expect(records).toContain("const requestId = ++recordsRequestId.current;");
    expect(records).toContain("if (requestId !== recordsRequestId.current) return;");
    expect(records).toContain("if (requestId === recordsRequestId.current) setLoading(false);");
    expect(records).toContain("setActiveRange({ start: rangeStart, end: rangeEnd });");
  });

  it("distinguishes Records booking hard-delete from check-in delete icons", () => {
    const records = fs.readFileSync(path.join(ROOT, "src/components/admin/AdminRecords.tsx"), "utf-8");
    expect(records).toContain("CalendarXIcon");
    expect(records).toContain("hardDeleteRecordsWalkinBooking");
    expect(records).toContain("Delete check-in record");
    expect(records).toContain("Delete record");
  });

  it("keeps admin tables inside their intended scroll containers", () => {
    const adminPage = fs.readFileSync(path.join(ROOT, "src/app/admin/page.tsx"), "utf-8");
    expect(adminPage).toContain('section === "records"');
    const files = [
      "AdminRecords.tsx",
      "AdminBookings.tsx",
      "AdminBedHistory.tsx",
      "AdminBillRecords.tsx",
      "AdminFoodBill.tsx",
      "AdminMenuManagement.tsx",
      "AdminRoomRevenue.tsx",
      "ManagementAudit.tsx",
      "booking-dashboard/BookingTableView.tsx",
    ];
    for (const file of files) {
      const source = fs.readFileSync(path.join(ROOT, "src/components/admin", file), "utf-8");
      if (file === "AdminRecords.tsx") {
        expect(source).toContain("sticky top-0");
        expect(source).toContain("overflow-x-auto overflow-y-visible");
      } else if (file === "booking-dashboard/BookingTableView.tsx") {
        expect(source).toContain("sticky top-0");
        expect(source).toContain("overflow-x-auto overflow-y-visible");
      } else if (file === "ManagementAudit.tsx") {
        expect(source).toContain("Audit Logs");
        expect(source).toContain("overflow-x-auto overflow-y-visible overscroll-x-contain");
        expect(source).toContain("touch-action:pan-x_pan-y");
        expect(source).toContain('useState<"records" | "table">');
        expect(source).toContain('setViewMode("records")');
        expect(source).toContain('setViewMode("table")');
        expect(source).toContain("aria-expanded={isExpanded}");
        expect(source).toContain("min-w-[700px]");
        expect(source).toContain("max-w-full min-w-0");
        expect(source).toContain("sticky top-0");
        expect(source).toContain("formatAuditDetails");
      } else if (["AdminBillRecords.tsx", "AdminFoodBill.tsx", "AdminRoomRevenue.tsx", "AdminMenuManagement.tsx"].includes(file)) {
        expect(source).toContain("overflow-x-auto overflow-y-visible overscroll-x-contain");
        expect(source).toContain("touch-action:pan-x_pan-y");
        expect(source).not.toContain("sticky top-[4.5rem]");
        expect(source).not.toContain("overflow-x-clip");
      } else {
        expect(source).toContain("sticky top-[4.5rem]");
        expect(source).toContain("overflow-x-clip");
      }
      expect(source).not.toContain("overflow-visible");
      if (file !== "AdminRecords.tsx" && file !== "booking-dashboard/BookingTableView.tsx" && file !== "ManagementAudit.tsx" && !["AdminBillRecords.tsx", "AdminFoodBill.tsx", "AdminRoomRevenue.tsx", "AdminMenuManagement.tsx"].includes(file)) {
        expect(source).not.toMatch(/overflow-x-auto[\s\S]{0,300}<table/);
      }
    }
  });

  it("keeps the Welcome heading on the server page and ssr:false on the island only", () => {
    const page = fs.readFileSync(path.join(ROOT, "src/app/self-checkin/page.tsx"), "utf-8");
    const island = fs.readFileSync(path.join(ROOT, "src/components/forms/SelfCheckinFormIsland.tsx"), "utf-8");
    expect(page).toContain("Welcome to Goko Hostel");
    expect(page).toContain("SelfCheckinFormIsland");
    expect(page).toContain("HeroBackdrop");
    expect(page).toContain("heroLoopVideo");
    expect(page).toContain("goko-hero-title");
    expect(page).not.toContain("ssr: false");
    expect(island).toContain("ssr: false");
  });

  it("frosts self-checkin form shells over the hero video", () => {
    const form = fs.readFileSync(path.join(ROOT, "src/components/forms/SelfCheckinForm.tsx"), "utf-8");
    expect(form).toContain("goko-glass-panel");
    expect(form).toContain("goko-glass-chip");
    expect(form).not.toContain("border border-brand-mist bg-white dark:bg-card p-6 shadow-card");
    expect(form).toContain('goko-glass-chip mt-4 rounded-2xl border border-brand-green/30');
  });

  it("disallows /review in robots and lists /reviews in the sitemap", () => {
    const robots = fs.readFileSync(path.join(ROOT, "src/app/robots.ts"), "utf-8");
    const sitemap = fs.readFileSync(path.join(ROOT, "src/app/sitemap.ts"), "utf-8");
    expect(robots).toContain('"/review/"');
    expect(robots).not.toMatch(/"\/review"(?!\/)/);
    expect(robots).not.toMatch(/"\/reviews"/);
    expect(sitemap).toMatch(/"\/reviews"/);
    expect(sitemap).not.toMatch(/"\/review"(?!s)/);
  });

  it("marks my-bills layout force-static", () => {
    expect(fs.readFileSync(path.join(ROOT, "src/app/my-bills/layout.tsx"), "utf-8")).toContain(
      'export const dynamic = "force-static"',
    );
  });

  it("treats /reviews as chrome and /review/x as bare without importing ShellWrapper", () => {
    const wrapper = fs.readFileSync(path.join(ROOT, "src/components/layout/ShellWrapper.tsx"), "utf-8");
    expect(wrapper).toContain(
      'const BARE_ROUTES = ["/admin", "/self-checkin", "/food-order", "/kitchen", "/my-bills", "/review"]',
    );
    expect(isBare("/reviews")).toBe(false);
    expect(isBare("/review/x")).toBe(true);
  });
});
