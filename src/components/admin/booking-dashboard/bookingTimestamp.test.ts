import { expect, it } from "vitest";
import { formatBookingTimestamp } from "./utils";

it.each([
  ["2026-12-18T02:45:48.143Z", "18 Dec 2026, 08:15:48 IST"],
  ["2026-12-18T19:00:00Z", "19 Dec 2026, 00:30:00 IST"],
  ["2026-12-18T08:15:48+05:30", "18 Dec 2026, 08:15:48 IST"],
  ["2026-12-18 02:45:48", "18 Dec 2026, 08:15:48 IST"],
  ["", ""],
  ["unknown", "unknown"],
])("formats booking timestamp %s", (input, expected) => {
  expect(formatBookingTimestamp(input)).toBe(expected);
});
