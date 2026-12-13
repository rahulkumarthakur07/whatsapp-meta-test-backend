# Implementation status (lab only)

**Hard rule:** Slotani `backend/`, `frontend/`, and `mobileApp/` are not modified.

## Done (Phases 1–4 foundation)

| Item | Status |
| --- | --- |
| Architecture analysis | Done — `docs/ARCHITECTURE.md` |
| Prisma schema (integrations, phones, inbox, webhooks, automations) | Done — SQLite `data/lab.db` |
| Token encryption AES-256-GCM | Done — `src/crypto/tokenEncryption.js` |
| Embedded Signup + manual connect (encrypted) | Done — `/api/v1/integrations/whatsapp/connect` |
| Superadmin Playground + AI keys in Postgres | Done — `LabPlatformSettings` (encrypted secrets) |
| Branch ↔ phone assignment | Done |
| Central webhook `/api/webhooks/whatsapp` + legacy path | Done |
| `X-Hub-Signature-256` verify | Done (skip only if `WHATSAPP_WEBHOOK_SKIP_SIGNATURE=1`) |
| Durable `WhatsAppWebhookEvent` + dedupe | Done |
| Async jobs (BullMQ or inline) | Done — webhook/inbound/status/outbound |
| Inbound message → conversation/contact | Done (tenant via `phone_number_id`) |
| Outbound enqueue + Graph send + 24h window gate | Done |
| Internal notes never sent to Meta | Done |
| Socket.IO rooms `business:` / `branch:` | Done |
| Lab shared inbox UI | Done — frontend **Inbox + tenants** |
| Signature unit tests | Done — `npm test` |
| Lab auth SUPERADMIN / BUSINESS_OWNER / STAFF | Done — JWT + UI login |
| Tenant isolation on `/api/v1` | Done |

## Partial / next

| Item | Notes |
| --- | --- |
| Media download/upload jobs | Stub handler; needs Meta media API + secure storage |
| Template sync from Meta | Model exists; no Graph sync yet |
| Automation engine → booking/queue | Stub job; reuse `guestBookingTools.js` / Slotani public APIs |
| Full RBAC on Socket.IO | Lab soft auth (businessId required); not Slotani JWT |
| Staff assignment UI | API ready; inbox UI has close/reopen; assign control thin |
| Embedded Signup v4 extras | Done — public config endpoint, phone conflict 409, branch disconnect, sessionInfoVersion v3 |
| Redis in CI | Optional; inline mode for local |

## Requires Meta / external config (not code)

- Meta App ID / Secret / Embedded Signup config ID
- Public HTTPS webhook URL
- Business verification + template approval for business-initiated messages
- Production Redis for BullMQ

## How to run

```bash
cd whatsapp-meta-test-backend
cp .env.example .env   # DATABASE_URL, WHATSAPP_WEBHOOK_SKIP_SIGNATURE=1 for local
npm install && npx prisma db push && npm run dev

cd ../whatsapp-meta-test-frontend
npm install && npm run dev
```

Open **Inbox + tenants** → create business/branches → connect `lab_local_token` + phone id → POST a sample webhook with that `phone_number_id`.
