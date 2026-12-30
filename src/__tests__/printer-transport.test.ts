import { describe, expect, it } from "vitest";
import {
  PRINTER_TRANSPORT_CONTRACT_VERSION,
  detectPrinterTransportCapabilities,
  type NativePrinterBridge,
} from "@/lib/printerTransport";

function nativeBridge(overrides: Partial<NativePrinterBridge> = {}): NativePrinterBridge {
  return {
    contractVersion: PRINTER_TRANSPORT_CONTRACT_VERSION,
    kind: "native",
    capabilities: {
      kind: "native",
      supported: true,
      label: "Goko Printer app",
      requiresUserGesture: true,
      canRecoverAfterReload: true,
      canRunWhenBackgrounded: true,
    },
    connect: async () => ({ id: "printer-1", kind: "native", name: "MPT-II" }),
    disconnect: async () => undefined,
    write: async () => undefined,
    getState: () => "disconnected",
    subscribe: () => () => undefined,
    ...overrides,
  };
}

describe("printer transport capabilities", () => {
  it("prefers a valid native bridge over browser Bluetooth", () => {
    const capabilities = detectPrinterTransportCapabilities({
      nativeBridge: nativeBridge(),
      bluetooth: {},
    });

    expect(capabilities).toMatchObject({ kind: "native", supported: true, canRunWhenBackgrounded: true });
  });

  it("does not trust an incomplete native bridge", () => {
    const capabilities = detectPrinterTransportCapabilities({
      nativeBridge: { contractVersion: PRINTER_TRANSPORT_CONTRACT_VERSION },
      bluetooth: {},
    });

    expect(capabilities.kind).toBe("web-bluetooth");
  });

  it("does not trust a native bridge with incomplete capabilities", () => {
    const capabilities = detectPrinterTransportCapabilities({
      nativeBridge: {
        ...nativeBridge(),
        capabilities: { kind: "native" },
      },
      bluetooth: {},
    });

    expect(capabilities.kind).toBe("web-bluetooth");
  });

  it("describes Web Bluetooth lifecycle constraints", () => {
    const capabilities = detectPrinterTransportCapabilities({ bluetooth: {} });

    expect(capabilities).toEqual({
      kind: "web-bluetooth",
      supported: true,
      label: "Chrome or Edge Web Bluetooth",
      requiresUserGesture: true,
      canRecoverAfterReload: true,
      canRunWhenBackgrounded: false,
    });
  });

  it("reports an actionable unsupported capability", () => {
    const capabilities = detectPrinterTransportCapabilities({});

    expect(capabilities).toEqual({
      kind: "unsupported",
      supported: false,
      label: "A supported browser or Goko Printer app is required",
      requiresUserGesture: false,
      canRecoverAfterReload: false,
      canRunWhenBackgrounded: false,
    });
  });
});
