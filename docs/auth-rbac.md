# Auth and RBAC

Management → Server Sync is admin-only, including direct links. Management access alone grants no sync rights. The sync POST handler accepts an admin session, admin password or sync secret for protected actions including conflict reads and resolutions. Heartbeat is public.

`getRecordSettings` on admin checkins requires admin, like `getSetting` and `setSetting`. Neither Records nor Dashboard view access grants settings access. Dashboard continues returning its existing validation and age values.

The enquiry alert cron requires the server CRON_SECRET bearer, including for administrators. Delivery targets admin subscriptions only and respects operations notification preferences. No new user permission or public replay endpoint is introduced.

Combined food-bill sharing uses the existing `canGenerateFoodBills` | `canMarkPaid` | `canViewFoodOrders` action gate. `createCombinedBillShareLink` validates 1–200 current unpaid orders and creates a token authorized by its exact order allowlist, not a recipient phone.

Guest photo listings add no permission keys: dates-only availability and sanitized accommodation content remain public, cloud-only and read-only. Administrator-only Booking Settings saves `maxSelectedBeds`, `directBookingDiscountPercent`, calendar holidays, room content, and property galleries with revision/CAS protection; calendar writes submit only the holiday list so unrelated setting drafts are not committed. Room/property mutations and uploads return 403 for manager/staff and on Pi. Resolved calendar markers are display-only data on existing authorized calendar reads, with no new permission key or policy/payment configuration exposed. Browser prices and bed selection are advisory; `prepareGuestCheckout` re-reads settings/rates and enforces both pricing and selection server-side. Lookup retains email-code verification. See [guest booking UI](guest-booking-ui.md).

Staff WhatsApp routing adds no permissions or aliases. Management → My Preferences is available to every authenticated admin-shell user, but does not expose any other Management tab to users lacking its existing gate. Booking-template, review preparation, and Food Bill gates remain authoritative; the prepared-draft panel is within the authenticated shell and retains drafts only for their owner. The app preference is device-local and keyed by username. See [WhatsApp messaging](whatsapp-messaging.md).

Notification delivery uses `canReceiveBookingNotifications`, `canReceiveCheckinNotifications`, `canReceiveFoodNotifications`, `canReceiveTaskNotifications`, `canReceiveAttentionNotifications`, `canReceiveOperationsNotifications`, and `canReceiveReminderNotifications`. Admin assigns these category grants in Users; legacy DB users with none of the category keys keep all categories until explicitly configured. The user may further mute allowed events per device (including Check-in Needs Review) but cannot override an admin denial. `/api/push` derives endpoint ownership from the authenticated session. Lock-screen food and check-in review alerts use first names only. See [Push notifications](push-notifications.md).

**Git-safe.** Passwords: [secrets-and-access.md](secrets-and-access.md).

Code: `src/lib/auth.ts`, `src/lib/actionPermissions.ts`, `src/lib/adminNav.ts`.

---

## How login works

The admin and kitchen SPAs authenticate once through `/api/auth/login`. The server issues an HttpOnly session cookie; subsequent API calls do not send or store the password. “Remember me” extends that server-side session to 15 days; otherwise admin sessions last 8 hours and kitchen sessions 12 hours. `/api/auth/logout` revokes the current session and `/api/auth/session` restores the UI state. Cloudflare and Pi sessions are local to each runtime.

```mermaid
sequenceDiagram
  participant U as Staff
  participant UI as /admin
  participant API as POST /api/admin/*
  participant AUTH as authenticateUser
  U->>UI: ADMIN_PASSWORD
  UI->>API: password + action
  API->>AUTH: compare env or hash
  AUTH-->>API: role + permissions
  API-->>UI: JSON or 401/403
```

**Env passwords:** values in [secrets-and-access.md](secrets-and-access.md).

| Env | Username when required | Result |
|-----|------------------------|--------|
| `ADMIN_PASSWORD` | omitted, or `admin` | `role: admin`, `permissions: {}`, **bypasses** all maps |
| `MANAGER_PASSWORD` | omitted, or `manager` | `role: manager`, full Food & Kitchen set via `grantAllFoodStaffPermissions({})` (non-food keys remain empty) |

DB users retain the JSON `permissions` object. New password hashes use a versioned per-user salted PBKDF2-SHA-256 KDF with 100,000 iterations (the Cloudflare Workers WebCrypto ceiling); legacy hashes migrate after successful login.

Kitchen (`authenticateKitchen`): env admin **or** env manager **or any DB user hash** (no username). Standalone `/kitchen` access uses the `scope=kitchen` session cookie; the embedded Admin → Food Orders → Active Orders view uses the already-authenticated `scope=admin` session and remains behind the `canViewFoodOrders` page/tab gate. Passwords are not stored in browser storage.

---

## Gate function

```ts
// src/lib/actionPermissions.ts
actionAllowed(role, permissions, required)
// admin → always allowed (unless required === "admin_only" and role !== admin)
// admin_only → admin_required if not admin
// string | string[] → any listed key true on permissions

permissionDeniedPayload(required)
// 403 JSON: { error, code: "permission_denied", requiredPermissions, howToFix }
// error names catalog labels + keys; howToFix points at Management → Users
```

**Trap:** env manager has empty permissions → **forbidden** on every gated action. That is intentional (changelog item 2). Give them a DB user with keys, or use `ADMIN_PASSWORD`. Create actions on food-orders / expenses / splits / checkins return `permissionDeniedPayload` so the UI shows which keys to grant.

Website CMS: **admin role only**, not a permission key. **403 on Pi.**

`auth` on checkins returns `{ role, permissions }` with no extra gate. `changeMyPassword` is **omitted** from `ACTION_PERMISSIONS`, so `actionAllowed(undefined)` → **allowed** for any authenticated user.

Bookings, Timeline, and Inventory custom date ranges are view filters. They do not add permissions or change the existing page/action authorization: Bookings still requires `canViewBookings`, Timeline `canViewTimeline`, and Inventory `canManageInventory`.

`/api/admin/channel-manager`: admin role for configuration and mutation actions; `getSyncLogs` is a read-only exception gated by `canViewLogs`. `/api/admin/food` uses a per-action permission map for menu, stock, and food settings; admin bypasses all permissions. `getBillBranding` is an OR of `canGenerateFoodBills` | `canManageFoodSettings` | `canViewFoodOrders` (returns bill branding keys + `food_tax_rate` only). Combined bill output uses the already authorized preview branding snapshot, so Print/PDF does not make a second branding request after the SPA clears its login password. `updateFoodSettings` / Bill Settings UI / `bills` R2 upload require `canManageFoodSettings`. Food-orders `createBillShareLink` is an OR of `canGenerateFoodBills` | `canMarkPaid` | `canViewFoodOrders`; it validates phone ownership of the selected hostel `checkinId` or walk-in normalized guest name before minting an identity-scoped link. The public phone lookup remains unauthenticated but returns no order details until an ambiguous identity is selected.

`/api/admin/booking-settings`: `getSettings`, `saveSettings`, and `checkGatewayReadiness` require authenticated **admin role**, and all return 403 on Pi. Same gate for `getEmailTemplates` / `saveEmailTemplates` / `getSmsTemplates` / `saveSmsTemplates`. Management's `bookingSettings` and `razorpayPayments` tabs are admin-only/Cloudflare-only. No new permission key or fallback is introduced for this foundation. Invalid saved drafts fail closed with 409 `BOOKING_SETTINGS_INVALID`; partial saves preserve other saved fields. `/api/booking/config` and `/api/booking/destination` are public but expose only validated guest routing, not the authenticated Channel Manager config. Their dedicated query selects only guest destination/API base columns, never password or webhook-secret columns. Readiness currently means configuration presence only, never capture/webhook/provider verification. Native checkout is disabled. See [Website booking foundation](flows-website-booking.md).

Accommodation actions `getAccommodationContent`, `saveRoomContent`, and `savePropertyGallery` use the same administrator/Cloudflare gate. Both Booking Settings → Rooms & Rates and Website → Rooms & Photos use these actions and edit the same records; only Booking Settings exposes the direct-booking discount. Saves validate safe URLs and bounded galleries, require the row revision, and return `ACCOMMODATION_CONTENT_CONFLICT` on stale edits. `/api/admin/website/upload` accepts the admin-only `rooms` folder; deletion is reference-checked across Website and accommodation CMS rows.

Booking Settings saves additionally require the revision returned by `getSettings`; stale/missing revisions and intervening database writes return 409 `BOOKING_SETTINGS_CONFLICT` without overwriting drafts. `/api/admin/booking-payments` is authenticated **admin-role-only** for every action including `listWebsiteAttempts` (Website payments ledger) and the ₹1 test preview actions (connectivity, list, create, get, claim checkout, verify callback, reconcile, refund, retry webhook); manager/staff permissions and compatibility aliases never grant access. `/api/admin/food-payments`: `listFoodQrAttempts` / `getFoodQrAttempt` are **admin-only**; `ensureFoodQr`, `reconcileFoodQrAttempt`, and `closeActiveFoodQr` (**Retire QR**) are an OR of `canGenerateFoodBills` | `canMarkPaid` | `canViewFoodOrders` (admin Bill drawer + Food ledger reconcile/retire). Guest `POST /api/food/bills/qr` is unauthenticated but requires a valid share token (not phone-only), scopes orders to that token’s checkin/walk-in, and never accepts a client amount. Active QR claims block payment edits, discounts, cancels, voids, quantity/price edits, and reassignment; `markOrderPaid` supersedes open claims after `releaseFoodQrForDeskPayment` (409 if Razorpay already captured). Razorpay-captured methods cannot be rewritten to cash/online via `updatePaymentDetails`. The admin UI may send an empty password after login because authentication then resolves the existing admin session cookie; an empty or missing session is still rejected with 401. All gateway routes/services reject Pi. New test orders/checkout claims/refunds require `RAZORPAY_TEST_PREVIEW_ENABLED=true`; reconciliation survives disabling it with original test keys. No stored payment permission is introduced for this isolated preview. `/api/webhooks/razorpay` is public but requires exact-byte HMAC against configured test and/or live webhook secrets and a valid event ID. It does not accept a client-selected environment. See [Razorpay workflows and release boundary](integrations-razorpay.md).

The Booking Settings auto-no-show toggle is administrator-only and creates no permission key. Its CRON_SECRET-protected job can only transition Booking.com `guest_declined` stays after check-in; it records the actor as `system` and does not create a refund. The separate CRON_SECRET-protected Aiosell no-show retry job has no user permission surface: it retries only durable, due transient provider failures and never changes the local booking lifecycle.

`/api/admin/reviews`: entry gate is admin **or** `canViewReviews`. Mutations require the dedicated key (`canSendReviewRequests`, `canManageReviewSettings`, `canEditReviewRequests`) in addition to that entry gate — view alone no longer unlocks send/edit/settings. `getReviewWhatsAppTemplates` is read-only; `saveReviewWhatsAppTemplates` uses `canManageReviewSettings`.

`/api/admin/import` uses the shared session and `canAddCheckin` for templates and uploads. Both bulk APIs bound multipart input before opening any spreadsheet and authorize before workbook processing. `/api/admin/upload` uses the shared session and `canAddCheckin` or `canEditRecords`. `/api/admin/bulk-import-accounts` requires `admin_only` for both expense and income template downloads and uploads. Manager and staff callers previously admitted by authentication alone now receive 403 even with create, settings or legacy account keys. Unauthenticated callers receive 401.

Checkins Management ops: `healthCheck`, `runBackup`, `getAuditRetention` / `setAuditRetention` / `cleanupAuditLog` are `admin_only`. `getAuditLog` / `getInventoryAuditLog` use `canViewAudit`; `getSystemLogs` uses `canViewLogs`.

Form C: token = `ADMIN_PASSWORD` or fallback `"goko-form-c-secret"`.

Sync: `ADMIN_PASSWORD` **or** `SYNC_SECRET`.

Aiosell webhook: D1 `channel_config.webhookSecret` via `Authorization` or `x-api-key` (raw or `Bearer …`). 503 if inactive or secret empty. 401 on mismatch.

---

New Razorpay test order/checkout/refund operations additionally require a current test webhook secret and successful preflight of every gateway table/column. These setup checks do not weaken the admin-role or Pi denial gates.

`food_auto_release_paid_tables` is an opt-in Food Settings value. It is read and saved through the existing `getFoodSettings` / `updateFoodSettings` actions, so it requires the existing `canManageFoodSettings` permission and introduces no new permission key.

## Full permission keys (Users UI)

From `ManagementUsers.tsx`. Admin bypasses all. Putting a key in the UI **does not** always mean the API checks it (see [llm-onboarding.md](llm-onboarding.md) §4).

**Nav:** `canViewDashboard`, `canViewBookings`, `canViewBeds`, `canViewTimeline`, `canViewRecords`, `canViewFoodOrders`, `canViewAccounts`, `canViewSplits`, `canViewReviews`, `canViewManagement`, `canViewAudit`, `canViewLogs`, `canViewTasks`

**Check-in:** `canAddCheckin`, `canAssignBed`, `canCheckout`, `canMarkClean`, `canEditRecords`, `canDeleteRecords`

**Booking:** `canAddBooking`, `canCheckIn`, `canCheckOut`, `canDeleteBooking`, `canRecordBookingPayments`, `canCorrectBookingPayments`, `canManageBookingContacts`, `canManageBookingTemplates`

**Food:** `canViewFoodOrders` (nav + Active Orders + reads), `canViewFoodTabs` (Order Summary), `canPlaceOrders`, `canEditFoodOrders`, `canVoidFoodOrders` (void lines **and** cancel unpaid whole orders), `canMarkPaid`, `canApplyFoodDiscounts`, `canGenerateFoodBills`, `canManageInventory`, `canViewMenu`, `canManageMenuCategories`, `canManageMenuItems`, `canToggleMenuAvailability`, `canManageFoodSettings`, and `canManageKitchenAutoPrint` (hosted Bluetooth auto-print station, handoff, and recovery). **View alone cannot place/edit/void/cancel** — mutations require the dedicated keys. Every staff/manager receives the **full Food & Kitchen set** (including menu/inventory/settings + `canReceiveFoodNotifications`) via `grantAllFoodStaffPermissions` on Users create/update, new-user form defaults, `authenticateUser`, and session refresh — so a missing or false food key in stored JSON cannot block front-desk work. `canManageKitchenAutoPrint` is deliberately excluded from that automatic grant: an administrator must assign it to the reception/printer account. Env `MANAGER_PASSWORD` logins also receive the standard food set but need this explicit key for auto-print; admin bypass remains. The food payment modal may call `getFoodReceiptAccounts` with an empty password after login; it authenticates through the existing admin session cookie and still requires `canMarkPaid` (or admin bypass).

**Expenses:** `canAddExpense`, `canEditExpense`, `canDeleteExpense`, `canViewExpenses`, `canViewFoodBills`, `canAddIncome`, `canReconcileCash`, `canReconcileOnline`, `canSettlePlatformPayments`, `canAdjustPlatformReceivables`, `canManageAccountSettings`, `canManageVendors`, `canManageEmployees`, `canManagePayroll`

**Splits:** `canAddSplitExpense`, `canEditSplitExpense`, `canDeleteSplitExpense`, `canSettleSplits`, `canManageSplits` (plus nav `canViewSplits`). `payGokoReimbursement` / Goko-as-payer add **and update** / `listAccounts` also need `canAddExpense` (inline AND; `actionAllowed` arrays are OR).

**Reviews:** `canViewReviews`, `canSendReviewRequests`, `canEditReviewRequests`, `canManageReviewSettings`

**Analytics:** `canViewAnalytics`

**Tools:** `canUseQRGenerator`, `canManageAttendance`, `canViewQuickLinks`, `canManageTasks`

**Notification categories:** `canReceiveBookingNotifications`, `canReceiveCheckinNotifications`, `canReceiveFoodNotifications`, `canReceiveTaskNotifications`, `canReceiveAttentionNotifications`, `canReceiveOperationsNotifications`, `canReceiveReminderNotifications`. These are delivery grants rather than page/action authorization keys; the push sender enforces them before device preferences.

`canManageInventory` gates the **Inventory** admin tab and `/api/admin/inventory`, plus stock controls inside Menu. Menu viewing and administration use the dedicated menu permissions above.
`canCheckIn` / `canCheckOut` are grantable calendar controls. The booking API remains backward-compatible with `canAddBooking`. `canManageBookingContacts` permits staff to add, edit, and delete custom phone/email rows on any booking; PMS-origin rows are immutable, and this permission does not change food-tab, check-in identity, review, or payment lookup behavior.
Obsolete keys and their planned cleanup are tracked in [permission-debt.md](permission-debt.md).

Menu deletion permissions are unchanged: `canManageMenuItems` archives an item and `canManageMenuCategories` archives a category and its items. Archiving preserves historical orders; it does not grant permission to delete order history.

### Admin nav permissions

| Section | Key |
|---------|-----|
| dashboard | `canViewDashboard` |
| bookings | `canViewBookings` |
| beds | `canViewBeds` |
| timeline | `canViewTimeline` |
| inventory | `canManageInventory` |
| records | `canViewRecords` |
| foodOrders | `canViewFoodOrders` |
| expenditure | `canViewAccounts` |
| splits | `canViewSplits` (omitted from `ADMIN_NAV` on Pi) |
| reviews | `canViewReviews` |
| management | `canViewManagement` for operational tabs; authenticated users may enter only My Preferences without it |

Admin always sees all. Staff see first allowed section (`firstVisibleAdminSection`).

Management tabs: My Preferences is self-service for every authenticated admin-shell user and grants no operational access. Other tabs keep their existing parent and tab gates: most are `adminOnly: true`; exceptions include Audit (`canViewAudit`), Logs (`canViewLogs`), History, Rates, Menu (`canViewMenu`), Food Settings (`canManageFoodSettings`), QR (`canUseQRGenerator`), Account Settings (`canManageAccountSettings`), Analytics (`canViewAnalytics`; existing managers retain compatibility access), Links & QRs (`canViewQuickLinks`), and To Do (`canViewTasks` or `canManageTasks`). Users without existing Management access see only My Preferences. The QR Generator API enforces `canUseQRGenerator` as well as the UI gate. To Do viewers see the shared active queue but can update only tasks assigned to themselves; `canManageTasks` controls create/edit/reassign/archive/reopen and all-task management. Dashboard task data is returned for the authenticated DB user with `canViewTasks` or `canManageTasks`. Recording a purchase-task expense additionally requires existing `canAddExpense`. Audit retention and log-level settings remain admin-only; Links & QRs mutations are admin-only. The public guest page is `/quick-links`; it exposes active cards only. Website hidden when `NEXT_PUBLIC_GOKO_RUNTIME === "pi"`.

---

## Action maps (source of truth in routes)

### `/api/admin/checkins`

| Actions | Perm |
|---------|------|
| list, verifyCheckin, getFormCData | `canViewRecords` |
| getBookingResolutionData | `canAddBooking` **or** `canViewRecords` |
| searchBookingsForCheckin | `canAddBooking` |
| linkBookingToCheckin, markCheckinNoBookingNeeded | `canAddBooking` |
| add | `canAddCheckin` |
| addPast, reExtractFormC, updateFormCData, removeFormCSubmission | admin_only |
| update | `canEditRecords` |
| delete | `canDeleteRecords` |
| getDeleteInfo | `canDeleteRecords` |
| getDashboard, markVibeMatched | `canViewDashboard` |
| checkoutBed, checkoutGuest, bulkCheckoutGuests, undoCheckout, getPendingFoodTab | `canCheckout` **or** `canViewDashboard` |
| getBeds | `canViewBeds` **or** `canViewTimeline` |
| getBedHistory | `canViewBeds` |
| assignBed, unassignBed, changeBed | `canAssignBed` **or** `canViewBeds`; physical bed assignment is independent of online booking-bed assignment, so a checked-in online guest uses the normal Beds flow and may take any physically available slot; assignment targets the check-in identity |
| markClean | `canMarkClean` |

Before deletion, Records checks linked food orders using `getDeleteInfo` and shows their order numbers, totals, and statuses. Deleting a check-in preserves historical food orders and physical bed rows by clearing their nullable `checkinId` references before deleting the check-in record.

Records detail and edit dialogs are presentation only: opening a record adds no API permission. Their controls use the existing action map (for example, `canEditRecords` for edit/upload, `canAddBooking` for booking resolution, `canDeleteRecords` for record deletion, and `canViewDashboard` for Vibe resolution); the server remains authoritative for every mutation.
| getBookings, getUpcomingBookings, updateBookingStatus | `canViewBookings` |
| addBooking | `canAddBooking` |
| deleteBooking | `canDeleteBooking` |
| audit reads (`getAuditLog`, `getInventoryAuditLog`) | `canViewAudit` |
| system/PMS log reads (`getSystemLogs`, `getSyncLogs`) | `canViewLogs` |
| users, audit retention, backup, settings, stats, health, rate scrape writes (`startRateScrape`, `updateRateScrapeResults`), initDorms… | admin_only |
| saved rate scrape reads (`getLatestRateScrape`, `getRateScrapeStatus`) | `canViewManagement` |

Audit presentation fields are read-only enrichments; they do not change the `canViewAudit` requirement or grant access to any additional data.

### `/api/admin/attendance`

`getAuditHistory` is a history-only read for the Management → Audit → Attendance tab and uses `canViewAudit`; it does not return payroll or attendance-calendar data. `getMonth`, `getPayroll`, and attendance/policy mutations require `canManageAttendance` for manager and staff accounts; admin bypasses the permission map. The Management → Attendance calendar uses the same permission for editing.

### `/api/admin/tasks`

`listTasks` requires `canViewTasks` or `canManageTasks`; `getTaskAssignees`, create/edit/archive/reopen and follower selection require `canManageTasks`. Create and edit require only a title when supplied; primary and secondary assignees are optional, active, distinct database users, and clearing both leaves a task unassigned. The secondary assignee is always retained as a follower while assigned. Task `type` may be `general`, `purchase`, or `shopping`. Followers must be active database users. `updateAssignedTask` and task-file uploads require `canViewTasks` plus an exact primary or secondary assignee match unless the user has `canManageTasks`. `addTaskNote` allows manage, either assignee, or follower collaborators. `setShoppingItems` / `toggleShoppingItem` are limited to shopping-type tasks (managers set the full list; collaborators toggle bought). Completing all shopping items auto-sets status to `done`; unchecking any item reopens `in_progress` when previously done. `createTaskExpense` requires `canAddExpense`, validates a purchase task and one-to-one task link, and reuses the task’s Drive attachments. `deleteArchivedTask` is admin-only: hard-deletes the task row and Drive files, unlinks any expense (`expense.task_id` cleared), and never deletes the expense. Status-change and first-completion pushes go to followers (actor excluded), filtered by `canReceiveTaskNotifications` and device preferences. Task rows (notes/shopping JSON, follower usernames, both assignee references) sync with soft-delete LWW; Drive objects are not synced.

Dashboard checkout rows show room status from a matched booking and food status from active check-in orders. Room matching is read-only and identity-first: it uses the check-in booking reference, then a unique normalized phone or guest-name match with overlapping stay dates. A physical bed’s booking assignment is never used as an identity match; planned room/bed labels are displayed separately and do not change physical occupancy or payment state. Unlinked legacy guests are shown as room `not_linked`. An overall clear state is shown only when a room is linked and both room and food balances are clear.

Active `Walk-in` and `Offline booking` check-ins with no exact or unique identity/date booking match show a Records resolution prompt to users with `canAddBooking`. The prompt supports creating a booking from the check-in, linking a selected existing booking, or permanently marking no booking needed. Resolution state is stored on the check-in and is synced; creating a booking preserves the self-check-in reference as the manual booking reference and reuses the existing assignment path. Aiosell inventory is updated only when at least one selected bed is `online`; `offline` and `block` assignments remain internal.

For `add`, `addPast`, and `update`, any non-Indian nationality must use `idType=passport` and include a stored visa document link. The Admin Records UI prompts for visa uploads; self-check-in enforces the same rule through its public validation flow. Indian guests may use Aadhaar, Driving Licence, or Passport. Records **Past** is admin-only in both UI and API (`addPast: admin_only`); it creates an archival check-in only, not a PMS booking.

### `/api/admin/bookings`

Guest-detail-only booking edits omit an unchanged nightly rate, so they preserve the saved total instead of repricing under changed tax or discount settings.

Calendar PMS. View keys `canViewBookings`; this includes `getCalendarData`, `getAllBookings`, and booking details. `getAllBookings` is read-only, date-overlap filtered, paginated, and includes cancelled/no-show/closed rows without changing calendar visibility. `editReservation` uses `canAddBooking` and is available from the detail panel for manual/offline/walk-in bookings; the server validates all guest, date, capacity, assignment, pricing, and state rules. Manual booking edits may also change final amount received: increases require a payment method and online receipt account when applicable; decreases are either correction-only or a recorded cash/online/split refund, with online receipt reversal. Mutating `canAddBooking` / `canDeleteBooking` / `canCheckIn` / `canCheckOut`. `getPendingFoodTab` is the same OR as `checkOut`. `releaseForNoShow`, `cancelBooking`, `hardDeleteRecordsWalkinBooking`, `refundWebsiteOrphan`, `markNoShow`, and `retryNoShow` require `canDeleteBooking`; full cancel of a Records-linked walk-in reopens the check-in to pending; hard-delete permanently removes only Records-linked manual walk-in/offline bookings (not OTA/website). Release-for-no-show is Booking.com-only, preserves the OTA row locally as `guest_declined`, frees beds/Aiosell inventory, and allows no-show only after check-in. Rollback check-in/out = admin_only; **Undo check-out** is rendered only for admins on `checked_out` stays. Unassigned **Reject** is admin/manager (`role`), not `canDeleteBooking` — staff 403 on full-cancel of a stay with no assigned beds. Overflow bed assignment remains under `canAddBooking` and is capacity-checked against guest count after server-side whole-stay availability validation. Env manager can Reject without that key; assigned cancel still needs `canDeleteBooking`.

Walk-in creation may record an optional cash or online advance. `getRoomReceiptAccounts` is available to `canAddBooking`, `canCheckIn`, `canRecordBookingPayments`, or `canDeleteBooking` users and returns only active room-receipt account display data. `canDeleteBooking` is included so staff already authorized to cancel/no-show can select an account for an online refund; it does not grant collection permission. Online advances create the normal booking receipt and are server-validated against the recomputed total; manual reservation edits can correct or adjust collected money, and reject totals below the final amount received.

Eligible OTA pay-at-property bookings have a dedicated payment flow: `collectOtaBookingPayment` requires `canRecordBookingPayments` plus the existing booking view gate. It records a cash/online/split collection and does not grant booking edit, check-in, cancellation, or refund rights. `refundOtaBookingPayment` remains under `canDeleteBooking`; immediate cancellation/no-show refunds also require authorization for that lifecycle action. `correctOtaBookingPayment` requires `canCorrectBookingPayments` (reason-required; reverses mistaken journal Paid, does not refund the guest). Admin bypass behavior remains unchanged.

### `/api/admin/inventory`

All actions: `canManageInventory`. The route checks `permissions.canManageInventory` directly (not via `actionAllowed` aliases). Env managers with an empty permissions object are denied. Bulk actions write the local mutation, then wait for the bounded Aiosell push before reporting PMS success. If the local write succeeds but PMS rejects or times out, the response reports the failed sync separately and the UI offers a PMS-only retry; local inventory/rate/restriction data is retained. The protected scheduled inventory retry remains a server-side safety net for dirty inventory rows.

### `/api/admin/analytics`

Staff need `canViewAnalytics`. **Manager and admin roles bypass that key** (compatibility). Range max 366 days.

### `/api/admin/food-orders`

`saveOrderEdits` uses **`canEditFoodOrders` only** and commits staged item changes, inventory deltas, optional exact refunds, payment projections, receipts, and audit entries transactionally; its operation ID makes retries idempotent. `cancelUnpaidOrder` and `voidItem` use **`canVoidFoodOrders` only**, verify zero net collected amount for whole-order cancel, then mark cancelled, restore inventory, and record modification/audit history. `placeOrderForGuest` requires **`canPlaceOrders` only** (nav `canViewFoodOrders` is the page entry gate, not a mutation grant). Paid or partially paid orders are rejected by the server. All unpaid read paths derive inclusion from net due (`amount_paid - amount_refunded`) instead of trusting a stale payment-status projection, so walk-ins and hostel orders remain billable. Item editing and payment correction controls are outside the Bill view; Bill contains outstanding items and payment actions.

The date preset read `getPaymentHistoryDays`, approval list and walk-in cards require `canViewFoodOrders` or `canMarkPaid`. Tabs-only access does not grant any of those reads.

View list/tabs: `canViewFoodOrders` / `canViewFoodTabs`; the Order Summary UI accepts either of those view permissions and is also available to pay-only staff with `canMarkPaid`. Combined Bill supporting reads (`getCombinedBill`, `getCombinedBillOptions`, `getGuestsWithTabs`, `getGuestTab`, `getMenu`) also allow `canGenerateFoodBills`. Place: `canPlaceOrders`. Edit qty/market-price/`saveOrderEdits`/reassign: `canEditFoodOrders`. Void item / cancel unpaid: `canVoidFoodOrders`. Kitchen status advance on Active Orders: `canEditFoodOrders` or `canPlaceOrders`. Pay, payment correction, refund, and one-order revert: `canMarkPaid`; discount (Order Summary and Combined Bill): `canApplyFoodDiscounts` or `canMarkPaid`; payment is rejected while an active line remains price-pending. `applyDiscount` targets unpaid due orders; `removeDiscount` clears only zero-collection discounted orders (`isFoodDiscountRemovable`) and 409s when every requested id has collected payment. Percent > 100 is rejected with *max discount % can be 100 itself*. `markOrderPaid`, `applyDiscount`, and `removeDiscount` accept multiple order IDs and apply the combined write/audit/receipt operation transactionally, so a validation or write failure does not leave a partial combined result. Food payment is balance-based: `amount_paid` is preserved through edits, combined payment charges only outstanding balances oldest order first, and an individual revert clears only the selected order’s payment. Order Summary uses `listOrders` only on explicit request for date-filtered paid history while unpaid/partial balances remain visible without an age cutoff; its Bill view allows `canMarkPaid` users to correct or revert one order at a time. Managers receive these capabilities through the same stored permission keys as staff; env `MANAGER_PASSWORD` also receives the full Food & Kitchen set at auth (non-food keys stay empty). The former destructive `cleanupOldOrders` action is retired; the Audit tab applies global retention as a read boundary while preserving food-order records. Single and batch `getOrderDetails` reads accept any of `canViewFoodOrders`, `canViewFoodTabs` or `canMarkPaid`. The summary requests walk-ins, active orders and paid history only with `canViewFoodOrders` or `canMarkPaid`. Tabs-only access retains the hostel API reads. The top-level Food Orders navigation gate still requires `canViewFoodOrders` for non-admin users. Selecting dates grants no extra access. Both payment method changes and **Revert to Pending** use `updatePaymentDetails` with `canMarkPaid`.

### `/api/admin/expenses`

Accounts navigation: Bills Payable creation is gated by `canAddExpense`; the separate Unpaid Bills records tab is gated by `canViewExpenses`. Both retain the Accounts page-entry gate `canViewAccounts`. Records visibility does not authorize note, payment, increase or deletion; those retain the action map below. Read responses include vendor labels and the full activity history, including reversed payments. No new key or compatibility alias is added.

`listPayableBills` and `getPayableBill` require `canViewExpenses`; creating a payable bill, appending its notes, and recording an installment require `canAddExpense`; editing bill details or appending invoice files and adding a reasoned total increase requires `canEditExpense`; deleting an empty bill requires `canDeleteExpense`. An installment requires a bounded payment note and is stored as an ordinary linked expense with its actor/timestamp, so normal account/date reconciliation checks still apply. No new permission keys are added.

Recurring expense routes are Admin-only. No staff or manager permission key grants rule, draft, skip, or automatic-post access; pending drafts have no ledger effect until the existing expense API posts them.

`createInternalTransfer` requires both `canAddExpense` and `canAddIncome`. It writes a linked source expense and target income in one operation; ordinary edit/delete actions cannot alter either transfer row.

list/getMy: `canViewExpenses`. add: `canAddExpense`, including up to five optional JPEG, PNG, WebP, or PDF bill attachments (10 MB each). update/delete: edit/delete expense keys. food revenue **and** room revenue (`getRoomRevenue`): `canViewFoodBills`. ledger: `canViewAccounts`. income: `canAddIncome`. cash reconcile: `canReconcileCash`; configured-account reconcile: `canReconcileOnline`. The retired `canReconcileAccounts` and `canReconcile` keys grant both scopes during compatibility. Undo reconciliation is Admin-only. Opening balance: `canManageAccountSettings` (legacy alias `canManageAccounts`).

`getAccountActivity` requires both `canViewAccounts` and `canViewExpenses`; this is an AND gate for Cash, an individual account, and the default `all` selection. Its online food rows are payment-level projections over per-order receipts, and Cash includes manual income/expenses plus journaled food and room cash movements. These projections do not grant payment or reconciliation permissions. `getExpenseEditOptions` requires `canEditExpense`.

Accounts UI shows the Reconcile tab when either scoped reconciliation permission is available. Every account is saved separately; server authorization is selected from the submitted cash/online target. Account Settings (`canManageAccountSettings`) controls the default-on daily-reconciliation requirement; opted-out real accounts cannot be reconciled through the API and are omitted from completion status.

### `/api/admin/splits`

Every action requires `canViewSplits`. Then: list* → view; people/groups → `canManageSplits`; `addExpense` → `canAddSplitExpense`; update/delete → edit/delete keys; `addSettlement` / `deleteSettlement` / `payGokoReimbursement` → `canSettleSplits`. Goko cash paths **and** `listAccounts` **also** require `canAddExpense` after the map. 403 on Pi. See [flows-splits.md](flows-splits.md).

### `/api/admin/account-settings`

Accounts/vendors/categories actions use `canManageAccountSettings` (or legacy `canManageAccounts`) or admin; employee actions also accept `canManageEmployees`, and payroll actions use `canManagePayroll`. `getFoodReceiptAccounts` is a read-only active, non-virtual account list gated by `canMarkPaid` for the food payment modal; it does not grant account-management access. `removeEmployee` requires `canManageEmployees` (or the account-settings fallback) and only removes an inactive employee from the roster; linked history is retained.

### `/api/admin/platform-settlements`

`list` requires `canViewAccounts`. Platform and inclusive check-in date filtering, mobile whole-card selection, and selected money totals operate only on the rows returned by `list` and do not relax action authorization. `createSettlement`, `allocate`, `allocateBatch`, and `refreshWebsiteFees` require `canSettlePlatformPayments`; `adjust`, `setWebsiteFees`, and `recognizeMissing` (ops API backfill; not exposed in Accounts UI) require `canAdjustPlatformReceivables`. Admin bypasses all maps. Virtual platform accounts are deliberately excluded from bank-receipt defaults and reconciliation.

---

## Public / guest (no staff password)

Check-in, food menu/order/status/bills, `/api/site`, `/api/media`, `/api/settings`, `/api/validate-id`, review token page, Aiosell webhook (provider auth, not staff password). Public identity validation is same-origin and rate-limited; it does not grant an authorization bypass, and `/api/checkin` verifies the short-lived signed proof before skipping duplicate OCR.

Kitchen is staff-passworded but not full admin RBAC. Its `updateStatusBulk` action only permits the forward stage transitions placed → preparing, preparing → ready, and ready → served; it skips orders that have moved out of the requested stage so stale screens cannot move them backward or across stages. Auto-print status, station control, ticket claim/completion, recovery, and handoff actions require `canManageKitchenAutoPrint` server-side; admin bypasses and manager/staff require the explicit key.

## Revenue write-offs

Food-order action `writeOffRevenue` and booking action `writeOffStayRevenue` are **admin-only**; there is deliberately no manager/staff permission key. The server validates positive net-unpaid amount, reason, optional note, and a safe idempotency key before appending the immutable ledger record. It cannot create a payment, refund, discount, receipt, or expense.
# Internal native hold milestone (17 September 2026)

Accepted-quote persistence/recovery verifies original hold ownership and rejects Pi. It adds no route, active permission or compatibility alias; internal acceptance is opt-in. SQL protects immutable evidence, but that does not authorize payment/booking fulfilment. See [accepted-quote workflow](native-accepted-quotes.md).

Internal quote/refund calculators add no permission or endpoint. Checked-in/out cancellation calculations are rejected for staff-workflow handling; this is a lifecycle guard, not a substitute for authorization. Future refund APIs still require explicit money-action permission maps and atomic claims. See [scope](native-booking-quotes-and-refunds.md).

Read-only recovery now requires the original UUID request key and matching owner-token hash in the storage query; missing requests/wrong owners return the same 404. Hold-aware advisory selection remains internal and opt-in. Both reject Pi before storage access; neither adds a route or bypasses existing staff authorization. No public guest capability is enabled. Storage failures are sanitized.

The [physical inventory hold primitive](native-inventory-hold-foundation.md) adds no page, public/admin API action or permission key. Creation is Cloudflare-only and default-disabled via `GOKO_NATIVE_HOLD_INTERNAL_ENABLED`; recovery/release require the original hashed owner token. No guest authorization, payment permission or production checkout is implemented by this primitive. Existing permission aliases and page gates are unchanged. Public exposure requires the remaining pool/quota, fulfilment, abuse-protection and Pi ownership release gates first.

**Quick Sell:** the anonymous counter-sale shortcut requires both `canPlaceOrders` and `canMarkPaid`; the server enforces the payment capability even though it reuses `placeOrderForGuest`.
# Public guest booking verification

An unpaid website reservation is read-only for every staff role: it is excluded from Unassigned, and `assignBeds` returns a conflict even when the caller otherwise has `canAddBooking`. This also covers a pending checkout whose inventory hold has expired but has not yet been lazily cancelled.

Real-rate preview uses the same public read-only availability API as `/book`, not administrator routes or credentials. No mutation permission, cross-origin proxy or database provisioning is added. Preview lookup/email and payment remain blocked.

`/api/guest-booking/availability` is read-only public advisory data; no PMS guest/physical allocation details are serialized. `/api/guest-booking/lookup` is cloud-only, low-trust reference + last-name confirmation lookup, not admin-session or RBAC access: it returns only reference, dates, and room type, never a token or mutation authority. It is same-origin and IP-limited. Checkout/verify/cancel/status are token-gated guest routes (not admin RBAC); they require readiness and env gates. Administrator keys and compatibility aliases are unchanged. Activation and edge abuse controls: [guest-booking-ui.md](guest-booking-ui.md).


Automatic printer ownership details are available in Food Orders and Kitchen. Users with auto-print access can inspect the account, device, printer and status. Stopping requires the owning account on its station or an admin. Only admins approve handoffs. The API checks the observed lease to reject stale stop requests. Stopping invalidates pending handoffs and prevents new claims. The current ticket can finish, including after a replacement station activates. While a job is printing, its error_message field stores the claiming device marker, which is replaced by the final result. Re-enabling prints only new orders.

### Kitchen printer recovery

`canManageKitchenAutoPrint` gates station status, enable/disable, renew/pause, recovery, disconnect reporting, automatic claims, review claims and diagnostics-related actions. Admin bypass remains in effect. Server actions validate the authenticated account, active session, device and lease/attempt generation; client device IDs are not authorization. A station owner can stop its own station; only admins can stop another station or approve a handoff. Review printing is an explicit claimed attempt and never an automatic retry of uncertain paper output.
