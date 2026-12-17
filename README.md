# WhatsApp Meta Test — Backend (multi-tenant lab)

Production-shaped **multi-tenant WhatsApp Cloud API** lab.

**Does not modify Slotani** `backend/`, `frontend/`, or `mobileApp/`.

## What you get

- **Auth:** SUPERADMIN + BUSINESS_OWNER + STAFF (JWT) — see `docs/AUTH.md`
- Prisma models: users, integrations, phones ↔ branches, contacts, conversations, messages, webhooks, templates, automations
- Embedded Signup / manual connect with **encrypted tokens**
- Single webhook: `GET|POST /api/webhooks/whatsapp` (signature verify + async queue)
- BullMQ when `REDIS_URL` is set; otherwise inline workers
- Socket.IO realtime rooms per business/branch
- Optional Inworld + Whisper AI (legacy lab paths still present)

## Docs

- `docs/ARCHITECTURE.md` — analysis + plan
- `docs/IMPLEMENTATION_STATUS.md` — done vs remaining
- `docs/META_SETUP.md` — Meta console checklist
- `docs/TIKTOK_SETUP.md` — TikTok Login Kit + webhooks (separate menu)

## Run

```bash
cp .env.example .env
npm install
npx prisma db push
npm run dev
```

Health: `http://localhost:3001/api/v1/health`

## Key routes

| Route | Purpose |
| --- | --- |
| `/api/v1/lab/businesses` | Lab tenants + branches |
| `/api/v1/integrations/whatsapp/connect` | OAuth or manual connect |
| `/api/v1/whatsapp/conversations` | Shared inbox API |
| `/api/v1/integrations/tiktok/*` | TikTok Login Kit + events |
| `/api/webhooks/tiktok` | TikTok webhook callback |
| `/api/webhooks/whatsapp` | Central Meta webhook |

Frontend: [`whatsapp-meta-test-frontend`](https://github.com/rahulkumarthakur07/whatsapp-meta-test-frontend) → sidebar **Inbox + tenants**.
