# Admin regression matrix

**Git-safe.**

This is the maintainer map for expanding Admin regression coverage. The surface contract test catches missing inventory/auth/docs wiring, and `admin-route-smoke.test.ts` automatically exercises every discovered POST route/action through the authentication boundary. Domain suites below hold the behavior assertions. Every new Admin page, API action, permission, or workflow must add a focused success/validation/failure test to the closest domain suite in the same change.

| Admin surface | Main API/domain | Existing coverage | Required regression cases when changed |
|---|---|---|---|
| Dashboard, Records, Beds, Timeline | `checkins`, attendance, tasks | `booking-dashboard`, `walkin-booking-resolution`, `tasks-api`, `tasks-upload-api`, `admin-upload-api`, `rbac`, `bed-checkin-wire-format`, `beds-timeline-rbac`, `food-tab-*`, `cpu-bookings-rates` (dual occupancy), `inventory-availability` (no `triggerInventoryPush` in checkins) | page access, role matrix (`canViewTimeline`/`canAssignBed`/`canCheckout`/`canMarkClean`), bed wire id@10/checkinId@11 vs unassigned layout, calendar checkIn ≠ physical occupy, unassign/checkout skip food-tab gate, Drive upload OR `canAddCheckin`/`canEditRecords`, task upload assignee vs manage, date/identity boundaries, mutation audit, failure/retry |
| Bookings | `bookings`, booking payments/settings | `booking-scenarios`, `booking-payment-journal`, `booking-message-templates`, `cpu-bookings-rates`, `bookings-api-rbac`, `rbac` | create/edit/cancel/check-in/out, dual occupancy (calendar vs beds), view vs add vs delete, OTA collect AND view, rollback `admin_only`, env-manager cancel compat, payment/refund, stale revision, duplicate/idempotency, audit |
| Inventory | `inventory`, Aiosell sync | `inventory-grid`, `inventory-availability`, `inventory-api-rbac`, `rate-autopush`, channel workflow suites | range edges, bulk mutation, sync acceptance/failure, retry, `canManageInventory` raw-key gate (no aliases), role access |
| Food Orders | `food-orders`, food menu/settings | `food-tab-api-workflows`, `food-payment-allocation`, `food-payment-balance`, `food-walkin-identity`, `bill-share`, `food-order-editing-migration`, `food-market-pricing-admin`, `food-discount-handlers`, `food-bill-api`, `food-payment-d1.integration`, `food-order-items-chunk`, `food-combined-bill-bind`, `food-combined-bill-post`, kitchen suites | place/edit/void/discount/pay/revert, chunk mid-fail + heal/abandon incomplete orphans, Combined Bill POST (checkin/order/dual/overlap/pending price/phone backfill/26+26), apply/remove discount RBAC + paid skip, one-save batched edits, idempotent retries, preserve gross collection through additions/removals, exact audited refunds, stale payment-status recovery, normalized walk-in name+phone separation across summary/history/accounts/Combined Bill, ambiguous public bill selection without pre-selection order disclosure, scoped/legacy bill links, all unpaid hostel/walk-in Combined Bill options, partial vs full payment, oldest-first bill allocation, bank account selection, kitchen status, audit, role access |
| Expenditure and Accounts | `expenses`, `account-settings`, `platform-settlements` | `reconciliation-*`, `income-enhancements`, `account-categories`, `expenses-api-rbac`, `account-settings-rbac`, `platform-settlements-rbac`, `platform-receivables`, `platform-settlement-allocate-chunk`, `platform-settlement-website-allocate` | CRUD, validation, account scope, view/add/delete expense keys, `getAccountActivity` AND of accounts+expenses, income vs expense gates, undo reconcile `admin_only`, settle vs adjust vs view accounts keys, website allocate Pi 400, reconciliation CAS 409 / scoped Cash vs online, cash journal after reconcile, OTA allocate 1–100 chunk + fail-closed without `batch`, website allocate ≥13/`>100`/mixed/duplicate, duplicate submission, audit, role access |
| Splits | `splits` | `splits`, `splits-wiring`, `splits-api-rbac`, `rbac` | group/member/expense/settlement lifecycle, balance math, delete guards, Pi 403, view vs manage vs expense-only, house-member rename/deactivate guards, role access |
| Reviews | `reviews` | `review-whatsapp-api`, `reviews-admin-rbac`, WhatsApp suites | list/send/edit/reset, invalid phone, settings key strip, entry `canViewReviews`, dedicated send/edit/settings keys (view alone cannot mutate), role access |
| Management: Menu/Food/Bill settings | `food` | `food-bill-api`, `food-menu-settings-rbac`, `menu-deletion`, food/menu suites | CRUD, availability toggle vs delete, settings vs items vs categories vs inventory separation, upload/branding, validation, role access |
| Management: CMS/Quick Links/QR | `website`, `quick-links`, `qr-history` | `website-cms-api`, `site-cms`, `qr-history-api` | auth/RBAC, CRUD, upload validation, public rendering, safe deletion, QR staff save/delete with `canUseQRGenerator` |
| Management: Channel/Booking/Razorpay | channel-manager, booking-settings/payments | Aiosell, `booking-settings-api`, `channel-manager-rbac`, and native payment suites | Channel Manager admin-only (except `getSyncLogs` + `canViewLogs`), booking-settings Pi 403 + stale `BOOKING_SETTINGS_CONFLICT` 409, provider failure, retry/idempotency, audit |
| Management: Users/Audit/Logs/Health/Backup/Attendance/Tasks | checkins, attendance, tasks, import, bulk-import, analytics | `rbac`, `management-users-rbac`, `management-ops-rbac`, `attendance-api-workflows`, `tasks-api`, `tasks-upload-api`, `import-api-rbac`, `bulk-import-accounts-auth`, `analytics-api-rbac`, audit/log suites | Users `admin_only` create/delete (+ task reassign 409), attendance manage vs audit, health/backup/audit-retention `admin_only`, check-in import `canAddCheckin`, bulk-import accounts admin-only, Analytics staff key vs manager-role bypass, ownership, destructive confirmation, retention, failure states |

## Minimum test shape for a new action

At minimum, cover the successful operation, unauthenticated `401`, unauthorized role/permission `403`, invalid input `400`/`422`, duplicate or replay behavior for non-idempotent mutations, and the representative database/provider failure. For destructive or financial actions also assert the audit/event record and that a failed request does not partially mutate data. Add a Playwright journey only when the behavior crosses pages or depends on responsive/user-visible navigation.
## Account bulk imports

| Path | Expected result |
|---|---|
| Expense and income templates, desktop and mobile | Admin downloads the matching XLSX. Staff and managers with settings access see the restriction. |
| Both templates and multipart uploads | Missing session returns 401. Non-admin returns 403 even with legacy or create permissions. No category reads, workbook processing or ledger writes on denial. |
| Admin retry | Empty or template-only upload returns 400. Retry with valid data reaches existing row handling. No external provider or schema change. |

## Spreadsheet compatibility and limits

| Path | Required outcome |
|---|---|
| Historical check-ins, expenses and income | Download and refill the template, upload, verify values and duplicate skips. Keep the legacy check-in name column, split names, phone text, Excel dates and currency precision. |
| Authorization | Check-in requires canAddCheckin and financial imports require admin. Denied requests never read spreadsheets or change records. |
| Structural rejection | Empty, corrupt, unsupported, oversized, over-limit or missing-header files fail before writes. A corrected upload can be retried. |
| Mixed rows | Preserve partial success and per-row errors. Check foreign passport and visa requirements and failed inserts. |
| Mobile and desktop | Verify template downloads, multipart uploads, rejection feedback and retry results with mocked APIs. Exercise the Worker with local fixtures only. |

## Server Sync tab

| Path | Expected |
|---|---|
| Direct link, reload, mobile and desktop | Admin can see status and 15 synthetic conflicts from the API's serialized snapshots. No sync or resolution on load. |
| Incomplete, nested, missing or invalid snapshot | Keep the tab usable, hide sensitive fields and block ambiguous resolution. |
| Failed status or conflict read | No fictional server values or false all-clear. Retry from the tab. |
| Permissions and actions | Non-admin cannot open the tab. Explicit choices use the sync engine's resolution names, and failed actions leave the conflict visible. |

## Zod 4 validation compatibility

| Workflow | Regression checks |
|---|---|
| Booking settings | Accept 100 holidays, reject 101 before validating individual entries. Keep defaults on missing settings. |
| Booking and bill payments | Preserve historical hexadecimal GUIDs, reject malformed IDs and client totals. Reject oversized order lists before storage or payment calls. |
| Razorpay callbacks | Accept string-keyed entities and notes or empty notes arrays. Exercise retries, signature failures and duplicate settlement with the local D1 provider mock. |
| Self check-in | Preserve required platform and ID messages and passport and visa requirements on desktop and mobile. |
