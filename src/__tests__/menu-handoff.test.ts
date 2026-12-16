import { expect, it, vi } from "vitest";
import { createMenuHandoff } from "@/lib/menuHandoff";

it("shares one pending menu, consumes it once and refreshes subsequent opens", async () => {
  const read = vi.fn(async () => ({ price: 42 }));
  const menu = createMenuHandoff(read);
  const summary = menu.summary();
  expect(menu.editor()).toBe(summary);
  await menu.editor();
  expect(read).toHaveBeenCalledTimes(2);
});

it("expires at five seconds from the start and discards invalidated results", async () => {
  let time = 0;
  const read = vi.fn(async () => time);
  const menu = createMenuHandoff(read, () => time);
  await menu.summary();
  time = 5000;
  expect(await menu.editor()).toBe(5000);
  await menu.summary();
  menu.clear();
  time++;
  expect(await menu.editor()).toBe(5001);
});

it("never reuses a failed response or replaces newer settings with older ones", async () => {
  const read = vi.fn().mockRejectedValueOnce(Error("offline")).mockResolvedValueOnce("current").mockResolvedValue("fresh");
  const menu = createMenuHandoff(read);
  const old = menu.summary();
  await menu.summary();
  await expect(old).rejects.toThrow("offline");
  expect(await menu.editor()).toBe("current");
  read.mockRejectedValueOnce(Error("offline"));
  await expect(menu.summary()).rejects.toThrow("offline");
  expect(await menu.editor()).toBe("fresh");
});
