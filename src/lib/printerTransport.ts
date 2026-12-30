"use client";

/**
 * Shared contract for browser and future native printer transports.
 *
 * The current production adapter remains Web Bluetooth in thermalPrint.ts.
 * A native shell may expose the same contract through window.gokoPrinterBridge
 * without changing ESC/POS generation, ticket leasing, or queue semantics.
 */

export const PRINTER_TRANSPORT_CONTRACT_VERSION = 1 as const;

export type PrinterTransportKind = "web-bluetooth" | "native" | "unsupported";

export type PrinterTransportState =
  | "unsupported"
  | "idle"
  | "disconnected"
  | "selecting"
  | "connecting"
  | "ready"
  | "writing"
  | "printing"
  | "permission-denied"
  | "error";

export interface PrinterConnectOptions {
  printerId?: string;
  printerName?: string;
}

export interface PrinterConnection {
  id: string;
  name?: string;
  kind: Exclude<PrinterTransportKind, "unsupported">;
}

export interface PrinterTransportEvent {
  type: "statechange" | "disconnected" | "error";
  state: PrinterTransportState;
  reason?: string;
}

export interface PrinterTransportCapabilities {
  kind: PrinterTransportKind;
  supported: boolean;
  label: string;
  requiresUserGesture: boolean;
  canRecoverAfterReload: boolean;
  canRunWhenBackgrounded: boolean;
}

export interface KitchenPrinterTransport {
  readonly kind: Exclude<PrinterTransportKind, "unsupported">;
  readonly capabilities: PrinterTransportCapabilities;
  connect(options?: PrinterConnectOptions): Promise<PrinterConnection>;
  disconnect(): Promise<void>;
  write(data: Uint8Array): Promise<void>;
  getState(): PrinterTransportState;
  subscribe(listener: (event: PrinterTransportEvent) => void): () => void;
}

/**
 * The bridge is deliberately small: the web app owns ticket generation and
 * passes opaque ESC/POS bytes to the native implementation. Native code owns
 * only Bluetooth permissions, GATT lifecycle, and serialized writes.
 */
export interface NativePrinterBridge extends KitchenPrinterTransport {
  readonly contractVersion: typeof PRINTER_TRANSPORT_CONTRACT_VERSION;
}

export interface PrinterTransportEnvironment {
  bluetooth?: unknown;
  nativeBridge?: unknown;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPrinterTransportCapabilities(value: unknown): value is PrinterTransportCapabilities {
  return isObject(value)
    && (value.kind === "native" || value.kind === "web-bluetooth" || value.kind === "unsupported")
    && typeof value.supported === "boolean"
    && typeof value.label === "string"
    && typeof value.requiresUserGesture === "boolean"
    && typeof value.canRecoverAfterReload === "boolean"
    && typeof value.canRunWhenBackgrounded === "boolean";
}

function isNativePrinterBridge(value: unknown): value is NativePrinterBridge {
  return isObject(value)
    && value.contractVersion === PRINTER_TRANSPORT_CONTRACT_VERSION
    && value.kind === "native"
    && isPrinterTransportCapabilities(value.capabilities)
    && value.capabilities.kind === "native"
    && typeof value.connect === "function"
    && typeof value.disconnect === "function"
    && typeof value.write === "function"
    && typeof value.getState === "function"
    && typeof value.subscribe === "function";
}

export function getNativePrinterBridge(): NativePrinterBridge | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as Window & { gokoPrinterBridge?: unknown }).gokoPrinterBridge;
  return isNativePrinterBridge(candidate) ? candidate : null;
}

export function detectPrinterTransportCapabilities(environment: PrinterTransportEnvironment): PrinterTransportCapabilities {
  if (isNativePrinterBridge(environment.nativeBridge)) {
    return environment.nativeBridge.capabilities;
  }

  if (environment.bluetooth) {
    return {
      kind: "web-bluetooth",
      supported: true,
      label: "Chrome or Edge Web Bluetooth",
      requiresUserGesture: true,
      canRecoverAfterReload: true,
      canRunWhenBackgrounded: false,
    };
  }

  return {
    kind: "unsupported",
    supported: false,
    label: "A supported browser or Goko Printer app is required",
    requiresUserGesture: false,
    canRecoverAfterReload: false,
    canRunWhenBackgrounded: false,
  };
}

export function getPrinterTransportCapabilities(): PrinterTransportCapabilities {
  const nativeBridge = getNativePrinterBridge();
  const bluetooth = typeof navigator !== "undefined" && "bluetooth" in navigator
    ? (navigator as Navigator & { bluetooth?: unknown }).bluetooth
    : undefined;
  return detectPrinterTransportCapabilities({ nativeBridge, bluetooth });
}
