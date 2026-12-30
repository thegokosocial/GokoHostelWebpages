import { afterEach, describe, expect, it, vi } from "vitest";
import { connectPrinter, disconnectPrinter } from "@/lib/thermalPrint";

function printerDevice() {
  const characteristic = { properties: { write: true, writeWithoutResponse: false } };
  const service = { getCharacteristic: vi.fn(async () => characteristic) };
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
  it("uses one immediate GATT handshake after the Android chooser", async () => {
    const fake = printerDevice();
    vi.stubGlobal("navigator", { bluetooth: { requestDevice: vi.fn(async () => fake.device) } });

    await connectPrinter();

    expect(fake.connect).toHaveBeenCalledTimes(1);
    expect(fake.server.getPrimaryService).toHaveBeenCalledTimes(1);
    expect(fake.device.addEventListener).toHaveBeenCalledWith("gattserverdisconnected", expect.any(Function));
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
});
