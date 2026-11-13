import { describe, expect, it } from "vitest";
import { guestCount, MAX_GUEST_COUNT } from "@/lib/guestCount";

describe("guestCount", () => {
  it.each([
    [3, 3],
    ["2", 2],
    [undefined, 1],
    [0, 1],
    [-1, 1],
    ["not-a-number", 1],
    [1.5, 1],
    [MAX_GUEST_COUNT, MAX_GUEST_COUNT],
    [MAX_GUEST_COUNT + 1, 1],
    ["9611893514", 1],
  ])("returns %i guests for %j", (value, expected) => {
    expect(guestCount(value)).toBe(expected);
  });
});
