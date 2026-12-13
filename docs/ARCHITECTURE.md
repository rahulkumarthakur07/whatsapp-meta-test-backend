# Multi-tenant WhatsApp lab — architecture

## Scope boundary (mandatory)

This work lives **only** in:

- `whatsapp-meta-test-backend/`
- `whatsapp-meta-test-frontend/`
- optional sync to legacy `whatsapp-meta-test/`

**Do not** change Slotani `backend/`, `frontend/`, or `mobileApp/`.

Slotani booking/queue is reused via **public HTTP APIs** already used by this lab (`slotaniPublicApi.js`, `guestBookingTools.js`), not by writing to Slotani Prisma.

## Repository analysis (current state)

| Area | Today | Gap vs product brief |
| --- | --- | --- |
| Tenancy | JSON `businessStore.js` — one WA token per lab business | No branches; token not encrypted; no WABA multi-phone |
| OAuth | Embedded Signup code exchange (`whatsappOauth.js`) | No encrypted storage; weak phone/WABA model |
| Webhook | `GET/POST /webhooks/whatsapp` — ack then parse in-request | No `X-Hub-Signature-256`; no durable events; no async queue |
| Messaging | In-memory events + chat history files | No Conversation/Message tables; no inbox RBAC |
| Realtime | SSE only | No Socket.IO rooms per business/branch |
| Queue | None | Need BullMQ + Redis with inline fallback (Slotani pattern) |
| AI | Inworld + Whisper | Keep optional; handoff-ready |
| Slotani core | Not touched; WA channel is single global env token | Lab must stay separate until product merge later |

### Slotani models we mirror (read-only reference)

- `Business` → lab `LabBusiness`
- `BusinessBranch` (Durbar Marg / Baneshwor) → lab `LabBranch`
- `Outlet` stays Slotani-side; booking tools call QA APIs with outlet ids
- Phone numbers map to **branch** (nullable = business-level / centralized inbox)

### Slotani patterns we copy into the lab

- BullMQ when `REDIS_URL` set, else `setImmediate` (`backend/src/notification/engine/queue.ts`)
- Tenant isolation on every query
- Never trust client-supplied business/branch for webhook ownership

## Target architecture

```text
Meta Embedded Signup (one Slotani Meta App)
        │
        ▼
Lab API: POST /api/v1/integrations/whatsapp/connect
        │  encrypt token at rest
        ▼
Postgres/SQLite (Prisma)
  LabBusiness ──< LabBranch
       │
       └── WhatsAppIntegration (WABA + encrypted token)
                └── WhatsAppPhoneNumber (metaPhoneNumberId → branchId?)
        │
Meta Cloud API webhooks (single URL)
  GET/POST /api/webhooks/whatsapp  (+ legacy /webhooks/whatsapp)
        │ verify signature → persist WhatsAppWebhookEvent → enqueue
        ▼
Workers (BullMQ or inline)
  inbound | outbound | status | media | automation
        │
        ├── Prisma WhatsAppConversation / WhatsAppMessage
        ├── Socket.IO rooms: business:{id}, branch:{id}
        └── Optional Inworld AI + Slotani public booking tools
```

## Database (lab Prisma)

Logical models from the brief, adapted to lab names:

- `LabBusiness` (includes `systemPrompt`, `responseMode`, `autoReplyEnabled`), `LabBranch`, `LabStaff` (simple RBAC for inbox)
- Auth roles: Superadmin = full lab; Business owner = WhatsApp connect + AI settings + inbox/chat/AI activity only
- `WhatsAppIntegration`, `WhatsAppPhoneNumber`
- `WhatsAppContact`, `WhatsAppConversation`, `WhatsAppMessage`
- `WhatsAppAssignment`, `WhatsAppWebhookEvent`
- `WhatsAppTemplate`, `WhatsAppAutomation`

Default DB: **SQLite** file under `data/lab.db` for local lab.
Optional: `DATABASE_URL` Postgres for closer production parity.

## Phases

1. **Done in this doc** — analysis
2. **Core** — Prisma, encryption, Embedded Signup persist, signature webhook
3. **Messages** — queues, inbound/outbound, statuses
4. **Inbox UI** — lab frontend shared inbox + Socket.IO
5. **Automation** — booking/queue via Slotani public APIs + templates
6. **Harden** — tests, docs, Meta console checklist

## Explicit non-goals (this iteration)

- Migrating this into Slotani `backend/prisma` or dashboard routes
- Unofficial WhatsApp Web / QR scraping
- Claiming Meta app review / production WABA verification is complete without credentials
