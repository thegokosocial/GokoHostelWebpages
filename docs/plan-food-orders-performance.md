# Food Orders performance and regression review

## Independent card loading

The hostel and walk-in lists render independently. Only opening a card reads that group’s details. Approvals and the paid-history date preset run separately. Printing, discounts and order entry load menu data on demand. See [loading and recovery](flows-food-kitchen.md#summary-loading-and-recovery) for retries and permission handling.

One local Chromium run per build used the same mocked guest and added 1,200 ms to walk-ins and approvals. The timer starts when Playwright intercepts the hostel request and includes the automated click. The drawer timer runs from click completion to the first visible order. These single samples demonstrate the effect of removing the wait under a simulated delay. They do not estimate production latency.

| Local production build | First hostel card clicked | Drawer order visible after click |
| --- | ---: | ---: |
| Before (`3627e08e`) | 1,526 ms | 42 ms |
| Independent loading | 512 ms | 31 ms |

Reproduce with `npx playwright test food-summary-loading -g 'time to usable'`. The route tests check that 1 through 401 guest groups need two reads in the fixtures, one for grouped orders with guest identity and one for beds. Walk-in cards need one read.

## On-demand paid history

Compared the previous local production build (automatic paid history, application code at `8dfa03a3`) with the on-demand build. The benchmark below used 240 synthetic Chromium samples, 30 per version, viewport and session type. Each run had 58 groups, 401 available paid headers and 80 ms delay per food API call. Each time is median / p95 in milliseconds. Food requests include opening one guest. No live customer data or payment provider was used.

| Session | Width | First balance | Interactive summary | Guest drawer | Food requests |
|---|---:|---:|---:|---:|---:|
| Fresh | 1280 px | 470 / 485 → 471 / 481 | 735 / 761 → 475 / 485 | 138 / 151 → 143 / 148 | 8 → 5 |
| Fresh | 390 px | 470 / 484 → 467 / 481 | 741 / 754 → 471 / 485 | 146 / 152 → 145 / 152 | 8 → 5 |
| Refresh | 1280 px | 141 / 142 → 130 / 145 | 398 / 416 → 132 / 147 | 128 / 141 → 129 / 130 | 8 → 5 |
| Refresh | 390 px | 140 / 142 → 141 / 146 | 412 / 415 → 143 / 149 | 128 / 136 → 129 / 132 | 8 → 5 |

The median time until an open card was enabled fell 35–36% on login and 65–67% on refresh. Initial display and drawer times changed little. The three paid-page requests now occur only on explicit fetch. Order date, including both endpoints in IST, determines paid history. Open balances include net partial payments without a date restriction. This comparison measures the time to use open cards. It excludes any later manual history request.

### On-demand regression checks

- The initial view, scrolling, refresh and opening a partial tab require zero paid-history requests. Check desktop, tablet and mobile. Keep approvals and pending prices actionable.
- Fetch only on explicit request. Exercise date validation, permissions, duplicate requests, page boundaries, retry, hiding, late responses, empty history, filter changes and mixed guest groups.
- Opening an unpaid card supersedes in-flight paid history. Reject changed balances before showing bill actions. Payment corrections, edits and reloads invalidate fetched results. Verify paid Order More, table sessions and payment reversals using fresh reads.
- Local production build passed all 156 browser tests. Vitest passed 3,565 tests in 249 files. The 70 focused browser checks also passed with the development server and CI settings. The focused 81-test run overlaps Vitest and adds the browser journey with disposable D1. The same reproduction commands and external-provider limitations below apply.
- No migration or role changes. Revert this change as a unit if required. No reversal of business transactions is part of a code rollback.

## Historical baseline — automatic paid history

The remaining sections document the earlier optimization and its original results. The on-demand behaviour above supersedes the loading and retry rules below.

The comparison baseline is `a42087d706eaabeafae78d06af71db4fda9f866d`. All data in this review is synthetic. The candidate is local. No schema, deployed Worker or production data changes are required to review it.

## What changed

- The first screen shows verified **due** amounts. Opening a group stays disabled until the settings, approvals and complete permitted history are ready. When history fails, the UI drops partial pages, keeps the verified balances and offers a read-only retry.
- SQL filters eligible orders before they reach the application. A settled order remains visible when it still needs a price. A paid cafe table can remain occupied. A summary-only request opts out of that separate occupancy read. One settings query replaces six individual reads.
- A guest tab supplies complete details for its own orders. The client fetches only additional paid IDs, rejects missing, extra or cancelled orders, checks group identity and checks the open guest balance against the summary. A rapid reopen shares an unfinished request. Completed details are revalidated on reopen.
- A successful edit refreshes the affected type of group and paid history. Newer loads invalidate earlier responses. Billing, printing and edits wait for complete details. No financial writes are cached.
- The D1 journey exposed a mislabeled payment action. **Save method** preserves the collection. **Revert to Pending** removes it. Editing uses the collected amount and requires an explicit account for online and split payments. The booking reversal modal retains its previous behaviour.

## Local measurement

Run `npm run build` separately in each checkout. Serve the baseline on loopback port 3001 and the candidate on 3000 using `next start`. Run `npx tsx scripts/bench-food-summary.ts` in the candidate checkout. Pass `--baseline` to target the older server and `--cold` for fresh browser contexts. Run each combination separately from other tests.

The benchmark uses Chromium, 58 synthetic guest groups, 401 recent paid headers over three pages and 80 ms simulated delay per food API call. Each row uses 30 independent samples per version. A fresh session measures from the Login click after the login page has rendered. A warm refresh starts at the Refresh click. First balance is visible but locked. Complete means the guest button is enabled. Drawer time measures from that point through clicking the guest to rendering an order. The measured guest has no additional paid IDs. The mobile test uses a 390 px viewport on the same computer.

Each time cell shows baseline → candidate in milliseconds, with median / p95 for each build. The two builds used 240 samples in total.

| Session | Width | First balance | Complete summary | Guest drawer | Food reads |
|---|---:|---:|---:|---:|---:|
| Fresh | 1280 px | 746 / 765 → 470 / 485 | 751 / 769 → 738 / 759 | 228 / 236 → 136 / 150 | 9 → 8 |
| Fresh | 390 px | 743 / 760 → 469 / 482 | 747 / 765 → 738 / 773 | 228 / 241 → 137 / 149 | 9 → 8 |
| Refresh | 1280 px | 405 / 409 → 130 / 142 | 407 / 415 → 408 / 418 | 215 / 232 → 130 / 138 | 9 → 8 |
| Refresh | 390 px | 405 / 423 → 138 / 141 | 408 / 425 → 409 / 428 | 214 / 226 → 131 / 141 | 9 → 8 |

The target is a 30% reduction in p95 to visible balances and a 20% reduction in p95 to first guest details. The separate full-summary guard is no more than 5% p95 slowdown. These are client timings with mocked network responses. They do not estimate production D1 latency, slow-device CPU costs or provider performance.

## Database and correctness evidence

- The balance test compares SQL to `foodDue` across 4,116 combinations of nullable, partial, excessive and negative amounts, refunds, write-offs and payment labels. Eligibility never relies on the payment label alone.
- The SQLite fixture varies settled history from 0 to 100,000 rows with two eligible rows and one guest. The guest summary needs at most four statements and opening that tab at most three. Additional open groups and IDs still use bind-safe batches. A summary-only walk-in read uses one statement. Requests needing cafe occupancy use a separate projection.
- The previous candidate-ID lookup queried items once per 25 historical IDs. At 100,000 historical IDs that step alone would require 4,000 queries. The new group read avoids that loop. SQLite can still scan orders and pending items. Constant statement count does not imply constant database work. No index migration was added.
- Group and paging cases cover 24, 25, 26, 50, 51, 199, 200, 201 and 401 rows. Tests exercise manager and staff reads, legacy tabs permission, payment-only and denied actions. Browser tests cover delayed pages, changed identity, missing rows, repeated opens, late responses and partial-history failures.

## Workflow review matrix

This matrix tracks risks across the test suites. It does not imply every permutation has been exercised on live hardware or with external providers.

| Workflow | Outcomes and boundary cases |
|---|---|
| Summary and drawer | Hostel, walk-in and table identity, same phone with different names, filters, ordering, counts, pending price, paid-only and mixed groups, ₹800 failure fallback, missing IDs, rapid A/B switch, cache reopen, partially failed history, retry after cancellation without a second write |
| Place Order and Order More | Checked-in guest, checkout grace period, walk-in, table and fully paid repeat order, prefill and reset, unavailable item, confirmation, lost response and idempotency, two clients buying final stock |
| Guest ordering and kitchen | Guest lookup and ambiguity, approval/rejection, kitchen visibility, placed/preparing/ready/served, bulk advance, delayed polling, offline recovery, duplicate events, guest status, English/Kannada ticket and printer failure |
| Menu, cafe and inventory | Category and item changes, availability, pricing, stock add/decrement/restore, specials, taxes, settings, occupied and released sessions, table reuse and isolation, separate action grants |
| Edits and cancellation | Add/remove/quantity, served reasons, void last item, incomplete records, pending price, paid/partial restrictions, refunds, simultaneous saves, rollback and audit |
| Individual and combined bills | Mixed groups, only due lines payable, paid receipt, oldest-first allocation, discounts and removal, revenue lost, write-offs, rounding, branding, print, share links, wrong guest, expiry and access |
| Quick Sell and collections | Cash/change, online account, split, receipt, partial and full settlement, retries, no duplicate kitchen notification, reconciliation with accounts and cash journal |
| QR and payment history | Static and dynamic QR, exact amount, provider failure, expiry, remint after edit, capture vs desk payment, duplicate or delayed webhook, reconcile/retire, ledger, correction/revert, refund, date boundaries, paging and audit |
| Cross-system consistency | Checkout balances, receipt accounts, split reports, inventory, payment and modification history after reload, local sync fixtures and conflicting updates, no cross-guest or cross-role leakage |

## Validation on 14 December 2026

| Check | Final result |
|---|---|
| Vitest | 3,546 passed across 248 files |
| Focused Vitest rerun with the extra Chromium-to-D1 journey | 55 passed across three files, overlapping the full suite |
| Playwright | 145 passed across the application, including 74 in the food and food-related admin scenarios |
| TypeScript, production build and Git whitespace checks | Passed |

A Razorpay test exceeded five seconds when run alongside browser tests. It passed alone and in sequential full runs without a timeout increase. Next.js 16.4.3 reported a security advisory and stopped one build. The retry succeeded. The dependency warning, middleware deprecation and outdated Browserslist data remain separate maintenance items.

## Reproduction and remaining limits

Run `npx vitest run`, `npx tsc --noEmit`, `git diff --check` and `npm run build`. With the local production build running on 127.0.0.1:3000, run `npx playwright test --workers=3` and separately `FOOD_BROWSER_D1=1 npx vitest run src/__tests__/food-edits-d1-runtime.test.ts`. Run the D1 tests separately from heavy browser loads to avoid timing contention.

The integrated scenario places and replays a guest order, checks kitchen visibility, serves and settles it, opens a mixed group, edits another order, verifies stock and audit, collects the outstanding amount and rejects a duplicate payment. It checks that saving the same method preserves receipts, then reverses one payment and verifies the outstanding balance and signed receipt amounts. Guest and kitchen requests invoke the route handlers. The admin browser sends intercepted requests to the real order handler in the test process. Authentication, notifications, receipt-account resolution and unrelated browser APIs are fixtures.

Razorpay, Bluetooth, WhatsApp, network outages and physical Pi sync are not live acceptance tests. Other workflows have functional coverage without individual latency targets measured here. Separate requests cannot guarantee a transactional snapshot across devices. Duplicate pages are rejected, but offset paging can still miss a row removed concurrently. Manual refresh reconciles outstanding state. Do not infer financial correctness from a timing result.

No list virtualization, new persistent cache or additional client bundle splitting was introduced. The performance comparison isolates summary reads and rendering. Revert the candidate code and matching documentation together if a correctness regression is found. No database rollback is needed.
