# Integrations

**Git-safe.** Credentials: [secrets-and-access.md](secrets-and-access.md).

```mermaid
flowchart LR
  APP[GokoWeb]
  APP -->|JWT SA| VIS[Cloud Vision]
  APP -->|OAuth refresh| DR[Drive]
  APP -->|OAuth| GML[Gmail]
  APP -->|Basic| AIO[Aiosell]
  APP -->|link only| SF[Stayflexi]
  APP -->|wa.me| WA[WhatsApp]
  APP -->|Playwright :3456| FRRO[indianfrro.gov.in]
  APP -->|workflow_dispatch| GH[GitHub scrape]
  APP -->|Web Bluetooth or native bridge| PRN[ESC/POS printer]
  APP -->|VAPID| PUSH[Web Push]
```

| Service | Purpose | Auth on this project |
|---------|---------|----------------------|
| Cloudflare D1 | DB | Worker binding `DB`; HTTP token in secrets file for scripts |
| Cloudflare R2 | CMS JPEGs | Binding `MEDIA` / bucket `goko-media` |
| Cloudflare Workers | Host | Wrangler OAuth on this Mac |
| Google Vision | ID OCR | Service account JSON in env |
| Google Drive | ID + bill photos; new uploads are shared as Anyone with the link | Desktop OAuth refresh token; uploads fail if Drive rejects the sharing grant |
| Gmail | OTA emails | Same OAuth family / web client |
| Aiosell | Channel manager | D1 `channel_config`. Webhook: header = `webhookSecret`. Sandbox UI defaults live in `src/lib/aiosell.ts` |
| Guest booking engines (StayFlexi / Aiosell / other) | Book now | Admin-saved HTTPS guest link in Channel Manager; external provider owns checkout; no hard-coded provider fallback |
| Goko native booking / Razorpay | Native foundation + authenticated test preview | `/book` enquiry only; Booking Settings draft policies plus isolated ₹1 simulated Standard Checkout, API verification, durable test webhook/refund recovery; live guest fulfilment/settlement remain pending; [details](integrations-razorpay.md) |
| WhatsApp | Enquiry + food | `wa.me/919833624363` |
| FRRO | Form C | Staff portal login **not in env**; local Playwright |
| GitHub | Rate scrape | Worker `GITHUB_TOKEN` (+ optional `GITHUB_REPO`) dispatches `scrape-rates.yml`; only admins can dispatch or receive scraper callbacks. `canViewManagement` users can read saved scrape data/status. Action secrets `API_URL` / `API_PASSWORD` (= `ADMIN_PASSWORD`); workflow auth-preflights with `getLatestRateScrape`, then scraper posts slim `in_progress` / terminal payloads (`rate-scrape-callback.js` truncates evidence) |
| GTM | Analytics | `GTM-WM3M8ZKP` on marketing layout only |
| Web Push | Kitchen/admin alerts | VAPID — often unset (no-op) |

Drive folder id and service-account email: [secrets-and-access.md](secrets-and-access.md).

Full vendor contract and compatibility notes: [aiosell-api-reference.md](aiosell-api-reference.md).

## Kitchen printer transport

The hosted app currently uses Web Bluetooth from Chrome/Edge on desktop and
Android. The transport contract is defined in `src/lib/printerTransport.ts`:
ticket generation remains in the web app, while a transport owns only printer
connection lifecycle and serialized ESC/POS writes. A future Goko Printer app
may expose the versioned `window.gokoPrinterBridge` contract for iOS/iPadOS and
Android native BLE; service workers are not used for Bluetooth because they
cannot access GATT. iPhone/iPad browsers without that native bridge are shown
as unsupported rather than being put into a misleading reconnect loop.

**Golden rule Aiosell:** `book`/`modify` webhooks must not echo inventory. `cancel` unassigns beds then **does** push (local pool freed). Goko-originated bed/booking/inventory UI changes push when auto-push is on.
