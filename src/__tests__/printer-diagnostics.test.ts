import { describe, expect, it } from "vitest";
import { exportPrinterDiagnostics, printerEvent } from "@/lib/printerDiagnostics";

describe("printer diagnostics", () => {
  it("exports a bounded, redacted connection timeline", () => {
    printerEvent("gatt connect ready", { device: "MPT-II / kitchen", connected: true, attempt: 1 });

    const result = JSON.parse(exportPrinterDiagnostics());
    const event = result.events.at(-1);
    expect(result.format).toBe(2);
    expect(event.event).toBe("gatt connect ready");
    expect(event.device).toBe("MPT-II kitchen");
    expect(event.connected).toBe(true);
    expect(event.attempt).toBe(1);
    expect(JSON.stringify(result)).not.toContain("password");
  });
});
