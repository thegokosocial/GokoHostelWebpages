# Pages and admin UI

Combined Bill is one merged shared card with a single total/QR and a WhatsApp action for every selected guest; Download PDF uses the same layout.

Numeric form controls keep an empty string while staff or guests are editing, so Backspace can fully clear the current value. Components convert the draft to the field's existing zero/default behavior only for calculations or save requests; positive-minimum fields remain invalid while empty.

Accounts separates Bills Payable creation (`tab=payableBills`, New Additions, `canAddExpense`) from Unpaid Bills records (`tab=unpaidBills`, Reports & Charts beside Expense Records, `canViewExpenses`). Records use searchable detailed cards, Show paid, overdue indicators, and newest-first combined notes/payments/total-adjustment history at the end of each card/dialog. Notes are text-only; creation keeps original invoices, and editing exposes invoice uploads only within Make payment. Payment/note/total/delete actions retain their existing action permissions.

Staff booking templates, review requests, and Admin Food Bills use [staff WhatsApp messaging](whatsapp-messaging.md). Each user selects Ask every time, Business, or regular/default WhatsApp in Management → My Preferences on that device. Android retains explicit links for both apps and a recoverable draft even when an automatic attempt fails. Review counters count preparation attempts, not launches. Public/guest WhatsApp links retain existing behavior.

Records and Management → Dorms read both age limits and DOB visibility in one request. Records skips this admin-only request for other roles and retains the previous defaults (18–40, DOB hidden). Settings writes are unchanged.

My Preferences → Operations includes “Enquiry delivery needs review”. Only admin recipients receive this event. Operators inspect affected jobs through the restricted recovery command.

The admin header notification-settings dialog supports enable/current-device test/disable with busy states and recoverable errors. Management → My Preferences shows the categories granted to that user and provides whole-category and individual event controls for the current browser/PWA. Test success reports push-service acceptance; users confirm display on their device. See [Push notifications](push-notifications.md) for recipient filtering, mobile rendering, and Chrome-owned notices.

User-initiated async writes and submissions may use the shared `ActionProgressProvider` (`src/components/ui/ActionProgressProvider.tsx`). It is local to the current browser tab, single-flights conflicting actions (`runAction` returns `undefined` while one is active), shows a centered labelled spinner only after ~180ms (`z-[110]`, above pay/discount modals at `z-[60]`–`z-[80]`), uses safe-area padding and `touch-none` on the scrim for mobile, and does not cover background polling or passive reads. Existing inline busy/button text remains for row- or form-specific context.

Surfaces that use it today: kitchen Active Orders mutations; guest `FoodCart` place; admin password change; Admin Food Orders Place Order / Save changes / pay / discount / cancel / Combined Bill pay-discount; Accounts platform payout record/allocate/fee refresh-save; Inventory Bulk Update + PMS retry; Menu category bulk availability toggle. D1 bind chunking stays server-side inside one request — the overlay is UX only, not per-chunk progress.

**Git-safe.** Routes a human hits, then the React files behind `/admin`. APIs: [api-map.md](api-map.md). Nav permissions: [auth-rbac.md](auth-rbac.md).

---

## Public marketing (`src/app/(marketing)/`)

All `dynamic = "force-static"`. Wrapped in SiteShell + GTM. Sitemap lists these only. Video-hero page titles use the shared `goko-hero-title` class (`PageRibbon` + homepage `HomeHeroPremium`): warm gold (`--brand-gold`) with a dark shadow for contrast over green foliage footage; titles and subtitles sit in the shared `goko-hero-copy` contrast surface so CMS-selected bright frames or embedded video text cannot obscure the primary action.

| Path | Content source | Hero video (typical) |
|------|----------------|----------------------|
| `/` | `src/content/home.ts` | CMS `pageKey=home` (seed A) |
| `/stay` | CMS stay + rooms gallery | CMS `pageKey=stay` (seed B) |
| `/story` | `story.ts` | CMS `pageKey=story` (seed A) |
| `/events` | D1 CMS + seed; `EventsPageLive` | CMS `pageKey=events` (seed A); still = `ribbonImage` |
| `/community-area` | D1 CMS + seed; `CommunityPageLive` | CMS `pageKey=community` (seed B) |
| `/how-to-reach` | content | CMS `pageKey=how-to-reach` (seed B) |
| `/things-to-do` | content | CMS `pageKey=things-to-do` (seed A) |
| `/faqs` | content | CMS `pageKey=faqs` (seed B) |
| `/reviews` | content | CMS `pageKey=reviews` (seed A) |
| `/booking-enquiry` | Public WhatsApp or email. Email retries reuse a submission key. HTTP 202 shows confirmation pending, 200 confirms sending. | CMS `pageKey=booking-enquiry` (seed A) |
| `/book` (+ `/book/preview`, Find my booking tab) | `BookingHeroPanel` in `PageRibbon` | CMS `pageKey=book` (seed A) |
| `/booking/[reference]` | confirmation / manage | CMS `pageKey=booking-confirmation` (seed A) |
| `/self-checkin` | form | CMS `pageKey=self-checkin` (seed A) |

Hero clips are assigned in Management → Website → **Hero Videos** (`GET /api/site?page=heroes`). `/quick-links` has no hero ribbon.
The poster renders immediately. CMS-backed heroes wait for the page assignment and viewport before downloading a video. A missing assignment, failed request or three-second timeout selects the bundled fallback. Reduced motion keeps the still image.

`robots.ts` **disallows:** `/self-checkin`, `/admin`, `/api/`, `/food-order`, `/kitchen`, `/my-bills`, `/review/`.

Book now: `BookingGateProvider` (`src/content/bookingGate.ts`) → fresh sanitized `/api/booking/config` → `/api/booking/destination` → saved `channel_config.bookingEngineUrl`. Blank/invalid/unavailable configuration uses Booking Enquiry; external links use their provider checkout. On `/book`, a failed availability request is announced inline and offers Retry availability for the same dates or a labelled WhatsApp handoff with those dates; it does not change the checkout, payment, or booking-lookup path. See [Website booking foundation](flows-website-booking.md).

Booking Enquiry keeps its existing payload and delivery paths. On mobile, each visible validation error is programmatically connected to its field, and a blocked WhatsApp pop-up provides an inline email retry path instead of a misleading success message.

Self Check-in strictly blocks QR photos, generic/unreadable uploads, and other non-ID documents, asking the guest for a valid ID before completion. Only a real validation-provider outage can proceed for staff review; valid browser verification is reused through a short-lived server-signed proof rather than trusting a browser flag. Its mobile entry step identifies the phone input and its error state to assistive technology, while the main form gives guests a concise step context and the submit state announces progress.

Food order status keeps the existing 10-second, visibility-aware polling rule and phone requirement. It now uses an order-shaped mobile loading state and gives a recoverable status fetch failure a direct retry alongside the safe return to ordering.

My Bills continues to use the existing phone/token access model and payment visibility rules. The phone lookup is now explicitly labelled for mobile/assistive technology and connects validation errors to the input without exposing bill details earlier.

Kitchen login continues to use its own session scope. The password form now exposes password-manager semantics, an accessible error region, and a concise trusted-device explanation without changing cookie or credential behavior.

Kitchen and Admin Food Orders → Active Orders show the Bluetooth automatic kitchen-ticket control only to users with `canManageKitchenAutoPrint` (admin bypass). Enabling requires a connected printer, only one hosted browser station can print, and a second device must request a manager/admin-approved handoff. A printer failure pauses auto-print and marks an ambiguous ticket for manual review rather than silently reprinting it. Reception can switch to Dashboard or any admin section after enabling. Keep the signed-in tab open and the device awake. A refresh restores the station and shows a reconnecting state while the previously granted device is recovered; supported browsers use the granted-device list and printer name to reconnect automatically, with bounded retries for transient Android pairing. If the browser no longer exposes the permission, use Reconnect in Active Orders to choose the printer again.

Review links retain token validation, already-rated handling, and Google redirect behavior. Rating and improvement controls now expose their selected state and purpose to keyboard and screen-reader users; loading and failure states are announced inline.

How to Reach keeps the existing contact data and legacy-contact caution. Phone actions are now labelled with their destination and meet the mobile touch-target baseline.

Quick Links keeps all current QR destinations. Its loading, empty, and failed CMS states now communicate their state inline; the failed state can retry without leaving the page.

Events and Community keep build-time seed content visible when their optional live CMS refresh fails. Each now explains that fallback and lets the visitor retry the refresh without hiding valid saved content.

Admin navigation, URL-backed section selection, page gates, and action permissions remain unchanged. Deferred section loading and login failures now announce their state to assistive technology; the existing mobile section drawer remains the primary phone navigation pattern.

The admin phone navigation now meets the 44px touch-target baseline and identifies the current section programmatically. Change-password feedback is announced inline; no credential or session behavior changes.

Admin Reviews keeps the same URL-backed tabs and review permissions. Its tab chooser now exposes selected state and touch-safe targets, while lazy sub-sections announce loading.

Shared public error and not-found recovery actions meet the mobile touch-target baseline while retaining their existing reset and home navigation behavior.

Accounts, Food Orders, and Sales Channels now announce deferred/loading states. Their existing action permissions, operational controls, and data flows are unchanged.

Beds now gives operational actions 44px touch targets and announces an in-place update. Inventory announces its initial data-loading state; occupancy, availability, and update semantics remain unchanged.

The Booking dashboard now announces all-bookings loading and uses touch-safe mobile day-view booking rows. Calendar, booking-detail, permissions, and mutation behavior remain unchanged.

The shared AdminLoading skeleton now announces its supplied state for all consumers, including Timeline and Records. Timeline popover actions now meet the mobile touch-target baseline; its assignment and checkout behavior is unchanged.

Booking confirmation preserves magic-link removal, device session storage, status fetching, and cancellation behavior. It now uses a confirmation-shaped mobile loading state and provides a retry or Find my booking recovery path when access cannot be restored on the device.

Stay uses native room-detail triggers and a phone-first bottom-sheet detail view, with a full-width booking action. Its static room content remains visible during a failed optional CMS refresh, which can be retried in place.

Reviews retains the existing public review data and outbound destinations. The page now uses clearer guest-story language, semantic review attribution, and explicit new-tab destinations for external review actions.

---

## Guest / staff ops pages

| Path | Role | Auth |
|------|------|------|
| `/self-checkin` | ID check-in over hero video with frosted glass form shells; foreign nationality is passport-only; mobile Form C flow has touch-safe country pickers, a reachable submit action, and inline submission errors. Foreign submissions create a recoverable Form C draft for Records review. | none |
| `/food-order` | Menu + cart; a menu-shaped loading state and retryable menu failure sit before phone lookup; category rail + dish pane; diet All/Veg/Non-veg; global dish search (Add lands on hit category); floating View Cart with safe-area; checkout shows hostel name+dorm or locked walk-in name when known | phone in localStorage; session in `sessionStorage.gokoFoodSession`; Logout clears both |
| `/food-order/status` | Poll ~10s | phone |
| `/my-bills` | Food bills | phone; one combined Open tab + Paid card (no per-order IDs); shared `GuestFoodBillCard`; back → `/food-order` (`router.push`, keeps guest session) |
| `/kitchen` | Queue, thermal print | `sessionStorage.kitchen_pw` |
| `/review/[token]` | Rating funnel | token |
| `/admin` | PMS SPA | direct username/password form creates an HttpOnly session; authenticated API calls use that session (legacy password fields remain only for compatibility); phone/tablet section navigation is a full-viewport scroll-contained modal drawer with a blurred glass surface (overrides Sheet `w-3/4` / `sm:max-w-sm` via `data-[side=right]:w-screen` + `data-[side=right]:(sm:)max-w-none`; X, section choice, or blank drawer area closes it — Sheet closes after `section` URL commits so Base UI focus-restore cannot cancel `router.push`); Management tab dropdown options layer above their dismiss surface but remain below global navigation; long task, attendance, and payroll dialogs scroll within the viewport; public order-history sheets use dynamic viewport sizing |

---

## Admin top nav (`src/lib/adminNav.ts`)

Lazy-loaded in `src/app/admin/page.tsx`. Query `?section=` / `?tab=` via `useTabWithHistory`.

| `section` | Component | API | Perm (non-admin) |
|-----------|-----------|-----|------------------|
| `dashboard` | `AdminDashboard` | checkins `getDashboard`; the check-in progress card shows guests checked in / expected, summing valid party sizes for today&apos;s active or checked-out check-in records and eligible bookings; unbooked walk-ins remain in today&apos;s check-in list; Bookings today remains a reservation count; today&apos;s check-in guest names open the matching Records detail dialog for users with `canViewRecords`; checkout rows show separate room/food status and use active bed-booking assignments, booking references, then unique phone/name matches for room status; an unpaid-stay card opens its booking for users with `canViewBookings`, including stays outside the active Bookings range; **Mark Paid** remains a separate action; check-ins, checkouts, unpaid stays, and bookings use bounded scrollable lists; `My Tasks` is filtered to the logged-in user and appears at the bottom immediately before the admin-only Image API validation switch | `canViewDashboard` |
| `bookings` | `booking-dashboard/` | `/api/admin/bookings`; nightly summaries show online, walk-in, blocked, and held-for-unassigned-OTA units; grey held capacity exists only for unassigned OTA/channel-manager rooms, not assigned or manual stays. Calendar bars show physical assigned-bed occupancy; an early checkout therefore shortens the bar while Booking Detail shows scheduled dates plus actual bed stay. The admin-only **Undo check-out** recovery is available only for `checked_out` stays and restores released bed-nights only when still free. The page owns vertical scrolling while calendar/table content owns horizontal scrolling, and the fixed Dorms/Beds column layers above scrolled date content; compact **Upcoming** 15/30/60 and **Past 60 Days** presets use inclusive visible dates (default Upcoming 15; upcoming includes yesterday), with Custom applied immediately from its date inputs | `canViewBookings` |
| `beds` | `AdminBeds` | checkins beds; current-month guests without a physical bed can be selected individually or with Select eligible, then checked out in bulk only after a strict server-side past-checkout-date and clear room/food-balance check. Food debt is the same net collectible balance shown in Food Orders (total less collected payments, plus refunds, less write-offs). | `canViewBeds` |
| `timeline` | `AdminTimeline` | checkins `getBeds`; preset day counts plus Custom use an inclusive Start/End range, with Custom applied immediately; the Timeline grid uses an internal scrollport with a sticky date header and sticky Bed column, matching Inventory; status cells use stronger soft fills for quick scanning; free-bed assignment popovers include a client-side guest name/phone search across all unassigned check-ins (the default unfiltered list remains limited to five guests), then show the Booking-style stay-date picker and computed night count so staff can correct the guest-entered stay before assignment; checked-in guests can be moved immediately to any available bed through drag/drop or the keyboard-accessible Move guest action, using the existing guarded `changeBed` operation | `canViewTimeline` |
| `inventory` | `InventoryRatePlan` | `/api/admin/inventory`; 15d/30d/60d plus Custom use an inclusive visible date range (default 15d), and the grid requests exactly the selected inclusive start/end dates. On phones, the sticky Dorm / Rate Plan column is 104px and dorm/rate-plan labels clamp to two lines; from `sm`, it remains 160px with single-line truncation. The read-only row below Available sums OTA, walk-in and blocked units across dorms for each date. Overrides affect the split. Blocked units are excluded from Available and unassigned OTA holds count under Booked / Held. Availability cells are `OTA / walk-in / blocked`; these are sales pools, not Cloud/Pi network status. Successful Aiosell pushes clear matching dirty rows in bounded batches. An inbound OTA booking with no sellable mapped online bed records an `OTA Inventory Reconciliation Warning` and sends an Operations alert before staff assigns an offline bed. | `canManageInventory` |
| `records` | `AdminRecords` | checkins list/add/…; selecting a table row, guest name, or phone card opens an accessible details dialog with stay, review, document, booking, and only the viewer&apos;s permitted actions. Unresolved Underage/Overage, DOB mismatch, name, and document reasons use the same labels in the table, cards, and detail dialog; age alerts require a valid ID-extracted DOB, and a DOB mismatch requires two valid, different DOBs. Editing also stays in a dialog; document links still open directly in a new tab. Delete confirmation shows linked food orders, then preserves their history and bed rows; foreign add/past records prompt for passport + visa uploads; active Walk-in/Offline check-ins with `canAddBooking` show Create/Link/Dismiss when `booking_resolution` is pending (including auto-matched); list heals stuck `created`/`linked` rows when no live booking remains; `canDeleteBooking` can hard-delete a Records-linked manual walk-in/offline booking via the same `hardDeleteRecordsWalkinBooking` action as Bookings (calendar-X icon; keeps the check-in); check-in delete uses a separate trash icon (`canDeleteRecords`); Form C review/submission is desktop-only and credentials have a password visibility toggle; current/previous month quick filters and custom arrival-date range selection; the page owns vertical scrolling while the table owns horizontal scrolling and headings remain aligned | `canViewRecords` |
| `foodOrders` | `AdminFoodOrders` | `/api/admin/food-orders` + kitchen (including per-stage bulk advance controls). Order Summary group cards show age from earliest order via `formatTimeSince` (`Nm` / `Xh Ym` under 24h; `Nd` / `Nd Xh` at ≥24h, no minutes). The summary search filters loaded guest groups by guest name, phone, room/table, or order number and works with the All / Goko Guest / Walk-in filters; unmatched searches show an explicit empty state. Order Summary drawer: Print / Bill / Order More; Order More opens Place Order with a compact selected-guest row locked until place success / Change guest / Add New / leave Place tab (survives async `?tab=` remounts); Change guest restores the full selector. Incomplete creates (`total > 0`, zero line items) show `INCOMPLETE_FOOD_ORDER_BANNER` and stay cancellable when unpaid. Walk-ins are grouped by normalized phone + guest name (not phone alone), hostel tabs by `checkinId`, and cafe tables by **table + session** (`table_Table N|sessionDigits` in `guestPhone`); cards show `Table N · Name` and never surface the raw session digits. Occupied + Order More continue an unreleased session (paid or unpaid); **Release Table** (footer, after pay) marks `guestPhone` as `r:session` and frees the table. Bill = in-drawer `GuestFoodBillCard` + Pay/Discount/WhatsApp (`createBillShareLink`); open Razorpay bill QR does **not** lock Save/edits (retired automatically on mutate; remints via `remintKey` / ensure while Bill stays open). Bill drawer has **no** Retire/Reconcile chrome — those stay on Management → Razorpay payments → Food; walk-in share links are identity-scoped, and ambiguous public phone lookup requires choosing a name before order data loads. Payment correction/revert and item editing are available from the order view, not inside Bill. **Set price** saves the final price immediately, retires an open dynamic QR first, and reloads the order; it is not a staged edit. The Bill view lists each order’s item names and quantities and excludes fully paid lines. Order Summary shows Unpaid and partially paid groups by default. **1W**, **2W** and **Custom** set the order dates for **Fetch Paid Orders**. **Hide Paid Orders** clears results. Mixed-group Bills include only unpaid order items; fully paid groups remain clickable (Bill/Print; cafe Order More until Release). All unpaid selectors and totals derive from net due, so stale payment-status rows remain visible. Each drawer order shows a green Paid, orange Partial or red Unpaid badge beside its workflow status, except orders with an active pending special-price line show no payment badge until the price is set. Payment History reads its selected date range without loading line items or modification badges. An empty or unreachable Kitchen does not imply Served; only the kitchen workflow can advance an order to Served. A responsive grid of blank cards shows where orders will appear while the selected lists load. Each card list becomes usable as it arrives, above any remaining placeholders. Refresh keeps existing open cards visible and flags stale results after failure. Each failed list, approval check or paid-history setting has its own retry. **Retry paid orders** retries optional paid pages independently. During drawer loading or failure the summary total stays visible and order actions stay unavailable. **Retry details** rechecks changed groups. In **Edit payment method**, **Save method** keeps the collection recorded and **Revert to Pending** reopens the balance. | `canViewFoodOrders` |
| `expenditure` | `AdminExpenditure` | `/api/admin/expenses`; New Additions includes Bills Payable creation, while Reports & Charts includes Unpaid Bills records. Detailed cards/dialogs show total, paid, remaining and combined activity history. Original invoices are uploaded at creation; further invoice uploads belong to payments. Add Expense and payable uploads accept up to five JPEG, PNG, WebP, or PDF files (10 MB each). Total increases take a new total and reason. Internal Transfer writes matching debit/credit records and is excluded from Analytics. Admin-only, Cloudflare-only Recurring Expenses supports schedules, drafts and rule editing. | `canViewAccounts` |
| `splits` | `AdminSplits` | `/api/admin/splits` | `canViewSplits` — **omitted on Pi** |
| `reviews` | `AdminReviews` | `/api/admin/reviews`; Ask Review opens shared templates before WhatsApp. Feedback uses the internal review funnel; direct Google uses the configured Google URL only. | `canViewReviews` |
| `management` | `AdminManagement` | mixed | `canViewManagement` |

`AdminBookings.tsx` is leftover Gmail-list UI. Live Bookings is the calendar dashboard.

Accounts reconciliation is additionally action-scoped: `canReconcileCash` controls the canonical Cash card, `canReconcileOnline` controls every configured online-account card, and either permission shows the Reconcile tab. Each card saves independently; undo is Admin-only.

Accounts includes Platform Receivables under `canViewAccounts`, with OTA deductions, direct website Razorpay payments, booking details, and multi-entry payout allocation. Its client-side platform dropdown and inclusive check-in date range filter the already-loaded rows; changing filters clears hidden selections while retaining visible ones. Mobile receivable cards toggle from any non-interactive area and use a green selected state. The selected summary totals every displayed money category and entered allocation amount; unknown Razorpay fee/net values remain visibly Pending instead of being treated as zero. Recording/allocating a payout and refreshing Razorpay gateway fees require `canSettlePlatformPayments`; manual OTA adjustments and manual website fee/tax entry (null fields only) require `canAdjustPlatformReceivables`. There is no UI control for `recognizeMissing` (ops/API only). Website and OTA row checkboxes share settlement compatibility: website rows are selectable when no payout is chosen or the chosen payout is `razorpay-website`. Website fee cells stay Pending until Razorpay evidence or a null-only manual save fills both fee and tax; provider refresh overwrites manual when Razorpay returns values. Account Activity requires both `canViewAccounts` and `canViewExpenses`, includes all account history with date filters, pagination, and the entry creator, and masks account numbers. Combined food payments appear once per payment save with the first order plus the remaining count (Order Summary / Combined Bill / Dashboard multi-order Pay share one `operation_id`; separate per-order Mark Paid saves stay separate). Cash activity includes manual income/expenses, prospective ordinary food/room cash, and dated OTA cash; refunds remain separate and bookkeeping corrections are netted into the original displayed operation.

Expense and Income Records use inclusive start/end accounting-date filters (default: first of previous month through today), with compact date controls and record cards on phones. Expense Records marks every Cloudflare recurring-origin expense with a **Recurring** badge in both table and card views; Pi records remain unmarked because recurring schedules are Cloudflare-only. Expense details show account, method, and vendor; full edits remain subject to split and reconciliation guards. Platform Receivables and Account Activity switch to stacked entries on narrow screens while retaining wide tables on desktop.

Accounts expense records, Food Revenue guest breakdowns, and Room Revenue stay breakdowns scroll horizontally within their tables on narrow screens. Their column headers stay with the table instead of covering rows during vertical page scrolling.

Account Settings shows **Require daily reconciliation** for real accounts (on by default). Accounts marked off do not appear in the Reconcile cards or online-account count, and do not make the daily dashboard/reconciliation reminder pending.

On phones and tablets, Accounts navigation is a Management-style grouped picker: **New Additions**, **Reports & Charts**, **Reconcile**, and **Account Activity**. Empty groups remain hidden when their destinations are not authorized. Account Activity defaults to **All activity** across Cash, real, and virtual accounts; every row identifies its account, while the masked balance/checkpoint card appears only for Cash or a selected account.

#### Menu toolbar regression paths

| Path | Expected result |
| --- | --- |
| Phone, tablet and laptop with a category selected | Search stays usable, actions wrap and only the wide table scrolls horizontally. |
| Tap the search icon and type | Focus moves to live search. English, Kannada and category names match inside the current category. |
| No matches, then clear | Show an empty message, then restore the selected category. Filtering is local to the loaded menu and sends no writes. |
| View only | Search remains usable. Add and bulk controls require their existing action permissions. |

Bulk availability applies to the entire selected category even during search.

Menu deletion removes items/categories from active admin and guest-menu lists using existing soft-deletion fields. Category deletion archives its children too. Historical food-order references and menu photos are retained; no order history is deleted.

---

## Management tabs (`AdminManagement.tsx`)

Bulk availability saves its local override and mapped dirty retry rows before calling PMS. The modal stays in progress until Aiosell accepts the push, then shows the successful PMS confirmation; a failed or timed-out push leaves the local change saved and exposes a Retry PMS sync action. The Worker’s protected five-minute retry remains a server-side safety net for dirty inventory rows.

Most `adminOnly: true`. Management → My Preferences is the self-service exception available to every authenticated user; users without existing Management access see only that tab, while existing manager compatibility and all tab-specific gates remain unchanged. On phone view, the section selector opens a dimmed backdrop (`fixed inset-0 bg-black/40`) with grouped icon tiles (People & ops, Food, Money & booking, Content, Insights, System) in a scroll-bounded panel under the trigger (`#management-mobile-nav` listbox; tiles are `role="option"`, not `button`); empty groups are omitted. While open, the selector wrapper uses `z-[26]` so the menu sits above page sticky chrome (including Analytics date controls) but remains below the global admin nav (`z-30`) and hamburger Sheet (`z-50`). Long To Do task forms/details and attendance date-range dialogs are bounded to the dynamic viewport and scroll internally. Active To Do tasks open for managers in one combined editor with status, notes journal, shopping list (when type is shopping), files, and lifecycle actions; Save, Cancel, and Close return directly to the queue. View-only and archived-task details remain read-only aside from collaborator note/shopping toggles. Management dropdown options remain clickable above their local dismiss layer. Audit and Logs are separately grantable view tabs; To Do is visible with `canViewTasks` or `canManageTasks`. Website hidden when `NEXT_PUBLIC_GOKO_RUNTIME === "pi"`. Analytics Demand / House / Money KPI strips use a compact `grid-cols-2` tile layout on phone (4-col from `lg`) with no horizontal snap-scroll.

Existing section selectors within Management use a shared wrapping style based on Account Settings; their page-specific state, route IDs, permission gates, and selection side effects remain unchanged. Food Settings groups the existing Menu, general food settings, and Bill Settings tabs. Each child retains its existing permission gate and `tab` ID; only the Management navigation is grouped. Mobile picker taxonomy lives in `managementNavGroups.ts` and uses the collapsed `foodSettingsGroup` nav id.

| `tab` | UI | Permissions | Notes |
|-------|-----|-------------|-------|
| `preferences` | `ManagementPreferences` | any authenticated admin user | device-local WhatsApp app preference; no permission key |
| `dorms` | `AdminSetup` | admin only | init/remove dorms/beds; the Bunk count is bunk units (each creates an upper and lower bookable bed) |
| `users` | `ManagementUsers` | admin only | permission checkboxes |
| `backup` | `ManagementBackup` | admin only | |
| `audit` | `ManagementAudit` | `canViewAudit` | Audit Logs includes Room/general, inventory, booking, attendance, and food audit views. Every view has search and From/To date filters, and server reads are clamped to the global audit-retention window. Entries retain raw values while the UI presents friendly action names, resolved room/rate-plan labels, readable dates, counts, and PMS results where available. Inventory mutations are excluded from Room/general and shown in their own responsive Records/Table view with expandable records, wrapped full-text targets/details, preserved columns, and horizontal scrolling. Food order history is preserved as operational data and has no separate destructive cleanup control. Retention controls remain admin-only. |
| `logs` | `ManagementLogs` | `canViewLogs` | PMS + system read views; log-level configuration remains admin-only. Import `pmsLogSummary` not `pmsLog`. |
| `health` | `ManagementHealth` | admin only | |
| `history` | `AdminBedHistory` | management access | visible to non-admin |
| `rates` | `AdminCheckRates` | `canViewManagement` | shows the latest saved competitor scrape for a city and auto-polls its status while `pending`/`in_progress`; only admins can start/retry a scrape or see Actions/secrets troubleshooting |
| `menu` | `AdminMenuManagement` | `canViewMenu`; actions: `canManageMenuCategories`, `canManageMenuItems`, `canToggleMenuAvailability`, `canManageInventory` | Management → Food Settings → Menu; `/api/admin/food` per-action map; Menu Items can be searched live by English/Kannada item or category name; selected items may use price-on-request with an indicative range |
| `website` | `AdminWebsite` | admin only | CMS; Cloudflare only. **Rooms & Photos** reuses the Booking Settings accommodation editor for shared room, washroom, exterior, common-area, copy, and amenities content; it does not expose the direct-booking discount. |
| `foodSettings` | `AdminFoodSettings` | `canManageFoodSettings` | Management → Food Settings → General; `/api/admin/food` kitchen/tax/hours and opt-in **Auto-release paid tables**. This operational toggle saves immediately; when enabled, a fully paid cafe-table session is released automatically, while the manual Release Table control remains available. |
| `billSettings` | `AdminBillSettings` | `canManageFoodSettings` | Management → Food Settings → Bill Settings; bill branding, UPI, static payment QR, and `food_bill_qr_mode` (Static / Razorpay Test / Razorpay Live); R2 folder `bills` |
| `bulkUpload` | `AdminBulkImport` | admin only | Historical check-in .xlsx uploads accept split or legacy names. Foreign guests need passport and visa link. See [spreadsheet limits](flows-accounts.md#bulk-import). |
| `qrGenerator` | `qr-generator/` | `canUseQRGenerator` | |
| `accountSettings` | `AccountSettings` | `canManageAccountSettings` | Bulk Expenses and Bulk Income templates and uploads require admin even with settings access. Employees can be deactivated; inactive employees can be removed from the roster while compensation, payroll, and attendance history is retained. |
| `attendance` | `ManagementAttendance` | `canManageAttendance` | staff attendance, leave policy, calendar editing, and payroll summaries for roles granted the permission; attendance history is also available in Management → Audit → Attendance to users with `canViewAudit` |
| `tasks` | `ManagementTasks` | `canViewTasks` or `canManageTasks` | shared task queue with append-only notes on cards; cards/details show creator, primary, and optional secondary co-owner; shopping-list type with checkable items (auto-done when all bought); title-only tasks may remain unassigned; either assigned owner updates their own task; managers create/assign/followers/archive/reopen/purchase expenses; admin hard-deletes archived tasks; assignment, status-change, and first-completion pushes |
| `serverSync` | `ServerSync` | admin only | `/api/sync` with inline status and conflict retries, limited previews and confirmed resolutions |
| `channelManager` | `ChannelManager` | admin only | Aiosell config |
| `bookingSettings` | `BookingSettings` | admin only; Cloudflare only | Revision-protected draft policies, credential-presence metadata, Payments & Readiness gateway configuration plus authenticated Razorpay ₹1 test checkout/ledger/recovery when gateway mode is test; invalid/conflicting drafts block editing with reload |
| `razorpayPayments` | `RazorpayPayments` | admin only; Cloudflare only | Razorpay payment records grouped under Room and Food tabs; Room = native website checkout ledger (search, IST date range, 25-entry pages); Food = `FoodPaymentsLedger` via `/api/admin/food-payments` (`listFoodQrAttempts` admin-only; same search + IST date range + 25/page; Outcome/Orders/QR columns; Reconcile + Retire QR) |
| `analytics` | `AdminAnalytics` | `canViewAnalytics` | existing managers retain compatibility access |
| `quickLinks` | `QuickLinks` | `canViewQuickLinks` | mobile-friendly sections of links and QR/image cards; admins edit |

The public guest page is `/quick-links`. It displays active sections and cards from the Links & QRs Management tab. Uploaded QR images are the primary scan-first content; when a card has a URL but no uploaded image, the page generates and displays a QR code automatically. QR codes scale to the available phone width, and guests do not need to tap anything. The admin editor keeps upload/preview failures visible and prevents saving a failed upload as an empty QR card. The supplied Self Check-In QR and Food Order QR assets are seeded only when those existing cards have no saved image, so later administrator uploads are preserved.

Admin and Kitchen login now use server sessions. Passwords are entered only on the login form, are not remembered in browser storage, and are not included in subsequent API requests. Users may choose “Remember me for 15 days”; this persists only a revocable server-side session. Sessions expire and can be revoked with logout. Admin Food Orders → Active Orders reuses the admin session; the standalone `/kitchen` screen uses the kitchen session.

---

## Booking dashboard files

Booking details show check-in, checkout, cancellation, hold expiry and History event times in IST (Asia/Kolkata), using a 24-hour clock. Storage and payment business dates stay unchanged.

| Regression path | Expected result |
| --- | --- |
| Desktop and mobile booking details with UTC events | Both sections show IST, including next-day rollover, with actor names intact |
| Explicit offset, missing or malformed time | Respect the offset, omit absent status rows and preserve unparseable text |
| Empty or unavailable history | Keep the existing empty state and show available status times independently |

An unpaid website checkout with an active inventory hold appears as a blue **Pending website payment** reservation with its requested room units; it has no Assign or Reject control. Unpaid checkouts whose hold has expired remain out of both panels until lazy cancellation. Only a paid website fulfilment failure appears in the orange **Unassigned** panel; it also creates an error entry under Management → Logs with source `website-checkout`.

Management → Booking Settings → Payments & Readiness shows dynamic readiness blockers from `evaluateNativeCheckoutReadiness` (migrations 0059–0062, env flags, `/book` destination, Razorpay credentials + webhook secret for the selected Test/Live mode). Flip `gatewayEnvironment` and Save to switch public checkout. **Razorpay payments → Room** (`WebsitePaymentsLedger`) lists recent native checkout attempts (test + live) with search, an IST date-range selector, 25 entries per page, and Previous/Next pagination; it shows outcome, Goko booking ID, Razorpay order/payment IDs — admin-only via `listWebsiteAttempts`. **Razorpay payments → Food** lists food bill QR attempts with Room-like Outcome / Orders (first 3 ids + “+N more” expand) / QR·payment ids, Room-parity search (guest/phone/order/qr_/pay_ + IST From–To date range + Search/Clear + 25/page), Outcome **Needs review** when a closed/expired attempt has a capture that did not settle (or was already desk-settled), **Reconcile** (open attempts with `qrCodeId`, or closed/expired with a capture for late-settle/review), and **Retire QR** (cancel unpaid open QR); admin-only list, Cloudflare-only. Bill Settings → Static Save retires open Razorpay bill QRs. The admin Razorpay ₹1 preview block (0057/0058, `RAZORPAY_TEST_PREVIEW_ENABLED`) remains separate when mode is test — all-methods runbook, failure hints, webhook inbox. **Email Templates** edits confirmation/updated/cancelled email copy (confirmation sent on website create). **Text Templates** stores SMS drafts only (not sent). See [Razorpay integration](integrations-razorpay.md) and [guest booking UI](guest-booking-ui.md).

Booking Settings → Rooms & Rates is the administrator-only home for the book-direct discount and one entry point for accommodation content. Website → Rooms & Photos is the second entry point to that exact same room/property editor and saved content; it deliberately has no discount control. On phones the settings sections use the same wrapped Management-style buttons as Account Settings, and room/property edits open as full-height bottom sheets with safe-area save controls, camera/library uploads, upload locking, unsaved-change confirmation, and optimistic revision conflicts. Save errors appear within the open editor and preserve its draft; stale edits have an explicit reload action that restores the latest saved content. Operational dorm names and Channel Manager mappings remain read-only context; public names, descriptions, amenities, covers, room/washroom galleries, and property galleries are shared with `/stay` and native booking results. **Calendar & Holidays** stores named one-time or annual dates: Add and Remove persist immediately; name/date/recurrence edits require Save holiday. Friday/Saturday are weekends; Friday holidays bridge through Sunday and Monday holidays bridge back through Saturday, while any continuous 3+ day marked period is also a long weekend. These are read-only holiday/long-weekend markers in Booking and Inventory. Each Inventory long weekend has one midpoint info button that opens Bulk Update → Adjust Rates with all mapped rate plans and its full range selected; no rate changes occur until submission. Booking Calendar mirrors Inventory’s nightly Occupancy %, Available, and Booked / held summary rows.

Booking Settings → Booking & Policies includes an administrator-only opt-in for automatic no-shows. At 10:00 AM IST on the day after check-in, it marks only Booking.com channel stays previously released through **Release for No-show**. The booking history says **Auto-marked No-Show** by `system`; no payment refund is created. A failed Aiosell no-show update remains available through **Retry Aiosell no-show** and transient failures retry automatically in the background with bounded backoff.

`src/components/admin/booking-dashboard/`

| File | Role |
|------|------|
| `index.tsx` | Calendar shell; Calendar, operational Table, and date-scoped All Bookings views |
| `BookingCalendarGrid.tsx` | Bars by dorm/night; the sticky Dorms/Beds column narrows to 104px on phones and clamps wrapped labels to two lines while retaining the 140px single-line desktop layout |
| `BookingDetailPanel.tsx` | Check-in/out (food-tab warn), Collect, OTA postpaid advance/refund/correction history, cancel/no-show with refund; website Razorpay IDs + orphan refund |
| `CreateBookingModal.tsx` | Walk-in / engine; stay total for selected units is the calendar sum of nightly rates (`dormStayTotals` from `getAvailableBeds`); bed chips show `₹A/night` or `₹A–B/night` when nights differ. Walk-in bookings include an optional advance-payment section between Special Requests and Discount. It emphasizes **Booking total** and **Remaining after advance** (`text-base tabular-nums`), records cash or online advance, selects an active online receiving account, and previews the remaining balance; the bottom pricing summary Total is slightly larger (`text-sm`). |
| `UnassignedBookings.tsx` | OTA leftover chips, Reject; requested room assignments require the requested unit count, while overflow can use any available units with enough guest capacity |
| `BookingSearchBar.tsx` / `DateRangeSelector.tsx` / `BookingMobileDayView.tsx` / `BookingTableView.tsx` / `BookingTile.tsx` / `PlatformBadge.tsx` | chrome; All Bookings keeps the same row-click/detail-panel behavior, exposes every booking status, supports multi-platform/status/text filtering with a Clear filters action, wraps its filters on narrow screens, and keeps the table header aligned at the top of its horizontal scroll container. Website (`platform=Website` / `booking_engine`) tiles show the Goko `/logo.png` badge |
| `CheckInPopup.tsx` | Collected → `RecordPaymentModal`; Later = check-in unpaid |
| `ConfirmDialog.tsx` | Overlay is `flex items-center justify-center` — **not** `left-1/2 -translate-x-1/2` (that combination with `modalVariants` `y` slides the dialog off a phone) |
| `utils.ts` / `types.ts` | date math, types |

`BookingDetailPanel.tsx` exposes **Edit Booking** for **manual** and **website** reservations when the user has `canAddBooking` (not channel_manager/OTA). The editor supports guest details, dates (with derived nights), persons, nightly rate, special requests, and add/remove room units in **one save** using the same OTA/walk-in/block chip picker as New Booking. Availability for the edited date range is always shown; bed picks are pruned (not wiped) when a date tweak makes a unit unavailable. Capacity is checked on the **final** bed set (kept − remove + add) using assigned-slot `capacity` / `physicalBedIds` from `getDetail` (a kept full DOUBLE counts as 2, not 1 after UI dedupe) plus add-unit capacities — so date-only edits with a double + single for 3 guests are not falsely blocked. Stay-shape changes **recalculate payment totals** (nightly × nights × physical beds, implying nightly from the prior before-tax amount when stored rate is ₹0) and leave website `amountPaid` unchanged so Due / Collect remaining rises. A money strip previews Total / Due after save; for manual stays, it uses the valid edited **Amount received** (so ₹3,600 corrected to ₹3,400 previews ₹200 due). **Amount received** is editable only for manual stays. Checked-out detail labels scheduled dates separately from the actual assigned-bed stay; only admins see **Undo check-out**, which confirms before invoking the existing conflict-safe rollback. The panel **History** list (`getBookingHistory`) reloads after every successful mutation (including `editReservation` via `EditBookingModal`), so each `booking_history` insert appears as its own row — matching Management Audit Trail. Website bookings show a **Website / Razorpay** section (Order ID, Payment ID(s), gateway env, dues, checkout id — copy buttons) from `rawData.websiteCheckout` for Razorpay dashboard cross-check; cancelled orphan captures show a banner and **Refund orphan capture** (`refundWebsiteOrphan`, `canDeleteBooking`). **Delete booking** hard-deletes Records-linked walk-ins and **unpaid** Goko Website bookings when the user has `canDeleteBooking` (not OTA; paid website bookings must cancel/refund first). Active occupancy-affecting changes trigger the existing PMS refresh path; closed historical bed assignments remain protected.

Eligible OTA postpaid bookings also show a narrow **Record payment** action for explicit pay-at-property INR bookings. It accepts exact paise amounts and cash/online/split tender, writes an append-only payment event and online receipt when needed, and refreshes the due and event history. Payment permission does not grant booking edits, check-in, cancellation, or refunds. Cancellation/no-show offers an actual refund action for Goko-collected advances; later refunds remain under `canDeleteBooking`. History shows one journal row per OTA money event (`Payment` / `Refund` / `Correction`); **Correction** rows show net Paid before → after (e.g. `₹1.00 → ₹0.00`, including refund reversals that raise Paid). **Revert mistaken payment** (`canCorrectBookingPayments`) opens the shared `RecordPaymentModal` in correction mode (amount `0` = full remaining reverse, reason required, disabled-state hints). Cancelled/no-show unrefunded advances are shown as unresolved. Existing stay revenue stays check-in-date based; Accounts and Analytics separately report the payments by payment date.

Dashboard check-ins linked to a booking use the same Beds assignment flow as walk-ins. Booking-bed assignments remain reservation/inventory context and are displayed as planned room/bed details for offline, walk-in, and online guests; they are not displayed as physical occupancy. The Beds page shows that context while assigning, and checkout cards show it separately from room payment status. Each check-in is targeted by ID, so group members can be assigned independently. Double-bed physical slots are independent. Booking cancellation and physical checkout affect only their own ledger.

Calendar POSTs use `fetchWithRetry("/api/admin/bookings", …)` — not `useAdminApi`.

---

## Other admin helpers

| File | Role |
|------|------|
| `useAdminApi.ts` | **Only** `POST /api/admin/checkins` |
| `types.ts` | `parseBedRow`, `CHECKIN_COLUMNS`, `hasPermission` |
| `PwaInstallBanner.tsx` | registers `/sw.js` even on iOS Safari tabs; notification dialog is the only Install app entry (Safari Share → Add to Home Screen on iPhone); Enable gated to Home Screen app; public pages do not link the PWA manifest; Check-ins preferences include the separately mutable Check-in Needs Review event |
| `SyncStatusBar.tsx` | Pi/CF badge |
| `FoodBillGenerator.tsx` | jsPDF guest/combined bills; left accent rail; coalesced items (no order IDs); branding + CGST/SGST + payment QR |
| `AdminBillSettings.tsx` | Management → Bill Settings |
| `DailyLedger.tsx` / `DailyReconcile.tsx` / `AdminAddExpense.tsx` / `AdminFoodBill.tsx` / `AdminRoomRevenue.tsx` | Accounts tabs |
| `RecordPaymentModal.tsx` | Shared Cash/Online/Split collect + refund; stay must pass `amountUnit="rupees"` (food default is paise) |

---

## `src/lib/` (where logic lives)

| Cluster | Files |
|---------|--------|
| Auth / nav | `auth.ts`, `actionPermissions.ts`, `adminNav.ts` |
| Runtime | `runtime.ts`, `dbRetry.ts`, `sqliteWriteCount.ts` |
| Google / ID | `googleApiFetch.ts`, `validateIdDocument.ts`, `parsePassportData.ts`, `parseDob.ts`, `checkinSchema.ts`, `checkinLookup.ts`, `phoneUtils.ts` |
| PMS / Aiosell | `inventoryAvailability.ts`, `aiosell.ts`, `aiosellSync.ts`, `channelMapping.ts`, `channelAutoAssign.ts`, `bookingPricing.ts`, `stayPayment.ts`, `pmsLog.ts`, `pmsLogSummary.ts`, `logRetention.ts`, `logExport.ts` |
| Sync | `syncEngine.ts` |
| CMS | `siteContent.ts`, `siteCopy.ts`, `mediaR2.ts`, `mediaKeys.ts`, `processSiteImage.ts`, `cropRect.ts` |
| Food | `kitchenHours.ts`, `foodLookup.ts`, `foodTab.ts` (client), `foodTabDb.ts` (**server only**), `orderStatus.ts`, `thermalPrint.ts` |
| Splits | `splits.ts` |
| Other | `otaEmailParser.ts`, `pushNotify.ts`, `site.ts`, `seo.ts`, `format.ts`, `utils.ts`, `stayGallery.ts`, `animations.ts` |

Do not import `pmsLog.ts` or `foodTabDb.ts` from client components (`getDb` / `better-sqlite3` in the Worker bundle).

Phone-safe overlays: parent `flex items-center justify-center` + `modalVariants` (scale/y only). Never `left-1/2 -translate-x-1/2` on a node that also animates `y` (`src/lib/animations.ts`).

## Mobile shell invariants

The shared public shell keeps anchor targets below the sticky header, preserves the browser text scale on mobile, and offsets fixed WhatsApp/back-to-top controls for device safe areas. Footer links and booking actions use touch-sized inline targets. These are presentation-only changes: routes, APIs, auth, permissions, booking, check-in, food, and payment workflows remain unchanged.

## Food Orders: Revenue Lost

In an admin's Food Order Summary Bill drawer, **Bill Adjustment** keeps the Discount workflow and adds a **Revenue Lost** tab. The tab accepts a partial or full net-unpaid amount and a reason, previews the still-collectable balance, and records it separately from discounts and payments. It is not shown to managers or staff. A checked-in or checked-out booking has the matching admin-only **Write Off Balance** action. Food Bill Summary and Room Revenue keep written-off money out of Unpaid and show it separately as **Revenue Lost**.
# Internal native hold milestone (17 September 2026)

Accepted quotes can now be persisted/recovered internally against an owner-bound hold. There is still no guest quote-acceptance UI/API or payment confirmation; `/book` remains enquiry-only. See [implemented service and remaining UI gates](native-accepted-quotes.md).

Server quote/refund arithmetic is implemented internally, with no new UI, guest route or enabled payment flow. The existing `/book` enquiry page is unchanged. See [calculator workflows and remaining integrations](native-booking-quotes-and-refunds.md).

Internal hold-aware selection and original-request recovery have no UI or API exposure. The public `/book` page remains an enquiry entry point, not a room/payment checkout. Admin/calendar/Aiosell availability is not changed by the internal selector. See [new internal workflow](native-inventory-hold-foundation.md).

The [physical inventory hold primitive](native-inventory-hold-foundation.md) adds no page, public/admin API action or permission key. Creation is Cloudflare-only and default-disabled via `GOKO_NATIVE_HOLD_INTERNAL_ENABLED`; recovery/release require the original hashed owner token. No guest authorization, payment permission or production checkout is implemented by this primitive. Existing permission aliases and page gates are unchanged. Public exposure requires the remaining pool/quota, fulfilment, abuse-protection and Pi ownership release gates first.
# Guest booking hero update

Preview follow-up: `/book/preview` retains its environment gate/noindex and lookup-email/payment blocks, but Search now fetches actual connected-backend availability/rates/tax/limit through the shared API. No sample room/price data or fallback is retained. Backend binding/data availability is required.

Current search has dates only; guest-count selection is removed. Room price rows emphasize per-bed/night tariffs alongside whole-stay amounts. Management → Booking Settings → Booking & Policies adds maximum selected beds (1–100, default 4, whole double counts as one unit). When readiness passes, Review collects payment choice and opens Razorpay or confirms pay-at-property; confirmation is `/booking/[reference]`. Physical hold still caps at 4 bed IDs.

Homepage and `/book`: public Find a stay and My booking panel over the hero, configured-rate estimates, selection/review, and gated native checkout (test Razorpay) when readiness passes. My booking accepts reference + last name and shows only reference, dates, and room type; it never opens or authorizes booking management. Confirmation at `/booking/[reference]` uses `GuestBookingManage`: emailed `{MANAGE_URL}` includes a signed `?m=` magic that opens details directly (mints `guestAccessToken` into sessionStorage and strips the query); otherwise sessionStorage from checkout. Copy booking details + in-card WhatsApp for changes (site float hidden) + Cancel button (no self-serve amend). `/book/preview` is noindex and returns 404 unless the local preview flag is enabled. No new administrator permission key. See [full guest workflows](guest-booking-ui.md).

Mobile booking: compact hero, equal tabs, dates-only search via shared `DateRangePicker` (one month on phones; two months only when the picker container/viewport budget fits them — narrow tablet/desktop modals stay single-month). At tablet/desktop widths the calendar uses compact auto-width month columns, smaller gaps, and 28px day buttons; mobile retains the larger touch-friendly grid. Listings show eligible nightly/stay rates and Add/minus limited by saved maximum beds and stock; switching rates never duplicates beds. Safe-area summary becomes XL sidebar. Representative photos/unknown-category placeholders remain. Floats yield while the panel is visible; inline help remains. Permissions/payment blocking unchanged.

Guest Contact supports a single pencil-driven edit mode. PMS-origin values are read-only; staff with `canManageBookingContacts` can add, edit, label, and delete custom phone/email rows, up to five of each, then Save or Cancel the complete batch. Each phone has its own WhatsApp action and each email has a mailto action. Contact changes are available for all booking statuses and appear in booking History and the Management Audit Trail.

## Food Orders: Quick Sell and lazy Summary

The Summary fetches menu data only for discounts and printing. Quick Sell and Place Order can reuse that menu once within five seconds of its request. Failed menu reads show **Retry menu**. A retry reads the menu again without placing an order or recording payment.

Order Summary shows **Quick Sell** below **Add New Order** when staff can both place orders and collect payment. It omits customer/table details, records a canonical **Quick sale** as already served without a kitchen ticket, and immediately opens the normal payment modal. Cancel in the cart or dismiss payment before Save to discard the draft silently. Save creates the order. If collection fails after creation, retry uses the same order and closing leaves it in Summary for recovery. Summary opens with order headers, balances, and pending-price flags, then loads item details only when staff open a card.

### Inventory daily summary regression paths

| Path | Expected result |
| --- | --- |
| Mobile and desktop, multiple dorms | Each date sums the three dorm counts in order, including overrides and excluding held units from OTA. |
| Empty or fully blocked | Zero sales pools, actual blocked count. |
| Range change or Refresh inventory | Recalculate from the latest grid without accumulating prior totals. |
| No inventory permission | Existing inventory gate denies grid access. |

The summary reads the existing grid response without additional writes or provider calls.


Automatic printer ownership details are available in Food Orders and Kitchen. Users with auto-print access can inspect the account, device, printer and status. Stopping requires the owning account on its station or an admin. Only admins approve handoffs. The API checks the observed lease to reject stale stop requests. Stopping invalidates pending handoffs and prevents new claims. The current ticket can finish, including after a replacement station activates. While a job is printing, its error_message field stores the claiming device marker, which is replaced by the final result. Re-enabling prints only new orders.


The labelled Auto-print button always opens printer details, including when off. Bluetooth selection starts only from Connect printer and enable. Cancelling the chooser leaves auto-print off and shows an inline notice without an error report.
