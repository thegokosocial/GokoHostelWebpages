# Timeline bed moves and split stays

The Timeline should let staff move an assigned, checked-in guest to another free bed. The design must preserve physical occupancy, cleanup, checkout, food, and permission behavior.

## In scope

- Add a Timeline action to move an occupied guest to another available bed, using the existing assignment permission and conflict checks.
- Make the existing immediate whole-stay move discoverable through drag and drop.
- Keep checkout and cleanup tied to the guest’s physical stay.
- Add focused route, unit, and browser coverage for successful moves, invalid/stale targets, and permissions.

## Findings

- `AdminTimeline` reads physical rows from `getBeds` and paints one bed row from `checkinDate` through `expectedCheckout`.
- `AdminBeds` already exposes `changeBed`, which calls the `changeBed` API action and atomically moves the current guest to an available bed. It is an immediate move, not a date-range operation.
- `beds` stores one current `checkinId`, guest, check-in date, checkout date, and staying-days value. It has no physical assignment history table.
- `booking_bed_assignments` has date ranges, but it belongs to booking/inventory assignment workflows. Reusing it directly for Timeline check-ins would mix reservation planning with physical occupancy. Future-date check-ins are out of scope for this flow.
- The existing `unassignBed` then `assignBed` workaround loses an explicit move relationship and can expose a transient unassigned state, so it should not be the long-term split-stay design.

## Proposed direction

Reuse the existing atomic `changeBed` API and add drag-and-drop wiring to `AdminTimeline`. A checked-in guest with a linked `checkinId` can be dragged from an occupied bed row onto a currently available bed row. The server keeps the existing source/target validation and updates both beds together, so the old bed does not pass through an unassigned state.

The existing click-based move action in Beds remains available. Timeline drag and drop is an immediate whole-stay move; it does not create date-split assignments.

Dragging may start or end on any visible date column, but the date column is only a visual target. The operation always moves the checked-in guest immediately for the whole stay; it never schedules a future move.

Timeline will provide both interaction styles: drag and drop for fast moves, and a click-based “Move guest” action for keyboard and mouse users who do not use dragging.

Example:

| Action | Result |
| --- | --- |
| Drag guest from B-1 to B-4 | Guest moves immediately; B-1 follows existing cleanup behavior and B-4 becomes occupied |

## Open questions

No open product questions remain.

## Implementation plan

1. Trace and reuse the existing `changeBed` route and `movePhysicalBed` transaction, adding only the check-in identity guard needed for Timeline’s move action.
2. Add drag state and drop targets to `AdminTimeline`; occupied guest cells become draggable only for guests with a linked `checkinId`, and available cells accept drops. Any visible date column invokes the same immediate move.
3. Add a click-based “Move guest” popup action that enters a move mode, then lets staff select any available bed in the Timeline. Keep assignment, checkout, unassign, and cleanup actions unchanged.
4. Preserve permission checks (`canAssignBed` / existing Timeline compatibility), stale-target 409 handling, and the existing audit/history entries.
5. Update Timeline flow/page documentation and add focused tests for drag/click wiring, permission denial, linked versus legacy guests, occupied/cleanup targets, stale conflicts, and successful whole-stay moves.

## Validation

- Run focused route and UI tests for `changeBed` and Timeline move interactions.
- Run the browser path for drag and click moves with mocked admin APIs on desktop and mobile layouts.
- Run TypeScript, the full Vitest suite, `git diff --check`, and the production build before handoff.

## UI direction

This is a dense admin dashboard surface, so the landing-page anti-slop guidance is not applied literally. The implementation will follow the existing Goko Timeline design system: calm green/sand palette, compact rounded controls, clear status colors, and restrained motion.

- Show a clear “Move guest” affordance in the occupied-cell popover with an icon and plain label.
- Use a visible move mode with a small status banner, source guest name, cancel control, and concise instruction to choose a free bed.
- Add a subtle drag lift and target highlight, with a stronger drop affordance on available cells only.
- Keep occupied, checkout, cleanup, and unavailable cells visually distinct; do not make drag targets look like ordinary free cells.
- Provide keyboard and pointer access through the click-based flow, visible focus states, `aria` labels, and a non-drag alternative.
- Animate only the move-mode transition, target feedback, and refresh state; respect reduced-motion preferences.
- Keep the interaction usable on narrow screens where the horizontal Timeline scrolls.

## Verification target

- A staff user can drag a checked-in guest to a free bed and the old bed follows the existing cleanup behavior.
- A staff user can use the click-based Move guest action to select a free bed and gets the same result.
- Invalid, occupied, cleanup, stale, unauthorized, checkout, and retry cases fail without partial state.
- Existing booking assignment behavior remains unchanged.
