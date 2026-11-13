/** Operational limit for a single check-in party. */
export const MAX_GUEST_COUNT = 25;

export function guestCount(value: unknown): number {
  const persons = Number(value);
  return Number.isInteger(persons) && persons > 0 && persons <= MAX_GUEST_COUNT ? persons : 1;
}
