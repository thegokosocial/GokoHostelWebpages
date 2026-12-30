import { afterEach, describe, expect, it, vi } from "vitest";
import { connectPrinter, disconnectPrinter, getPrinterState, printOrderTicket, PrinterWriteUncertain } from "@/lib/thermalPrint";

function printerDevice() {
  const characteristic = { properties: { write: true, writeWithoutResponse: false } };
  const service = {
    uuid: "000018f0-0000-1000-8000-00805f9b34fb",
    getCharacteristic: vi.fn(async () => characteristic),
    getCharacteristics: vi.fn(async () => [characteristic]),
  };
  const server = {
    connected: true,
    getPrimaryService: vi.fn(async () => service),
    getPrimaryServices: vi.fn(async () => [service]),
  };
  const device = {
    name: "MPT-II",
    gatt: { connected: false, connect: undefined as unknown as () => Promise<typeof server>, disconnect: vi.fn() },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const connect = vi.fn(async () => {
    device.gatt.connected = true;
    return server;
  });
  device.gatt.connect = connect;
  return { device, connect, server, service };
}

afterEach(() => {
  disconnectPrinter();
  vi.unstubAllGlobals();
});

describe("manual Bluetooth printer connection", () => {
  it("uses the original immediate GATT handshake after Android chooser selection", async () => {
    const fake = printerDevice();
    const requestDevice = vi.fn(async () => fake.device);
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 10; K)", bluetooth: { requestDevice } });

    await connectPrinter();

    const chooserOptions = (requestDevice.mock.calls as unknown as Array<[unknown]>)[0]?.[0] as { optionalServices?: string[] } | undefined;
    expect(chooserOptions?.optionalServices).toEqual(["000018f0-0000-1000-8000-00805f9b34fb"]);
    expect(fake.connect).toHaveBeenCalledTimes(1);
    expect(fake.server.getPrimaryServices).toHaveBeenCalledWith("000018f0-0000-1000-8000-00805f9b34fb");
    expect(fake.device.addEventListener).toHaveBeenCalledWith("gattserverdisconnected", expect.any(Function));
  });

  it("does not retry a failed manual setup", async () => {
    const fake = printerDevice();
    fake.connect.mockImplementationOnce(async () => {
      throw Object.assign(new Error("Connection attempt failed."), { name: "NetworkError" });
    });
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 10; K)", bluetooth: { requestDevice: vi.fn(async () => fake.device) } });

    await expect(connectPrinter()).rejects.toThrow("Connection attempt failed.");

    expect(fake.connect).toHaveBeenCalledTimes(1);
  });

  it("keeps the writable-characteristic fallback for printers without the known service", async () => {
    const fake = printerDevice();
    fake.server.getPrimaryServices.mockImplementationOnce(async (uuid?: string) => {
      if (uuid) throw new Error("service unavailable");
      return [fake.service];
    });
    vi.stubGlobal("navigator", { bluetooth: { requestDevice: vi.fn(async () => fake.device) } });

    await connectPrinter();

    expect(fake.server.getPrimaryServices).toHaveBeenCalledTimes(2);
    expect(fake.service.getCharacteristics).toHaveBeenCalledTimes(1);
  });

  it("does not reuse a stale device after a GATT disconnect", async () => {
    const fake = printerDevice();
    const requestDevice = vi.fn(async () => fake.device);
    vi.stubGlobal("navigator", { bluetooth: { requestDevice } });

    await connectPrinter();
    fake.device.gatt.connected = false;
    const disconnected = fake.device.addEventListener.mock.calls[0]?.[1] as (() => void) | undefined;
    disconnected?.();

    await connectPrinter();

    expect(requestDevice).toHaveBeenCalledTimes(2);
    expect(fake.connect).toHaveBeenCalledTimes(2);
  });

  it("reuses the granted device for automatic recovery after a link drop", async () => {
    const fake = printerDevice();
    const requestDevice = vi.fn(async () => fake.device);
    const getDevices = vi.fn(async () => [] as BluetoothDevice[]);
    vi.stubGlobal("navigator", { bluetooth: { requestDevice, getDevices } });

    await connectPrinter();
    fake.device.gatt.connected = false;
    const disconnected = fake.device.addEventListener.mock.calls[0]?.[1] as (() => void) | undefined;
    disconnected?.();

    await connectPrinter({ automatic: true, preferredName: "MPT-II" });

    expect(requestDevice).toHaveBeenCalledTimes(1);
    expect(getDevices).not.toHaveBeenCalled();
    expect(fake.connect).toHaveBeenCalledTimes(2);
  });

  it("selects the requested granted printer by name after a page reload", async () => {
    const fake = printerDevice();
    const other = printerDevice();
    other.device.name = "Other printer";
    const getDevices = vi.fn(async () => [other.device, fake.device]);
    vi.stubGlobal("navigator", { bluetooth: { getDevices } });

    await connectPrinter({ automatic: true, preferredName: "Other printer" });

    expect(getDevices).toHaveBeenCalledTimes(1);
    expect(other.connect).toHaveBeenCalledTimes(1);
    expect(fake.connect).toHaveBeenCalledTimes(0);
  });

  it("reopens the GATT server when a granted device is connected but discovery is stale", async () => {
    const fake = printerDevice();
    fake.device.gatt.connected = true;
    const requestDevice = vi.fn(async () => fake.device);
    vi.stubGlobal("navigator", { bluetooth: { requestDevice } });

    await connectPrinter();

    expect(requestDevice).toHaveBeenCalledTimes(1);
    expect(fake.connect).toHaveBeenCalledTimes(1);
    expect(fake.server.getPrimaryServices).toHaveBeenCalledWith("000018f0-0000-1000-8000-00805f9b34fb");
  });

  it("does not silently select an unrelated granted device during recovery", async () => {
    const fake = printerDevice();
    const other = printerDevice();
    other.device.name = "Other printer";
    const getDevices = vi.fn(async () => [other.device, fake.device]);
    vi.stubGlobal("navigator", { bluetooth: { getDevices } });

    await expect(connectPrinter({ automatic: true, preferredName: "Missing printer" }))
      .rejects.toThrow("Previously granted printer was not found");
    expect(other.connect).not.toHaveBeenCalled();
    expect(fake.connect).not.toHaveBeenCalled();
  });

  it("keeps the transport fenced until a timed-out write settles", async () => {
    const fake = printerDevice();
    let resolveWrite: (() => void) | undefined;
    let hang = true;
    // The service returns this object for discovery; replace its write method
    // after discovery so the first document write remains unresolved.
    const discovered = { properties: { write: true, writeWithoutResponse: false }, writeValueWithResponse: vi.fn(() => {
      if (!hang) return Promise.resolve();
      return new Promise<void>(resolve => { resolveWrite = resolve; });
    }) };
    fake.service.getCharacteristic.mockImplementation(async () => discovered);
    vi.stubGlobal("navigator", { bluetooth: { requestDevice: vi.fn(async () => fake.device) } });

    await connectPrinter();
    vi.useFakeTimers();
    const printing = printOrderTicket({
      orderNumber: "D1-1",
      guestName: "Test guest",
      guestType: "HOSTEL",
      items: [{ name: "Tea", quantity: 1 }],
      createdAt: new Date().toISOString(),
    });
    const timedOut = expect(printing).rejects.toBeInstanceOf(PrinterWriteUncertain);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(15_000);
    await timedOut;
    disconnectPrinter();
    await expect(connectPrinter()).rejects.toThrow("Waiting for the previous printer operation");

    hang = false;
    resolveWrite?.();
    await vi.advanceTimersByTimeAsync(50);
    await Promise.resolve();
    vi.useRealTimers();
    await expect(connectPrinter()).resolves.toBe(true);
  });

  it("does not let a late chooser result restore a connection after disconnect", async () => {
    let choose!: (device: ReturnType<typeof printerDevice>["device"]) => void;
    const fake = printerDevice();
    vi.stubGlobal("navigator", { bluetooth: { requestDevice: vi.fn(() => new Promise(resolve => { choose = resolve; })) } });

    const pending = connectPrinter();
    disconnectPrinter();
    choose(fake.device);

    await expect(pending).rejects.toThrow("cancelled");
    expect(getPrinterState()).toBe("disconnected");
    expect(fake.connect).not.toHaveBeenCalled();
  });

  it("uses the persisted device ID before a duplicate advertised name", async () => {
    const selected = printerDevice();
    const duplicate = printerDevice();
    selected.device.name = "BillPro";
    duplicate.device.name = "BillPro";
    Object.defineProperty(selected.device, "id", { value: "printer-2" });
    Object.defineProperty(duplicate.device, "id", { value: "printer-1" });
    const getDevices = vi.fn(async () => [duplicate.device, selected.device]);
    vi.stubGlobal("localStorage", { getItem: vi.fn(() => JSON.stringify({ id: "printer-2", name: "BillPro" })), setItem: vi.fn(), removeItem: vi.fn() });
    vi.stubGlobal("navigator", { bluetooth: { getDevices } });

    await connectPrinter({ automatic: true, preferredName: "BillPro" });

    expect(selected.connect).toHaveBeenCalledTimes(1);
    expect(duplicate.connect).not.toHaveBeenCalled();
  });
});
