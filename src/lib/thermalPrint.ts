"use client";

import { printerEvent } from "./printerDiagnostics";

import {
  DEFAULT_BILL_BRANDING,
  formatGstRateLabel,
  mergeBillLineItems,
  splitGstPaise,
  splitGstRate,
  type BillBranding,
} from "@/lib/foodBillFormat";

const PRINTER_SERVICE = "000018f0-0000-1000-8000-00805f9b34fb";
const PRINTER_CHARACTERISTIC = "00002af1-0000-1000-8000-00805f9b34fb";
const BLUETOOTH_DEVICE_KEY = "goko-kitchen-auto-print-bluetooth-device-v1";
const ANDROID_PAIRING_SETTLE_MS = 700;
const ANDROID_DISCOVERY_SETTLE_MS = 500;
const GATT_SETUP_ATTEMPTS = 3;

export type PrinterState = "disconnected" | "selecting" | "connecting" | "ready" | "printing" | "error";
let cachedDevice: BluetoothDevice | null = null;
// Keep the granted device object for the lifetime of this page. A GATT
// disconnect invalidates the active link, not the browser permission. Keeping
// this separate from cachedDevice lets automatic recovery retry the same
// device, while manual reconnect still opens the chooser.
let lastGrantedDevice: BluetoothDevice | null = null;
let cachedCharacteristic: BluetoothRemoteGATTCharacteristic | null = null;
let state: PrinterState = "disconnected";
let connecting: Promise<boolean> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let blocked = false;
let blockedGeneration = 0;
let connectionGeneration = 0;
const listeners = new Set<() => void>();
export const subscribePrinter = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const getPrinterState = () => state;
function setState(value: PrinterState) { state = value; listeners.forEach(fn => fn()); }
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const result = queue.then(fn);
  queue = result.catch(() => undefined);
  return result;
}
export function isBluetoothSupported(): boolean { return typeof navigator !== "undefined" && "bluetooth" in navigator; }
function isAndroidBrowser(): boolean {
  return typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent || "");
}
export function getConnectedPrinterName(): string | null { return isPrinterConnected() ? cachedDevice?.name || "Bluetooth printer" : null; }
export function isPrinterConnected(): boolean { return Boolean(cachedDevice?.gatt?.connected && cachedCharacteristic && !blocked); }
function rememberGrantedDevice(device: BluetoothDevice) {
  lastGrantedDevice = device;
  try {
    localStorage.setItem(BLUETOOTH_DEVICE_KEY, JSON.stringify({ id: device.id, name: device.name || "" }));
  } catch { /* Storage is optional; the in-page reference is still useful. */ }
}
function readGrantedDeviceHint(): { id?: string; name?: string } {
  try {
    const value = JSON.parse(localStorage.getItem(BLUETOOTH_DEVICE_KEY) || "null");
    return value && typeof value === "object" ? value : {};
  } catch { return {}; }
}
function matchesGrantedDevice(device: BluetoothDevice, preferredName?: string, hint: { id?: string; name?: string } = {}) {
  // A persisted browser device ID is the only stable identity. Once one is
  // known, a matching name alone must not select a different printer with the
  // same advertised name.
  if (hint.id) return device.id === hint.id;
  if (preferredName && device.name === preferredName) return true;
  return Boolean(hint.name && device.name === hint.name);
}
/** Explicitly close a stale GATT link before a user-requested reconnect. */
export function disconnectPrinter(): void {
  connectionGeneration += 1;
  const device = cachedDevice;
  cachedCharacteristic = null;
  if (device?.gatt?.connected) {
    try { device.gatt.disconnect(); } catch { /* The link may already be gone. */ }
  }
  // Do not reuse a dead BluetoothDevice for a later manual print. Automatic
  // recovery can reacquire the granted device with getDevices(); manual print
  // must reopen the chooser, as it did before auto-print existed.
  cachedDevice = null;
  setState("disconnected");
  printerEvent("disconnect_reset");
}
export class PrinterSelectionCancelled extends Error {
  constructor() { super("No printer selected. Auto-print remains off."); }
}
export class PrinterWriteUncertain extends Error {
  constructor() { super("Printer response timed out. Check the paper before reprinting."); }
}
async function deadline<T>(operation: Promise<T>, phase: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const generation = ++blockedGeneration;
        blocked = true;
        cachedCharacteristic = null;
        cachedDevice?.gatt?.disconnect();
        setState("error");
        printerEvent("timeout", { phase });
        // A timeout does not cancel GATT: prevent new operations until it settles.
        // A timed-out GATT promise is not cancellable. Keep the transport
        // fenced until that exact operation settles; a later timeout must not
        // be cleared by an older promise completing.
        void operation.then(() => {
          if (blockedGeneration === generation) blocked = false;
        }, () => {
          if (blockedGeneration === generation) blocked = false;
        });
        reject(new PrinterWriteUncertain());
      }, 15_000);
    })]);
  } finally { clearTimeout(timer); }
}
export function connectPrinter(options: { automatic?: boolean; preferredName?: string } = {}): Promise<boolean> {
  if (connecting) return connecting;
  if (isPrinterConnected()) return Promise.resolve(true);
  if (!isBluetoothSupported()) return Promise.reject(new Error("Bluetooth is not supported in this browser. Use Chrome or Edge on Android/desktop."));
  if (blocked) return Promise.reject(new Error("Waiting for the previous printer operation to finish. Check the printer."));
  // Invoke the chooser immediately in the user gesture, never from a queued callback.
  let selection: Promise<BluetoothDevice>;
  if (options.automatic) {
    const hint = readGrantedDeviceHint();
    if (lastGrantedDevice && matchesGrantedDevice(lastGrantedDevice, options.preferredName, hint)) {
      printerEvent("automatic_device_reuse", { source: "page_grant", device: lastGrantedDevice.name || "unnamed" });
      selection = Promise.resolve(lastGrantedDevice);
    } else if (cachedDevice && matchesGrantedDevice(cachedDevice, options.preferredName, hint)) {
      printerEvent("automatic_device_reuse", { source: "cached", device: cachedDevice.name || "unnamed" });
      selection = Promise.resolve(cachedDevice);
    } else {
      const bluetooth = navigator.bluetooth as Bluetooth & { getDevices?: () => Promise<BluetoothDevice[]> };
      if (!bluetooth.getDevices) return Promise.reject(new Error("Choose your printer to reconnect."));
      selection = bluetooth.getDevices().then(devices => {
        printerEvent("automatic_device_scan", { source: "getDevices", candidates: devices.length });
        const device = devices.find(candidate => matchesGrantedDevice(candidate, options.preferredName, hint));
        if (!device) throw new Error("Previously granted printer was not found. Use Reconnect to choose it again.");
        return device;
      });
    }
  } else {
    setState("selecting");
    printerEvent("chooser_start", { phase: "manual" });
    // The browser chooser is the only reliable source of advertised Bluetooth
    // names. Name-prefix filters caused the SHREYANS/BillPro printer to appear
    // as an empty chooser on some Android builds, leaving staff stuck on
    // "loading". Show the native chooser and let the user select the printer.
    selection = navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: [PRINTER_SERVICE] }).catch(error => {
      if (error?.name === "NotFoundError") throw new PrinterSelectionCancelled();
      throw error;
    });
  }
  const started = Date.now();
  const generation = connectionGeneration;
  connecting = selection.then(async device => {
    if (generation !== connectionGeneration) throw new Error("Printer connection was cancelled.");
    setState("connecting");
    printerEvent("chooser_selected", { phase: options.automatic ? "automatic" : "manual", device: device.name || "unnamed", connected: Boolean(device.gatt?.connected) });
    printerEvent("connect_start", { phase: options.automatic ? "automatic" : "manual" });
    cachedDevice = device;
    rememberGrantedDevice(device);
    const disconnected = () => {
      if (cachedDevice !== device) return;
      cachedCharacteristic = null;
      cachedDevice = null;
      setState("disconnected");
      printerEvent("gatt_disconnected", { device: device.name || "unnamed", connected: false, visible: typeof document !== "undefined" && document.visibilityState === "visible", online: navigator.onLine });
    };
    const oldDisconnect = disconnectHandlers.get(device);
    if (oldDisconnect) device.removeEventListener?.("gattserverdisconnected", oldDisconnect);
    disconnectHandlers.set(device, disconnected);
    device.addEventListener("gattserverdisconnected", disconnected);
    let server: BluetoothRemoteGATTServer | null = null;
    // Android can resolve the chooser before its native pairing transition is
    // complete. Connecting immediately after selection consistently produces
    // a NetworkError on printers that otherwise work; let the radio settle
    // before the first GATT attempt.
    if (isAndroidBrowser()) {
      printerEvent("pairing_settle_start", { durationMs: ANDROID_PAIRING_SETTLE_MS });
      await new Promise(resolve => setTimeout(resolve, ANDROID_PAIRING_SETTLE_MS));
      printerEvent("pairing_settle_end", { durationMs: ANDROID_PAIRING_SETTLE_MS });
    }
    const discover = async (activeServer: BluetoothRemoteGATTServer) => {
      printerEvent("service_discovery_start", { connected: activeServer.connected });
      const discoverWritable = async () => {
        const services = await activeServer.getPrimaryServices();
        const preferred = services.find(service => service.uuid?.toLowerCase() === PRINTER_SERVICE);
        const ordered = preferred ? [preferred, ...services.filter(service => service !== preferred)] : services;
        for (const service of ordered) {
          try {
            if (service.uuid?.toLowerCase() === PRINTER_SERVICE) {
              return await service.getCharacteristic(PRINTER_CHARACTERISTIC);
            }
            for (const candidate of await service.getCharacteristics()) {
              if (candidate.properties.write || candidate.properties.writeWithoutResponse) return candidate;
            }
          } catch { /* Try the next exposed service. */ }
        }
        throw new Error("Printer connected, but its print service was not found.");
      };
      try {
        // Android's targeted getPrimaryService call can stall on small BLE
        // printers even though the same GATT server exposes its services. Use
        // the generic discovery list first on Android and select the known
        // service/characteristic from that list.
        if (isAndroidBrowser()) return await discoverWritable();
        const service = await activeServer.getPrimaryService(PRINTER_SERVICE);
        const characteristic = await service.getCharacteristic(PRINTER_CHARACTERISTIC);
        printerEvent("service_discovery_ready", { phase: "known_service", connected: activeServer.connected });
        return characteristic;
      } catch (error) {
        printerEvent("service_discovery_error", { phase: isAndroidBrowser() ? "generic" : "known_service", code: error instanceof Error ? error.name : "Error", connected: activeServer.connected });
        if (!activeServer.connected || !device.gatt?.connected) {
          throw new Error("Android lost the printer's BLE connection during setup. Keep it powered on and unconnected elsewhere, then retry. If it repeats, use the laptop or the printer's native Android app; this browser requires a stable BLE GATT service.");
        }
        printerEvent("service_discovery_fallback", { connected: activeServer.connected });
        const characteristic = await discoverWritable();
        printerEvent("service_discovery_ready", { phase: "fallback", connected: activeServer.connected });
        return characteristic;
      }
    };
    let lastError: unknown;
    // GATT setup is safe to retry: no ticket bytes have been written yet.
    // Android may reject the first connection while pairing settles, so both
    // manual and automatic setup get the same bounded three-attempt handshake.
    for (let attempt = 0; attempt < GATT_SETUP_ATTEMPTS; attempt++) {
      try {
        // A device can report connected while service discovery failed. Calling
        // gatt.connect() again is intentional: it returns the live server and
        // lets us rediscover the characteristic instead of treating the stale
        // half-connection as a successful recovery.
        if (!device.gatt?.connected || !server) {
          printerEvent("gatt_connect_attempt", { phase: attempt === 0 ? "connect" : "retry", attempt: attempt + 1 });
          await new Promise(resolve => setTimeout(resolve, 350 * attempt));
          server = await deadline(device.gatt!.connect(), attempt === 0 ? "connect" : "reconnect");
          printerEvent("gatt_connect_ready", { phase: attempt === 0 ? "connect" : "retry", attempt: attempt + 1, connected: Boolean(device.gatt?.connected) });
        }
        if (!server) throw new Error("Printer GATT server was not created.");
        if (isAndroidBrowser()) {
          printerEvent("discovery_settle_start", { durationMs: ANDROID_DISCOVERY_SETTLE_MS });
          await new Promise(resolve => setTimeout(resolve, ANDROID_DISCOVERY_SETTLE_MS));
          printerEvent("discovery_settle_end", { durationMs: ANDROID_DISCOVERY_SETTLE_MS });
        }
        cachedCharacteristic = await deadline(discover(server), attempt === 0 ? "discovery" : "rediscovery");
        break;
      } catch (error) {
        lastError = error;
        cachedCharacteristic = null;
        printerEvent("gatt_setup_failed", { phase: attempt === 0 ? "initial" : "retry", attempt: attempt + 1, code: error instanceof Error ? error.name : "Error", connected: Boolean(device.gatt?.connected) });
        if (attempt === GATT_SETUP_ATTEMPTS - 1) throw error;
        try { device.gatt?.disconnect(); } catch { /* Android may already have dropped it. */ }
      }
    }
    if (!cachedCharacteristic && lastError) throw lastError;
    if (generation !== connectionGeneration) throw new Error("Printer connection was cancelled.");
    if (!device.gatt?.connected) throw new Error("Printer disconnected while connecting.");
    setState("ready");
    printerEvent("connect_ready", { durationMs: Date.now() - started });
    return true;
  }).catch(error => {
    // A failed discovery must not leave a half-connected device cached. Keeping
    // it made the next single click silently retry the same dead GATT object.
    if (!isPrinterConnected()) {
      cachedCharacteristic = null;
      cachedDevice = null;
    }
    setState(generation !== connectionGeneration || error instanceof PrinterSelectionCancelled ? "disconnected" : "error");
    printerEvent("connect_failed", { phase: options.automatic ? "automatic" : "manual", code: error instanceof PrinterSelectionCancelled ? "cancelled" : error?.name || "Error" });
    throw error;
  }).finally(() => { connecting = null; });
  return connecting;
}
const disconnectHandlers = new WeakMap<BluetoothDevice, () => void>();

async function sendData(data: Uint8Array, beforeWrite?: () => Promise<void>): Promise<void> {
  const queued = Date.now();
  return serial(async () => {
    if (beforeWrite) await beforeWrite();
    const characteristic = cachedCharacteristic;
    if (!isPrinterConnected() || !characteristic) throw new Error("Printer not connected. Please connect first.");
    printerEvent("document_start", { bytes: data.length, durationMs: Date.now() - queued });
    setState("printing");
    const started = Date.now();
    try {
      for (let i = 0; i < data.length; i += 100) {
        if (!isPrinterConnected() || characteristic !== cachedCharacteristic) throw new Error("Printer disconnected during ticket. Check the paper before reprinting.");
        const chunk = data.slice(i, i + 100);
        await deadline(characteristic.properties.writeWithoutResponse ? characteristic.writeValueWithoutResponse(chunk) : characteristic.writeValueWithResponse(chunk), "write");
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      printerEvent("transport_completed", { bytes: data.length, chunks: Math.ceil(data.length / 100), durationMs: Date.now() - started });
    } catch (error) {
      printerEvent("transport_failed", { code: error instanceof Error ? error.name : "Error", durationMs: Date.now() - started });
      throw error;
    } finally { setState(isPrinterConnected() ? "ready" : "disconnected"); }
  });
}

// --- ESC/POS Command Helpers ---

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

function cmd(...bytes: number[]): Uint8Array {
  return new Uint8Array(bytes);
}

const INIT = cmd(ESC, 0x40);
const BOLD_ON = cmd(ESC, 0x45, 1);
const BOLD_OFF = cmd(ESC, 0x45, 0);
const ALIGN_CENTER = cmd(ESC, 0x61, 1);
const ALIGN_LEFT = cmd(ESC, 0x61, 0);
const ALIGN_RIGHT = cmd(ESC, 0x61, 2);
const DOUBLE_WIDTH_ON = cmd(GS, 0x21, 0x10);
const DOUBLE_WIDTH_OFF = cmd(GS, 0x21, 0x00);
const FEED_CUT = cmd(LF, LF, LF, GS, 0x56, 0x00);
const ORDER_TICKET_FEED = cmd(LF, LF, LF);
const RASTER_WIDTH = 384;
const KANNADA_LEFT_MARGIN = 40;
const KANNADA_FONT = '18px "Noto Sans Kannada", "Nirmala UI", sans-serif';
const KANNADA_LINE_HEIGHT = 24;

function textBytes(text: string): Uint8Array {
  const encoder = new TextEncoder();
  return encoder.encode(text);
}

function line(text: string): Uint8Array {
  return concat(textBytes(text), cmd(LF));
}

function concat(...arrays: Uint8Array[]): Uint8Array {
  const totalLength = arrays.reduce((sum, a) => sum + a.length, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const arr of arrays) {
    result.set(arr, offset);
    offset += arr.length;
  }
  return result;
}

const LINE_WIDTH = 32;

function separator(char = "-"): string {
  return char.repeat(LINE_WIDTH);
}

function padRight(text: string, width: number): string {
  return text.length >= width ? text.substring(0, width) : text + " ".repeat(width - text.length);
}

function padLeft(text: string, width: number): string {
  return text.length >= width ? text.substring(0, width) : " ".repeat(width - text.length) + text;
}

function formatPaise(paise: number): string {
  return `Rs.${Math.round(paise / 100)}`;
}

function twoColumn(left: string, right: string): string {
  const rightWidth = right.length;
  const leftWidth = LINE_WIDTH - rightWidth - 1;
  return padRight(left, leftWidth) + " " + right;
}

export function encodeEscPosBitImage(width: number, height: number, pixels: Uint8ClampedArray): Uint8Array {
  const bandHeight = 24;
  const bands: Uint8Array[] = [];

  for (let top = 0; top < height; top += bandHeight) {
    const band = new Uint8Array(6 + width * 3);
    band.set([ESC, 0x2a, 0x21, width & 0xff, width >> 8]);
    for (let x = 0; x < width; x += 1) {
      for (let y = 0; y < bandHeight && top + y < height; y += 1) {
        const pixel = ((top + y) * width + x) * 4;
        if (pixels[pixel + 3] > 0 && pixels[pixel] + pixels[pixel + 1] + pixels[pixel + 2] < 720) {
          band[5 + x * 3 + Math.floor(y / 8)] |= 0x80 >> (y & 7);
        }
      }
    }
    band[band.length - 1] = LF;
    bands.push(band);
  }

  return concat(...bands);
}

function wrapKannadaText(context: CanvasRenderingContext2D, text: string): string[] {
  const maxWidth = RASTER_WIDTH - KANNADA_LEFT_MARGIN;
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (context.measureText(next).width <= maxWidth) {
      current = next;
      continue;
    }
    if (current) lines.push(current);
    current = word;
  }
  if (current) lines.push(current);
  return lines;
}

function rasterKannadaText(text: string): Uint8Array {
  const canvas = document.createElement("canvas");
  canvas.width = RASTER_WIDTH;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not prepare Kannada printer text");

  context.font = KANNADA_FONT;
  const lines = wrapKannadaText(context, text);
  canvas.height = Math.max(KANNADA_LINE_HEIGHT, lines.length * KANNADA_LINE_HEIGHT);
  context.font = KANNADA_FONT;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#000";
  context.textBaseline = "top";
  lines.forEach((printedLine, index) => context.fillText(printedLine, KANNADA_LEFT_MARGIN, index * KANNADA_LINE_HEIGHT + 2));

  return encodeEscPosBitImage(canvas.width, canvas.height, context.getImageData(0, 0, canvas.width, canvas.height).data);
}

// --- Public Print Functions ---

export interface BillItem {
  name: string;
  quantity: number;
  price: number;
  lineTotal: number;
  status?: string;
}

export interface BillData {
  billNumber?: string;
  guestName: string;
  guestPhone?: string;
  roomInfo?: string;
  guestType: string;
  items: BillItem[];
  subtotal: number;
  tax: number;
  total: number;
  discount?: number;
  taxRate: number;
  paymentMethod?: string;
  date?: string;
  discountableSubtotal?: number;
  exemptSubtotal?: number;
  branding?: BillBranding;
}

export interface OrderTicketData {
  orderNumber: string;
  guestName: string;
  guestType: string;
  roomInfo?: string;
  items: Array<{ name: string; nameKannada?: string; quantity: number }>;
  specialInstructions?: string;
  createdAt: string;
}

export async function printFoodBill(data: BillData): Promise<void> {
  await connectPrinter();

  const now = data.date || new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
  const branding = data.branding || DEFAULT_BILL_BRANDING;
  const flatItems = mergeBillLineItems(data.items);

  const parts: Uint8Array[] = [
    INIT,
    ALIGN_CENTER,
    BOLD_ON,
    DOUBLE_WIDTH_ON,
    line(branding.hostelName.length > 16 ? branding.hostelName.substring(0, 16) : branding.hostelName),
    DOUBLE_WIDTH_OFF,
    line(branding.location.length > LINE_WIDTH ? branding.location.substring(0, LINE_WIDTH) : branding.location),
    BOLD_OFF,
    line(separator("=")),
    ALIGN_LEFT,
    BOLD_ON,
    line("Food tab"),
    BOLD_OFF,
    line(`Date: ${now}`),
    line(`Guest: ${data.guestName}`),
  ];

  if (data.roomInfo) {
    parts.push(line(`Room: ${data.roomInfo}`));
  }

  parts.push(line(separator("-")));
  parts.push(BOLD_ON, line(twoColumn("Item       Qty", "Amount")), BOLD_OFF);
  parts.push(line(separator("-")));

  for (const item of flatItems) {
    const itemName = item.itemName.length > 14 ? item.itemName.substring(0, 14) : item.itemName;
    const left = `${itemName} x${item.quantity}`;
    const right = formatPaise(item.lineTotal);
    parts.push(line(twoColumn(left, right)));
  }

  parts.push(line(separator("-")));
  const hasExemptSplit = data.discount && data.discount > 0 && data.exemptSubtotal && data.exemptSubtotal > 0;
  if (hasExemptSplit) {
    parts.push(line(twoColumn("Discountable:", formatPaise(data.discountableSubtotal ?? 0))));
    parts.push(line(twoColumn("Non-discount:", formatPaise(data.exemptSubtotal ?? 0))));
  } else {
    parts.push(line(twoColumn("Subtotal:", formatPaise(data.subtotal))));
  }
  if (data.discount && data.discount > 0) {
    parts.push(line(twoColumn("Discount:", `-${formatPaise(data.discount)}`)));
  }
  if (data.tax > 0) {
    const { cgst, sgst } = splitGstPaise(data.tax);
    const { cgstRate, sgstRate } = splitGstRate(data.taxRate);
    parts.push(line(twoColumn(`CGST (${formatGstRateLabel(cgstRate)}%):`, formatPaise(cgst))));
    parts.push(line(twoColumn(`SGST (${formatGstRateLabel(sgstRate)}%):`, formatPaise(sgst))));
  }
  parts.push(BOLD_ON, DOUBLE_WIDTH_ON);
  parts.push(line(twoColumn("TOTAL:", formatPaise(data.total))));
  parts.push(DOUBLE_WIDTH_OFF, BOLD_OFF);

  if (data.paymentMethod) {
    parts.push(line(separator("-")));
    parts.push(line(`Payment: ${data.paymentMethod}`));
  } else if (branding.upiId) {
    parts.push(line(separator("-")));
    parts.push(ALIGN_CENTER);
    parts.push(line(`Pay: ${formatPaise(data.total)}`));
    parts.push(line(branding.upiId.length > LINE_WIDTH ? branding.upiId.substring(0, LINE_WIDTH) : branding.upiId));
    parts.push(ALIGN_LEFT);
  }

  parts.push(line(separator("=")));
  parts.push(ALIGN_CENTER);
  const footer = branding.footer.length > LINE_WIDTH ? branding.footer.substring(0, LINE_WIDTH) : branding.footer;
  parts.push(line(footer));
  parts.push(FEED_CUT);

  await sendData(concat(...parts));
}

export async function printOrderTicket(data: OrderTicketData, options?: { requireExistingConnection?: boolean; beforeWrite?: () => Promise<void> }): Promise<void> {
  if (options?.requireExistingConnection) {
    if (!isPrinterConnected()) throw new Error("Printer not connected. Reconnect before automatic printing.");
  } else {
    await connectPrinter();
  }

  const time = new Date(data.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });

  const parts: Uint8Array[] = [
    INIT,
    ALIGN_CENTER,
    BOLD_ON,
    DOUBLE_WIDTH_ON,
    line(`#${data.orderNumber}`),
    DOUBLE_WIDTH_OFF,
    BOLD_OFF,
    line(separator("=")),
    ALIGN_LEFT,
    line(`Guest: ${data.guestName}`),
    line(`Time: ${time}`),
  ];
  parts.push(line(separator("-")));
  parts.push(BOLD_ON, line("ITEMS:"), BOLD_OFF);

  for (const item of data.items) {
    parts.push(BOLD_ON);
    parts.push(line(`  ${item.quantity}x ${item.name}`));
    parts.push(BOLD_OFF);
    const nameKannada = item.nameKannada?.trim();
    if (nameKannada) {
      parts.push(rasterKannadaText(nameKannada));
    }
  }

  if (data.specialInstructions) {
    parts.push(line(separator("-")));
    parts.push(BOLD_ON, line("NOTES:"), BOLD_OFF);
    parts.push(line(data.specialInstructions));
  }

  parts.push(line(separator("=")));
  parts.push(ORDER_TICKET_FEED);

  await sendData(concat(...parts), options?.beforeWrite);
}

export async function printCombinedBill(
  guests: Array<{ name: string; total: number; discount?: number; items: BillItem[] }>,
  grandTotal: number,
  taxRate: number,
  paymentMethod?: string,
  discountableSubtotal?: number,
  exemptSubtotal?: number,
  branding?: BillBranding,
  grandTax?: number,
): Promise<void> {
  await connectPrinter();

  const now = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
  const b = branding || DEFAULT_BILL_BRANDING;

  const parts: Uint8Array[] = [
    INIT,
    ALIGN_CENTER,
    BOLD_ON,
    DOUBLE_WIDTH_ON,
    line(b.hostelName.length > 16 ? b.hostelName.substring(0, 16) : b.hostelName),
    DOUBLE_WIDTH_OFF,
    line(b.location.length > LINE_WIDTH ? b.location.substring(0, LINE_WIDTH) : b.location),
    BOLD_OFF,
    line("Shared food tab"),
    line(separator("=")),
    ALIGN_LEFT,
    line(`Date: ${now}`),
    line(`Guests: ${guests.map((g) => g.name).join(", ")}`),
    line(separator("-")),
  ];

  for (const guest of guests) {
    parts.push(BOLD_ON, line(`>> ${guest.name}`), BOLD_OFF);
    for (const item of mergeBillLineItems(guest.items)) {
      const itemName = item.itemName.length > 14 ? item.itemName.substring(0, 14) : item.itemName;
      parts.push(line(twoColumn(`  ${itemName} x${item.quantity}`, formatPaise(item.lineTotal))));
    }
    parts.push(line(twoColumn(`  Guest total:`, formatPaise(guest.total))));
    parts.push(line(""));
  }

  parts.push(line(separator("-")));
  const combinedDiscount = guests.reduce((sum, g) => sum + (g.discount || 0), 0);
  const hasCombExempt = combinedDiscount > 0 && exemptSubtotal && exemptSubtotal > 0;
  if (hasCombExempt) {
    parts.push(line(twoColumn("Discountable:", formatPaise(discountableSubtotal ?? 0))));
    parts.push(line(twoColumn("Non-discount:", formatPaise(exemptSubtotal ?? 0))));
  }
  if (combinedDiscount > 0) {
    parts.push(line(twoColumn("Discount:", `-${formatPaise(combinedDiscount)}`)));
  }
  if (grandTax && grandTax > 0) {
    const { cgst, sgst } = splitGstPaise(grandTax);
    const { cgstRate, sgstRate } = splitGstRate(taxRate);
    parts.push(line(twoColumn(`CGST (${formatGstRateLabel(cgstRate)}%):`, formatPaise(cgst))));
    parts.push(line(twoColumn(`SGST (${formatGstRateLabel(sgstRate)}%):`, formatPaise(sgst))));
  }
  parts.push(BOLD_ON, DOUBLE_WIDTH_ON);
  parts.push(line(twoColumn("GRAND TOTAL:", formatPaise(grandTotal))));
  parts.push(DOUBLE_WIDTH_OFF, BOLD_OFF);

  const perPerson = Math.ceil(grandTotal / guests.length);
  parts.push(line(twoColumn("Per person:", formatPaise(perPerson))));

  if (paymentMethod) {
    parts.push(line(`Payment: ${paymentMethod}`));
  } else if (b.upiId) {
    parts.push(line(separator("-")));
    parts.push(ALIGN_CENTER);
    parts.push(line(`Pay: ${formatPaise(grandTotal)}`));
    parts.push(line(b.upiId.length > LINE_WIDTH ? b.upiId.substring(0, LINE_WIDTH) : b.upiId));
    parts.push(ALIGN_LEFT);
  }

  parts.push(line(separator("=")));
  parts.push(ALIGN_CENTER);
  const footer = b.footer.length > LINE_WIDTH ? b.footer.substring(0, LINE_WIDTH) : b.footer;
  parts.push(line(footer));
  parts.push(FEED_CUT);

  await sendData(concat(...parts));
}
