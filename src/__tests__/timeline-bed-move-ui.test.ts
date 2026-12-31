import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const timeline = readFileSync("src/components/admin/AdminTimeline.tsx", "utf8");

describe("Timeline bed move UI contract", () => {
  it("uses the existing guarded move action for both drag and click flows", () => {
    expect(timeline).toContain('apiCall({ action: "changeBed", fromBedId, toBedId })');
    expect(timeline).toContain('setMovingFromIdx(idx); setPopup(null);');
    expect(timeline).toContain("draggable={canDragBed(bed, c.info)}");
    expect(timeline).toContain("onPointerDown={(e) => {");
    expect(timeline).toContain("setTimeout(() => {");
    expect(timeline).toContain("Move guest");
  });

  it("only makes linked checked-in guests draggable and targets available beds", () => {
    expect(timeline).toContain("Boolean(bed.checkinId) && c.info.status === \"occupied\" && bed.status === \"occupied\"");
    expect(timeline).toContain("c.info.status === \"free\" && bed.status === \"available\"");
    expect(timeline).toContain("aria-label={movingFromIdx !== null && c.info.status === \"free\"");
  });

  it("uses exclusive checkout dates and the Booking-style stay-date editor", () => {
    expect(timeline).not.toContain('if (co && dayStr === co) return { status: "checkout"');
    expect(timeline).toContain('<DateRangePicker');
    expect(timeline).toContain('presentation="inline"');
    expect(timeline).toContain("assignmentNights > 0 ?");
  });

  it("keeps the Timeline header and Bed column pinned inside its scrollport", () => {
    expect(timeline).toContain("max-h-[calc(100dvh-14rem)] overflow-auto");
    expect(timeline).toContain("sticky top-0 z-20 flex");
    expect(timeline).toContain("sticky left-0 z-30 w-[140px]");
    expect(timeline).toContain("sticky left-0 z-10 flex w-[140px]");
  });

  it("uses readable opacity for timeline status columns", () => {
    expect(timeline).toContain('c.info.status === "free" && "bg-green-200/45 hover:bg-green-300/50"');
    expect(timeline).toContain('c.info.status === "occupied" && "bg-red-400/40');
    expect(timeline).toContain('c.info.status === "checkout" && "bg-yellow-400/45');
    expect(timeline).toContain('c.info.status === "cleanup" && "bg-orange-400/40');
  });
});
