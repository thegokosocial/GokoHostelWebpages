# Cloudflare Queues rollout for GokoWeb

## Pilot operating instructions

Migration 0096 creates receipts and a trigger for staff and guest jobs. Only opaque IDs travel through Queues. The public API accepts no routing or replay instructions. Set ENQUIRY_MODE in Wrangler to off before the first pilot. After first activation use drain for rollback to keep keyed receipts intact. Values 10, 50 and 100 select the queued percentage. paused stops new keyed requests and processing. Unkeyed legacy requests still use direct delivery. Five keyed admissions per source per ten minutes apply within a UTC day. Never put customer data into staging.

Monitor Worker errors containing "enquiry", D1 counts by state and dead-letter depth. Review uncertain outcomes using provider records before any retry. Do not activate until independent alerts, restricted operator recovery, controlled staging verification and privacy review are complete. The sections below are acceptance criteria, not a deployment record.

Run `node scripts/enquiry-recovery.mjs list` with production D1 access to see outstanding IDs. For queued records use `node scripts/enquiry-recovery.mjs ACTION JOB_ID OPERATOR INCIDENT_REF`. For unknown outcomes use confirm-sent or confirm-rejected only with corroborating evidence. Use replay only for failed jobs after resolving the cause. Verify a returned row and the next sweep. Each action records intent in system_logs. Never use guest information in incident references. Inline jobs are excluded from manual replay.

### Isolated staging check

The separate wrangler.enquiry-staging.jsonc Worker has no public URL. It uses only goko-enquiry-staging D1 and the staging queue pair. To test, enable the one-minute staging cron temporarily and supply a new SMOKE_KEY UUID and an approved STAGING_INBOX at staging deploy time. The handler creates a synthetic enquiry, redirects both envelopes to that inbox and prefixes subjects with [STAGING TEST]. Never reuse the staging config for production. Inspect recipient, state and attempts in staging enquiry_jobs. Both must be sent once. Remove the cron and both variables immediately after verification. No receipt proves inbox delivery.

On 15 December 2026 the recipient confirmed both test emails arrived. Each staging job recorded one attempt after API republication. A separate Worker binding round trip passed. A second staging run dropped the immediate publication, advanced the retry deadline and verified that the real scheduled sweep and queue consumer completed both simulated deliveries once with the email binding removed. Staging cron and recipient variables were removed.

Use RECOVERY_KEY alone with the staging cron and no email binding for this recovery drill. Use a unique UUID per run. Stop the schedule after verifying the two jobs. Never run this against production.

Run `npx tsx scripts/enquiry-benchmark.ts` for a local comparison with disposable D1. With 30 samples per case the measured legacy/queued p95 in milliseconds was 0.03/57.97 with instant email, 102.60/75.56 at 50 ms per send and 403.56/85.54 at 200 ms per send. These measurements exclude HTTP and real provider delivery. Compare production telemetry before promotion.

## 1. Scope and baseline

Pilot email enquiries only. The public form currently waits for staff email followed by guest email. A failure on the second send can cause a guest retry to repeat the first. The form also promises a sent confirmation. Measure request p50/p95, error rate, provider acceptance time by recipient, and repeat submissions before switching. Distinguish acceptance by the email service from inbox delivery.

Keep WhatsApp, authentication, payments, refunds, ledger, bed allocation, checkout, kitchen printing, no-show retries and inventory sync unchanged. Checkout already defers work with afterResponse. Do not forecast faster checkout. Additional D1 writes and queue operations have a cost. Check account limits, retention and expected operations including retries before activation.

## 2. Add infrastructure with traffic disabled

1. Use separate staging and production queues with a dead-letter queue each. Bind the producer and push consumer in Wrangler, regenerate types, add a queue handler to worker.ts alongside fetch and scheduled. Preserve every existing cron branch. Start with batches of five, one-second maximum batch wait and two concurrent consumers. Verify pinned Wrangler support and email binding access in queue events. Pass env explicitly to the sender.
2. Add an additive D1 migration and matching schema. Store validated enquiry fields once, random ID, unique submission key, canonical payload digest, creation time and routing mode. Add jobs with opaque ID, unique (enquiry ID, recipient role), state, attempt count, next due time, claim token, lease expiry, last error category and timestamps. Index state and due time. Use server-side staff address and validated guest address only. Queue envelope contains version 1 and job ID only. Never log addresses, message text or guest details.
3. Purge payloads seven days after both jobs resolve and keep minimal deduplication records for 30 days. Escalate unresolved cases daily and require review before day seven. Confirm retention with the existing privacy policy before enabling collection. No backfill of past enquiries.

## 3. Request and delivery contract

- Update BookingEnquiryForm and POST /api/booking-enquiry together. Generate a random submission key per logical submission, reuse on retry, rotate on edits or new enquiry. Keep existing schema, honeypot, WhatsApp fallback and public access. Rate-limit before persistence. No client-supplied job type, sender or staff recipient. Legacy clients without keys retain synchronous behavior during transition.
- For keyed requests look up prior acceptance before choosing a rollout path. Same key and payload returns the original receipt, different payload returns 409 without exposing stored data. Use a D1 transactional batch for enquiry plus two jobs. On uniqueness races re-read and compare. A failed batch returns an error with WhatsApp fallback. Return HTTP 202 with success true and delivery queued only after commit. Show “We received your enquiry. Your confirmation email is pending.” Preserve the old 200 response for synchronous sends.
- Dispatch after commit using waitUntil for low latency. A bounded indexed sweep on the existing five-minute schedule republishes overdue pending jobs and recovers missed publishes. Reserve the next dispatch time atomically before publishing. Never send directly on a publish timeout. D1 remains authoritative even if messages expire.
- Split src/lib/email.ts into independently callable sends. Propagate classified errors. Validate the envelope and atomically claim a due pending row with a unique token and two-minute lease. Only one claimant may send. Guard completion updates by token. Acknowledge duplicates and completed rows individually. Quarantine malformed messages. Retry infrastructure failures through Cloudflare with a configured dead-letter queue and alerts.
- Mark provider acceptance as sent. On a definite transient rejection, persist pending with delays of 1, 5 and 30 minutes, schedule delayed publication and retain sweep recovery. After four total attempts or permanent rejection mark failed and alert. Never retry the successful recipient. A timeout after submission, expired sending lease or crash after possible acceptance becomes unknown. Reconcile with provider evidence before resending. Exactly-once email cannot be guaranteed by a database claim alone.
- Start with restricted operator tooling for inspection and audited replay. Require authorized production operator access, reason, job ID and expected state. Only confirmed failed jobs may be reset. Resolve unknown jobs to sent or confirmed failed first. No public replay endpoint. Alert independently of the affected email path on failed, unknown, dead-letter or overdue jobs. During the pilot staff must be able to recover accepted enquiries even if email is down.

## 4. Regression matrix and release gates

| Path | Required evidence before enabling |
| --- | --- |
| Valid email, legacy client, WhatsApp, invalid fields, spam and throttling | Route and desktop/mobile Playwright tests assert payload, status, accessible receipt, fallback and no unwanted writes |
| Double click, lost response, conflicting key, rollback during retry | Real local D1 integration tests prove one accepted enquiry, two jobs and no second delivery path |
| Batch failure, missed publish, queue outage, duplicate or reordered messages | Inject faults, run scheduled recovery, race consumers and verify eventual processing with no partial acceptance |
| Staff succeeds and guest fails, permanent rejection, timeout, crash after send | Fake provider counts calls per recipient, exercise retry limits, unknown review and alerting |
| Replay, wrong role, malformed envelope, stale claim | Verify denial, audit trail, no arbitrary recipient and no stale state overwrite |
| Existing flows | Run checkout, payment, inventory, push, printing and cron regression tests with pilot off and on |

Add unit tests for classification, transitions and key handling. Run focused Playwright with mocked APIs, local Worker integration with disposable D1 and a staging queue smoke test using controlled recipients. Exercise rollback with an outstanding job. Run full Vitest, TypeScript, diff checks and production build. Update API map, pages/UI, privacy and operations docs in the same change. Document any new authorization surface before introducing it. Follow repository migration, remote SHA and Worker verification gates for an authorized release.

## 5. Rollout and rollback

Deploy schema, consumer, alerts and compatible UI first with producer off. Verify baseline and run controlled staging failures. Enable internal test submissions, then 10%, 50% and 100% by stable key. Hold each stage for at least 24 hours and 30 queued submissions. Use matched baseline traffic and repeat controlled latency tests at low volume.

Proposed promotion targets are at least 20% lower enquiry p95, no increase in submission errors, 95% of healthy-provider sends accepted within 30 seconds, and all interrupted publishes recovered within two sweep cycles after service recovery. Stop immediately for a lost enquiry, wrong recipient, duplicate send, unresolved unknown, failed alert or regression in protected workflows. Track D1 writes and queue operations per enquiry. If latency or cost disappoints, reassess before expansion.

Disable routing for new submissions first. Keep lookup of accepted keys, consumer, sweep and schema active. Once the pilot starts, both paths must reserve keyed requests in D1 before any send. The winning insert fixes the route even across flag changes. For synchronous keyed sends use the same recipient claims inline, exclude them from dispatch, and resume only definitely unsent recipients on retry. Return the original success only after both sends succeed. Show a pending receipt for an in-flight request and flag ambiguous results for review. If sending itself is unsafe, pause consumption and dispatch, retain jobs, reconcile outstanding sends and resume under a corrected consumer. Never flush or bulk resend the backlog. Avoid rolling back to a version unaware of accepted keys.

## 6. Separate follow-up decisions

1. Booking confirmations and amendments only after proving an atomic job insertion point in the actual booking transition. Key by booking, event revision and recipient. Reject stale events after changes or cancellation. Keep inventory independent.
2. Push notifications only where missed alerts matter. Recheck current permissions and subscriptions at delivery, expire stale notices and retry only failed endpoints.
3. Aiosell last. Keep immediate inventory protection and reconciliation. Pilot failed-sync recovery only after proving per-room/date serialization, fresh availability reads, safe handling of ambiguous requests, and tests for competing bookings, holds, release and cancellation. Never replay old availability snapshots. Keep existing behavior if these guarantees cannot be demonstrated.

References: [delivery guarantees](https://developers.cloudflare.com/queues/reference/delivery-guarantees/), [retries](https://developers.cloudflare.com/queues/configuration/batching-retries/), [limits](https://developers.cloudflare.com/queues/platform/limits/), [pricing](https://developers.cloudflare.com/queues/platform/pricing/).
