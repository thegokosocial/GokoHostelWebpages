# Staff booking availability

| Path | Expected result | Coverage |
|---|---|---|
| Staff create, edit or extend | Same units free throughout, limited by lowest nightly combined capacity after holds | Inventory tests and booking API |
| Four guests in two doubles | One online and one Mixed unit, four slots saved | Desktop and mobile picker, SQLite |
| Website and OTA | Only online units qualify for new sales | Guest search and channel assignment tests |
| Partial doubles, blocks, holds and competing writes | Never offer an occupied half or save a partial group | Picker and conflict tests |
| Missing permission | Existing booking permission still required | API RBAC |
| Channel changes and retries | Compare nightly online counts, avoid duplicate writes on retry | Sync and booking tests |

Mixed means a staff booking may use different pools on different nights. The picker takes each pool's minimum, then offers the remaining guaranteed capacity as Mixed. A nightly total alone cannot guarantee the same bed throughout.

Mixed assignments use the existing walk-in storage value. Each night, remaining online inventory is limited by both the online ceiling less online commitments and the physical capacity left after all commitments. This consumes walk-in slack first and then online capacity, even when dates or quotas change. The server checks the online count before and after the booking. No extra nightly records or migration are required.

## Verification

For Dec 24 through checkout Dec 28, use nightly online/walk-in counts of 3/0, 2/0, 1/1 and 3/0. With DOUBLE 3 and DOUBLE 4 continuously free, expect one online unit and one Mixed unit. Selecting both supports four guests. Expect online counts of 1, 0, 0 and 1 after saving. The checkout night remains independent.

Active website holds reduce the quota before the picker ranks beds. The calendar marks those units as temporary website holds. Expired and released holds do not count. Early arrivals and extensions check the picker before moving assignments. An insert conflict during new booking creation releases prior slots before returning a conflict.

The existing booking-level channel hold policy in [PMS flows](flows-pms.md) remains in effect. A partial online assignment can release the hold for an entire multi-room reservation. Confirm all rooms are assigned when handling those reservations.

Run the inventory availability, booking calendar integration, guest search, channel assignment and Aiosell inventory sync Vitest suites. Run the admin-mixed-booking Playwright spec on desktop and mobile. The browser spec uses mocked data. The integration suite uses a temporary SQLite database.
