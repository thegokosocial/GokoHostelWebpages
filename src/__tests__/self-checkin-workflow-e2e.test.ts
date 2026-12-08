import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  DIGILOCKER_AADHAAR_WITH_ADDRESS,
  DARSHAN_AADHAAR_BACK_ONLY,
  DL_WITH_TRANSPORT,
  INDIAN_PASSPORT_BIO,
  INDIAN_PASSPORT_WITH_ADDRESS,
  LIKITHA_AADHAAR_FRONT,
  PRAVALLIKA_PAN,
  SUGUMAR_AADHAAR_BOTH,
  VOTER_ID,
} from "./fixtures/id-ocr";
import { isStaffReviewValidation, messageFromCheckinFailure } from "@/lib/checkinSubmitError";
import { verifiedFromIdValidation } from "@/lib/validateIdDocument";
import { issueCheckinReuseAttestation } from "@/lib/checkinReuseAttestation";

const q = vi.hoisted(() => ({
  getActiveCheckins: vi.fn(),
  getCheckinByIdempotencyKey: vi.fn(),
  claimCheckinSubmission: vi.fn(),
  releaseCheckinSubmissionClaim: vi.fn(),
  getSetting: vi.fn(),
  addCheckin: vi.fn(),
  incrementStat: vi.fn(),
  getMonthKey: vi.fn(() => "2026-09"),
  addAuditEntry: vi.fn(),
  addSystemLog: vi.fn(),
  dispatchPush: vi.fn(),
  isOfflineMode: vi.fn(() => false),
  visionAnalyze: vi.fn(),
  driveUploadFile: vi.fn(),
  driveGetOrCreateFolder: vi.fn(),
}));

vi.mock("@/db/queries", () => ({
  getActiveCheckins: q.getActiveCheckins,
  getCheckinByIdempotencyKey: q.getCheckinByIdempotencyKey,
  claimCheckinSubmission: q.claimCheckinSubmission,
  releaseCheckinSubmissionClaim: q.releaseCheckinSubmissionClaim,
  getSetting: q.getSetting,
  addCheckin: q.addCheckin,
  incrementStat: q.incrementStat,
  getMonthKey: q.getMonthKey,
  addAuditEntry: q.addAuditEntry,
  addSystemLog: q.addSystemLog,
}));

vi.mock("@/lib/googleApiFetch", () => ({
  visionAnalyze: q.visionAnalyze,
  driveUploadFile: q.driveUploadFile,
  driveGetOrCreateFolder: q.driveGetOrCreateFolder,
}));

vi.mock("@/lib/pushNotify", () => ({
  dispatchPush: q.dispatchPush,
  notificationFirstName: (name: string) => name.split(/\s+/)[0] || name,
}));

vi.mock("@/lib/runtime", () => ({ isOfflineMode: q.isOfflineMode }));

vi.mock("@/lib/guestBookingRateLimit", () => ({
  guestBookingRateLimit: () => true,
  assertGuestOrigin: () => undefined,
}));

import { POST as checkinPOST } from "@/app/api/checkin/route";
import { POST as validateIdPOST } from "@/app/api/validate-id/route";

function visionOk(text: string) {
  return {
    text,
    labels: ["document", "identity document", "text"],
    objects: ["card"],
    safeSearch: { adult: "VERY_UNLIKELY", spoof: "VERY_UNLIKELY", violence: "VERY_UNLIKELY", medical: "VERY_UNLIKELY", racy: "VERY_UNLIKELY" },
    isPdf: false,
  };
}

function baseFields(over: Record<string, string> = {}) {
  return {
    name: "Sugumar G",
    contactNumber: "9741707135",
    nationality: "India",
    idType: "aadhaar",
    arrivalDate: "2026-09-26",
    arrivalTime: "18:01",
    stayingDays: "2",
    comingFrom: "Bangalore",
    numberOfPersons: "1",
    emergencyName: "friend",
    emergencyPhone: "9741707135",
    bookingPlatform: "Walk-in",
    ...over,
  };
}

function idFile(name = "id.jpg") {
  return new File(["fake-id-bytes"], name, { type: "image/jpeg" });
}

function checkinRequest(fields: Record<string, string>, files: File[] = [idFile()]) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  if (!fields.idempotencyKey) fd.set("idempotencyKey", "cccccccc-cccc-4ccc-8ccc-cccccccccccc");
  for (const f of files) fd.append("idImages", f);
  return new NextRequest("http://localhost/api/checkin", {
    method: "POST",
    body: fd,
    headers: { origin: "http://localhost" },
  });
}

function validateRequest(fields: {
  idType?: string;
  guestName?: string;
  nationality?: string;
  category?: string;
  file?: File;
}) {
  const fd = new FormData();
  fd.append("file", fields.file || idFile());
  fd.append("category", fields.category || "id");
  if (fields.idType) fd.append("idType", fields.idType);
  if (fields.guestName) fd.append("guestName", fields.guestName);
  if (fields.nationality) fd.append("nationality", fields.nationality);
  return new NextRequest("http://localhost/api/validate-id", { method: "POST", body: fd });
}

/** Guest UI gate: submit unlocked after verify success or soft service error. */
function guestCanSubmit(state: {
  validationEnabled: boolean;
  idValidated: boolean;
  idServerError: boolean;
  hasPrevId: boolean;
  hasIdFiles: boolean;
}) {
  if (!state.validationEnabled) return true;
  if (state.hasPrevId) return true;
  if (state.idValidated || state.idServerError) return true;
  return !state.hasIdFiles;
}

describe("self-check-in mock E2E workflows", () => {
  beforeEach(() => {
    for (const fn of Object.values(q)) fn.mockReset();
    q.getMonthKey.mockReturnValue("2026-09");
    q.isOfflineMode.mockReturnValue(false);
    q.getActiveCheckins.mockResolvedValue([]);
    q.getCheckinByIdempotencyKey.mockResolvedValue(null);
    q.claimCheckinSubmission.mockResolvedValue(true);
    q.releaseCheckinSubmissionClaim.mockResolvedValue(undefined);
    q.getSetting.mockResolvedValue("on");
    q.addCheckin.mockResolvedValue(undefined);
    q.incrementStat.mockResolvedValue(undefined);
    q.addAuditEntry.mockResolvedValue(undefined);
    q.addSystemLog.mockResolvedValue(undefined);
    q.dispatchPush.mockResolvedValue(undefined);
    q.driveUploadFile.mockResolvedValue("https://drive.google.com/file/d/mockId/view");
    q.driveGetOrCreateFolder.mockResolvedValue("month-folder");
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_KEY", JSON.stringify({
      client_email: "vision@test.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----\n",
    }));
    vi.stubEnv("GOOGLE_DRIVE_FOLDER_ID", "root-folder");
    vi.stubEnv("CHECKIN_VALIDATION_TOKEN_SECRET", "01234567890123456789012345678901");
  });

  describe("happy path: verify then complete", () => {
    it("accepts full Aadhaar OCR on validate-id and persists verified=yes on check-in", async () => {
      q.visionAnalyze.mockResolvedValue(visionOk(SUGUMAR_AADHAAR_BOTH));

      const validateRes = await validateIdPOST(validateRequest({
        idType: "aadhaar",
        guestName: "Sugumar G",
        nationality: "India",
      }));
      expect(validateRes.status).toBe(200);
      const validated = await validateRes.json();
      expect(validated.valid).toBe(true);
      expect(validated.nameMatchQuality).toBe("full");
      expect(isStaffReviewValidation(validated)).toBe(false);
      expect(verifiedFromIdValidation(validated)).toBe("yes");
      expect(guestCanSubmit({
        validationEnabled: true,
        idValidated: true,
        idServerError: false,
        hasPrevId: false,
        hasIdFiles: true,
      })).toBe(true);

      const checkinRes = await checkinPOST(checkinRequest(baseFields()));
      expect(checkinRes.status).toBe(200);
      expect(await checkinRes.json()).toEqual({ success: true });
      expect(q.addCheckin).toHaveBeenCalledTimes(1);
      const saved = q.addCheckin.mock.calls[0][0];
      expect(saved.verified).toBe("yes");
      expect(saved.name).toBe("Sugumar G");
      expect(saved.idCardLink).toContain("drive.google.com");
      expect(saved.bookingPlatform).toBe("Walk-in");
      expect(saved.bookingId).toMatch(/^GOKO/);
    });
  });

  describe("both-sides hard reject (Aadhaar / Indian passport)", () => {
    it("rejects Aadhaar front-only (missing address) on validate and check-in", async () => {
      q.visionAnalyze.mockResolvedValue(visionOk(LIKITHA_AADHAAR_FRONT));

      const validateRes = await validateIdPOST(validateRequest({
        idType: "aadhaar",
        guestName: "Likitha P",
        nationality: "India",
      }));
      const validated = await validateRes.json();
      expect(validated.valid).toBe(false);
      expect(validated.needsBackSide).toBe(true);
      expect(validated.layers).toContain("address_missing");
      expect(isStaffReviewValidation(validated)).toBe(false);

      const checkinRes = await checkinPOST(checkinRequest(baseFields({
        name: "Likitha P",
        contactNumber: "9000000001",
      })));
      expect(checkinRes.status).toBe(422);
      expect(q.addCheckin).not.toHaveBeenCalled();
    });

    it("complete name mismatch rejects validation and direct submission before Drive or persistence", async () => {
      q.visionAnalyze.mockResolvedValue(visionOk(DL_WITH_TRANSPORT));

      const validateRes = await validateIdPOST(validateRequest({
        idType: "driving_licence",
        guestName: "Sameer Joshi",
        nationality: "India",
      }));
      const validated = await validateRes.json();
      expect(validated.valid).toBe(false);
      expect(validated.nameMatchQuality).toBe("none");
      expect(validated.layers).toContain("name_mismatch");
      expect(validated.message).toMatch(/does not show your name.*assisted check-in/i);
      expect(validated.attestation).toBeUndefined();

      const checkinRes = await checkinPOST(checkinRequest(baseFields({
        name: "Sameer Joshi",
        idType: "driving_licence",
        contactNumber: "9000000002",
      })));
      expect(checkinRes.status).toBe(422);
      expect(q.addCheckin).not.toHaveBeenCalled();
      expect(q.driveUploadFile).not.toHaveBeenCalled();
    });

    it("Vision outage is the only pending staff-review fallback", async () => {
      q.visionAnalyze.mockRejectedValue(new Error("Vision annotate 403"));

      const validateRes = await validateIdPOST(validateRequest({
        idType: "aadhaar",
        guestName: "Pawan Dhiran",
        nationality: "India",
      }));
      expect(validateRes.status).toBe(503);
      const validated = await validateRes.json();
      expect(validated.valid).toBe(false);
      expect(validated.unavailable).toBe(true);
      expect(validated.layers).toContain("validation_unavailable");

      q.visionAnalyze.mockRejectedValue(new Error("Vision annotate 403"));
      const checkinRes = await checkinPOST(checkinRequest(baseFields({
        name: "Pawan Dhiran",
        contactNumber: "9000000003",
      }), [idFile("front.jpg")]));
      expect(checkinRes.status).toBe(200);
      expect(q.addCheckin.mock.calls[0][0].verified).toBe("pending");
    });

    it("Vision throw with DigiLocker-style single PDF still pending", async () => {
      q.visionAnalyze.mockRejectedValue(new Error("Vision annotate 403"));
      const pdf = new File(["fake-pdf"], "aadhaar.pdf", { type: "application/pdf" });
      const checkinRes = await checkinPOST(checkinRequest(baseFields({
        name: "Pawan Dhiran",
        contactNumber: "9000000033",
      }), [pdf]));
      expect(checkinRes.status).toBe(200);
      expect(q.addCheckin.mock.calls[0][0].verified).toBe("pending");
    });

    it("rejects a password-protected PDF before Vision or Drive upload", async () => {
      const pdf = new File(["%PDF-1.7\ntrailer << /Encrypt 5 0 R >>"], "locked.pdf", { type: "application/pdf" });
      const validateRes = await validateIdPOST(validateRequest({ file: pdf }));
      expect(validateRes.status).toBe(422);
      expect((await validateRes.json()).error).toMatch(/password-protected/i);
      expect(q.visionAnalyze).not.toHaveBeenCalled();

      const checkinRes = await checkinPOST(checkinRequest(baseFields(), [pdf]));
      expect(checkinRes.status).toBe(422);
      expect((await checkinRes.json()).error).toMatch(/unlocked PDF or a photo/i);
      expect(q.driveUploadFile).not.toHaveBeenCalled();
    });

    it("Vision throw with 1 DL file soft-allows check-in as pending", async () => {
      q.visionAnalyze.mockRejectedValue(new Error("Vision annotate 403"));
      const checkinRes = await checkinPOST(checkinRequest(baseFields({
        name: "Pawan Dhiran",
        idType: "driving_licence",
        contactNumber: "9000000034",
      }), [idFile("dl.jpg")]));
      expect(checkinRes.status).toBe(200);
      expect(q.addCheckin.mock.calls[0][0].verified).toBe("pending");
    });

    it("unreadable OCR rejects instead of creating a staff-review check-in", async () => {
      q.visionAnalyze.mockResolvedValue(visionOk("tiny"));

      const validateRes = await validateIdPOST(validateRequest({
        idType: "aadhaar",
        guestName: "Guest",
        nationality: "India",
      }));
      const validated = await validateRes.json();
      expect(validated.valid).toBe(false);
      expect(validated.layers).toContain("unreadable");

      const checkinRes = await checkinPOST(checkinRequest(baseFields({
        name: "Guest",
        contactNumber: "9000000004",
      })));
      expect(checkinRes.status).toBe(422);
      expect(q.addCheckin).not.toHaveBeenCalled();
    });
  });

  describe("multi-file ownership", () => {
    it("does not let a name on a separate non-holder page satisfy ID ownership", async () => {
      q.visionAnalyze
        .mockResolvedValueOnce(visionOk(DL_WITH_TRANSPORT.replace(/Pawan Dhiran/gi, "Chinmay")))
        .mockResolvedValueOnce(visionOk("Guest declaration: Sai Nikhil"));
      const fd = new FormData();
      fd.append("file", idFile("licence.jpg"));
      fd.append("file", idFile("declaration.jpg"));
      fd.set("category", "id");
      fd.set("idType", "driving_licence");
      fd.set("guestName", "Sai Nikhil");
      fd.set("nationality", "India");
      const res = await validateIdPOST(new NextRequest("http://localhost/api/validate-id", { method: "POST", body: fd }));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.valid).toBe(false);
      expect(body.nameMatchQuality).toBe("none");
    });

    it("rejects more than two public ID uploads before Vision", async () => {
      const fd = new FormData();
      for (const name of ["one.jpg", "two.jpg", "three.jpg"]) fd.append("file", idFile(name));
      fd.set("category", "id");
      const res = await validateIdPOST(new NextRequest("http://localhost/api/validate-id", { method: "POST", body: fd }));
      expect(res.status).toBe(422);
      expect((await res.json()).error).toMatch(/at most 2 ID/i);
      expect(q.visionAnalyze).not.toHaveBeenCalled();
    });

    it("normalizes a valid extension-only mobile upload before Vision", async () => {
      q.visionAnalyze.mockResolvedValue(visionOk(SUGUMAR_AADHAAR_BOTH));
      const file = new File(["extension-only"], "aadhaar.jpg", { type: "" });
      const res = await validateIdPOST(validateRequest({ file, idType: "aadhaar", guestName: "Sugumar G", nationality: "India" }));
      expect(res.status).toBe(200);
      expect(q.visionAnalyze).toHaveBeenCalledWith(expect.any(String), "image/jpeg");
    });
  });

  describe("hard rejects still stop the guest", () => {
    it("PAN card soft-fails validate and 422s check-in without insert", async () => {
      q.visionAnalyze.mockResolvedValue(visionOk(PRAVALLIKA_PAN));

      const validateRes = await validateIdPOST(validateRequest({
        idType: "aadhaar",
        guestName: "Pravallika H",
        nationality: "India",
      }));
      const validated = await validateRes.json();
      expect(validated.valid).toBe(false);
      expect(validated.layers).toContain("unsupported_pan");
      expect(guestCanSubmit({
        validationEnabled: true,
        idValidated: false,
        idServerError: false,
        hasPrevId: false,
        hasIdFiles: true,
      })).toBe(false);

      const checkinRes = await checkinPOST(checkinRequest(baseFields({
        name: "Pravallika H",
        contactNumber: "9000000005",
      })));
      expect(checkinRes.status).toBe(422);
      const body = await checkinRes.json();
      expect(body.error).toMatch(/PAN/i);
      expect(q.addCheckin).not.toHaveBeenCalled();
    });

    it("voter ID hard-rejects on check-in", async () => {
      q.visionAnalyze.mockResolvedValue(visionOk(VOTER_ID));
      const checkinRes = await checkinPOST(checkinRequest(baseFields({
        name: "Test User",
        contactNumber: "9000000006",
      })));
      expect(checkinRes.status).toBe(422);
      expect(await checkinRes.json()).toMatchObject({ field: "idImages" });
      expect(q.addCheckin).not.toHaveBeenCalled();
    });

    it("type mismatch hard-rejects with fix message", async () => {
      q.visionAnalyze.mockResolvedValue(visionOk(SUGUMAR_AADHAAR_BOTH));
      const checkinRes = await checkinPOST(checkinRequest(baseFields({
        idType: "passport",
        contactNumber: "9000000007",
      })));
      expect(checkinRes.status).toBe(422);
      const body = await checkinRes.json();
      expect(body.error).toMatch(/aadhaar/i);
      expect(q.addCheckin).not.toHaveBeenCalled();
    });

    it("SafeSearch adult content hard-rejects", async () => {
      q.visionAnalyze.mockResolvedValue({
        ...visionOk(SUGUMAR_AADHAAR_BOTH),
        safeSearch: { adult: "VERY_LIKELY", spoof: "VERY_UNLIKELY", violence: "VERY_UNLIKELY", medical: "VERY_UNLIKELY", racy: "VERY_UNLIKELY" },
      });
      const checkinRes = await checkinPOST(checkinRequest(baseFields({
        contactNumber: "9000000008",
      })));
      expect(checkinRes.status).toBe(422);
      expect(q.addCheckin).not.toHaveBeenCalled();
    });
  });

  describe("guest UI submit gate + error surfacing", () => {
    it("unlocks submit on soft service failure without idValidated", () => {
      expect(guestCanSubmit({
        validationEnabled: true,
        idValidated: false,
        idServerError: true,
        hasPrevId: false,
        hasIdFiles: true,
      })).toBe(true);
    });

    it("maps API failure bodies the way Complete Check-in should show them", () => {
      expect(messageFromCheckinFailure(500, { error: "Database temporarily unavailable. Please try again." }))
        .toBe("Database temporarily unavailable. Please try again.");
      expect(messageFromCheckinFailure(429, { error: "Too many submissions. Please try again later." }))
        .toMatch(/too many/i);
      expect(messageFromCheckinFailure(400, { error: "Missing required fields" })).toBe("Missing required fields");
      expect(messageFromCheckinFailure(422, { error: "PAN card detected. Please upload Aadhaar, Driving Licence, or Passport." }))
        .toMatch(/PAN/i);
    });

    it("surfaces missing-fields 400 as guest-readable error (not generic front desk)", async () => {
      const fd = new FormData();
      fd.set("idempotencyKey", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
      fd.set("contactNumber", "9000000009");
      const bare = await checkinPOST(new NextRequest("http://localhost/api/checkin", {
        method: "POST",
        body: fd,
        headers: { origin: "http://localhost" },
      }));
      expect(bare.status).toBe(400);
      const body = await bare.json();
      expect(messageFromCheckinFailure(bare.status, body)).toBe("Missing required fields");
    });
  });

  describe("edge workflows", () => {
    it("reuses a signed previous ID without Vision and marks verified yes", async () => {
      const fd = new FormData();
      for (const [k, v] of Object.entries(baseFields({ contactNumber: "9000000010" }))) fd.set(k, v);
      fd.set("idempotencyKey", "cccccccc-cccc-4ccc-8ccc-cccccccccccc");
      fd.set("prevIdCardLink", "https://drive.google.com/file/d/prev/view");
      fd.set("prevIdReuseAttestation", await issueCheckinReuseAttestation({
        category: "id", name: "Sugumar G", contact: "9000000010", nationality: "India", idType: "aadhaar",
        links: "https://drive.google.com/file/d/prev/view", verified: "yes",
      }) || "");
      const res = await checkinPOST(new NextRequest("http://localhost/api/checkin", {
        method: "POST",
        body: fd,
        headers: { origin: "http://localhost" },
      }));
      expect(res.status).toBe(200);
      expect(q.visionAnalyze).not.toHaveBeenCalled();
      expect(q.addCheckin.mock.calls[0][0].verified).toBe("yes");
      expect(q.addCheckin.mock.calls[0][0].idCardLink).toContain("prev");
    });

    it("rejects an unsigned arbitrary previous Drive link", async () => {
      const fd = new FormData();
      for (const [k, v] of Object.entries(baseFields({ contactNumber: "9000000018" }))) fd.set(k, v);
      fd.set("idempotencyKey", "cccccccc-cccc-4ccc-8ccc-cccccccccc18");
      fd.set("prevIdCardLink", "https://drive.google.com/file/d/arbitrary/view");
      const res = await checkinPOST(new NextRequest("http://localhost/api/checkin", {
        method: "POST", body: fd, headers: { origin: "http://localhost" },
      }));
      expect(res.status).toBe(400);
      expect(q.visionAnalyze).not.toHaveBeenCalled();
    });

    it("does not reuse a failed-upload placeholder as identity evidence", async () => {
      const fd = new FormData();
      for (const [k, v] of Object.entries(baseFields({ contactNumber: "9000000017" }))) fd.set(k, v);
      fd.set("idempotencyKey", "cccccccc-cccc-4ccc-8ccc-cccccccccc17");
      fd.set("prevIdCardLink", "Upload failed");
      const res = await checkinPOST(new NextRequest("http://localhost/api/checkin", {
        method: "POST", body: fd, headers: { origin: "http://localhost" },
      }));
      expect(res.status).toBe(400);
      expect(q.addCheckin).not.toHaveBeenCalled();
    });

    it("does not bypass public ID validation when image_validation is off", async () => {
      q.getSetting.mockResolvedValue("off");
      q.visionAnalyze.mockResolvedValue(visionOk(PRAVALLIKA_PAN));
      const res = await checkinPOST(checkinRequest(baseFields({ contactNumber: "9000000011" })));
      expect(res.status).toBe(422);
      expect(q.visionAnalyze).toHaveBeenCalled();
      expect(q.addCheckin).not.toHaveBeenCalled();
    });

    it("idempotent duplicate active visit returns success without second insert", async () => {
      q.getActiveCheckins.mockResolvedValue([{
        id: 77,
        status: "active",
        name: "Sugumar G",
        contact: "9741707135",
        arrivalDate: "2026-09-26",
      }]);
      const res = await checkinPOST(checkinRequest(baseFields()));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ success: true, duplicate: true, checkinId: 77 });
      expect(q.addCheckin).not.toHaveBeenCalled();
    });

    it("Drive upload failure does not create a check-in without a document", async () => {
      q.visionAnalyze.mockResolvedValue(visionOk(DIGILOCKER_AADHAAR_WITH_ADDRESS));
      q.driveUploadFile.mockRejectedValue(new Error("Drive OAuth expired"));
      const res = await checkinPOST(checkinRequest(baseFields({
        name: "Test User",
        contactNumber: "9000000012",
      })));
      expect(res.status).toBe(503);
      expect(q.addCheckin).not.toHaveBeenCalled();
    });

    it("rejects foreigner without visa before Vision", async () => {
      const fd = new FormData();
      for (const [k, v] of Object.entries(baseFields({
        name: "Jean Dupont",
        nationality: "France",
        idType: "passport",
        contactNumber: "9000000013",
      }))) fd.set(k, v);
      fd.set("idempotencyKey", "cccccccc-cccc-4ccc-8ccc-cccccccccccc");
      fd.append("idImages", idFile("passport.jpg"));
      const res = await checkinPOST(new NextRequest("http://localhost/api/checkin", {
        method: "POST",
        body: fd,
        headers: { origin: "http://localhost" },
      }));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ field: "visaImages" });
      expect(q.visionAnalyze).not.toHaveBeenCalled();
    });

    it("persists a partial name match as staff review without auto-vibing", async () => {
      q.visionAnalyze.mockResolvedValue(visionOk(SUGUMAR_AADHAAR_BOTH));
      await checkinPOST(checkinRequest(baseFields({
        name: "Sugumar Patel",
        idType: "aadhaar",
        contactNumber: "9000000014",
      })));
      const saved = q.addCheckin.mock.calls[0][0];
      expect(saved.verified).toBe("name_review");
      expect(saved.vibeMatched).toBeUndefined();
    });

    it("treats missing Vision credentials as unavailable and never issues an attestation", async () => {
      vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_KEY", "");
      const res = await validateIdPOST(validateRequest({
        idType: "aadhaar",
        guestName: "Sugumar G",
        nationality: "India",
      }));
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body).toMatchObject({ valid: false, unavailable: true });
      expect(body.attestation).toBeUndefined();
      expect(q.visionAnalyze).not.toHaveBeenCalled();
    });

    it("skips second Vision pass only with an attestation for the exact upload", async () => {
      q.visionAnalyze.mockResolvedValue(visionOk(SUGUMAR_AADHAAR_BOTH));
      const validateRes = await validateIdPOST(validateRequest({ idType: "aadhaar", guestName: "Sugumar G", nationality: "India" }));
      const { attestation } = await validateRes.json();
      q.visionAnalyze.mockClear();
      const res = await checkinPOST(checkinRequest({ ...baseFields({ contactNumber: "9000000015" }), idValidationAttestation: attestation }));
      expect(res.status).toBe(200);
      expect(q.visionAnalyze).not.toHaveBeenCalled();
      expect(q.addCheckin.mock.calls[0][0].verified).toBe("yes");
    });

    it("re-runs Vision during first-time submission when the validation secret is missing", async () => {
      q.visionAnalyze.mockResolvedValue(visionOk(SUGUMAR_AADHAAR_BOTH));
      vi.stubEnv("CHECKIN_VALIDATION_TOKEN_SECRET", "");

      const validateRes = await validateIdPOST(validateRequest({ idType: "aadhaar", guestName: "Sugumar G", nationality: "India" }));
      expect(validateRes.status).toBe(200);
      expect((await validateRes.json()).attestation).toBeNull();

      q.visionAnalyze.mockClear();
      const res = await checkinPOST(checkinRequest(baseFields({ contactNumber: "9000000020" })));
      expect(res.status).toBe(200);
      expect(q.visionAnalyze).toHaveBeenCalledTimes(1);
    });

    it("does not trust a forged browser validation value", async () => {
      q.visionAnalyze.mockResolvedValue(visionOk(SUGUMAR_AADHAAR_BOTH));
      const res = await checkinPOST(checkinRequest({ ...baseFields({ contactNumber: "9000000016" }), clientIdValidation: "verified" }));
      expect(res.status).toBe(200);
      expect(q.visionAnalyze).toHaveBeenCalledTimes(1);
    });
  });

  describe("extended ID path matrix", () => {
    it("rejects Darshan-style Aadhaar back-only on validate and check-in", async () => {
      q.visionAnalyze.mockResolvedValue(visionOk(DARSHAN_AADHAAR_BACK_ONLY));
      const validateRes = await validateIdPOST(validateRequest({
        idType: "aadhaar",
        guestName: "Darshan Chauhan",
        nationality: "India",
      }));
      const validated = await validateRes.json();
      expect(validated.valid).toBe(false);
      expect(validated.layers).toContain("front_missing");
      expect(validated.needsFrontSide).toBe(true);

      const checkinRes = await checkinPOST(checkinRequest(baseFields({
        name: "Darshan Chauhan",
        contactNumber: "9000000020",
      })));
      expect(checkinRes.status).toBe(422);
      expect(q.addCheckin).not.toHaveBeenCalled();
    });

    it("accepts DigiLocker Aadhaar with both sides in one OCR blob", async () => {
      q.visionAnalyze.mockResolvedValue(visionOk(DIGILOCKER_AADHAAR_WITH_ADDRESS));
      const validateRes = await validateIdPOST(validateRequest({
        idType: "aadhaar",
        guestName: "Test User",
        nationality: "India",
      }));
      const validated = await validateRes.json();
      expect(validated.valid).toBe(true);
      expect(validated.layers).toContain("both_sides_ok");

      const checkinRes = await checkinPOST(checkinRequest(baseFields({
        name: "Test User",
        contactNumber: "9000000021",
      })));
      expect(checkinRes.status).toBe(200);
      expect(q.addCheckin.mock.calls[0][0].verified).toBe("yes");
    });

    it("hard-rejects Indian passport bio-only; accepts with address", async () => {
      q.visionAnalyze.mockResolvedValue(visionOk(INDIAN_PASSPORT_BIO));
      let res = await validateIdPOST(validateRequest({
        idType: "passport",
        guestName: "Rahul Sharma",
        nationality: "India",
      }));
      expect((await res.json()).valid).toBe(false);

      q.visionAnalyze.mockResolvedValue(visionOk(INDIAN_PASSPORT_WITH_ADDRESS));
      res = await validateIdPOST(validateRequest({
        idType: "passport",
        guestName: "Rahul Sharma",
        nationality: "India",
      }));
      expect((await res.json()).valid).toBe(true);

      const checkinRes = await checkinPOST(checkinRequest(baseFields({
        name: "Rahul Sharma",
        idType: "passport",
        contactNumber: "9000000022",
      })));
      expect(checkinRes.status).toBe(200);
    });

    it("accepts foreign passport with visa upload", async () => {
      q.visionAnalyze
        .mockResolvedValueOnce(visionOk(`UNITED STATES OF AMERICA
PASSPORT
Type P
Passport No 540012345
Surname DOE
Given Names JOHN
Nationality USA
Date of Birth 12/04/1990
P<USADOE<<JOHN<<<<<<<<<<<<<<<<<<<<<<<<<<`))
        .mockResolvedValueOnce(visionOk(`REPUBLIC OF INDIA
VISA
Type e-Visa
Valid from 01/01/2026
Valid until 31/12/2026
Passport No 540012345
Name JOHN DOE`));

      const fd = new FormData();
      for (const [k, v] of Object.entries(baseFields({
        name: "John Doe",
        nationality: "United States",
        idType: "passport",
        contactNumber: "9000000023",
        arrivedFromCountry: "United States",
        purposeOfVisit: "Tourism",
        idempotencyKey: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      }))) fd.set(k, v);
      fd.append("idImages", idFile("passport.jpg"));
      fd.append("visaImages", idFile("visa.jpg"));
      const res = await checkinPOST(new NextRequest("http://localhost/api/checkin", {
        method: "POST",
        body: fd,
        headers: { origin: "http://localhost" },
      }));
      const body = await res.json();
      expect(res.status, JSON.stringify(body)).toBe(200);
      expect(q.addCheckin).toHaveBeenCalled();
    });
  });
});
