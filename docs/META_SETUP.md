# Meta Developer Console setup (lab)

Use **one** Meta app for all Slotani / lab businesses (Embedded Signup).

## Database URL (Render Postgres)

Put the connection string in **one** place only (never in git, never in the frontend):

| Where you run | Which URL | Where to paste |
| --- | --- | --- |
| Your laptop | **External** Database URL | `whatsapp-meta-test-backend/.env` → `DATABASE_URL="postgresql://...?sslmode=require"` |
| Render Web Service (API) | **Internal** Database URL (same region) | Render Dashboard → your backend service → **Environment** → `DATABASE_URL` |

Do not put hostname/user/password in `playgroundSettings`, frontend `.env`, or GitHub.

After setting `DATABASE_URL` locally:

```bash
cd whatsapp-meta-test-backend
npx prisma db push
npm run dev
```

## Checklist

1. Create or open the Meta app (Business type).
2. Add **WhatsApp** product + **Facebook Login for Business**.
3. Create an **Embedded Signup** configuration; copy the **Configuration ID**.
4. App settings → copy **App ID** and **App Secret**.
5. In the lab UI → Playground: paste App ID, App Secret, Embedded Signup config ID.
6. Set a public HTTPS URL (cloudflared / Render) as `PUBLIC_BASE_URL`.
7. WhatsApp → Configuration → Callback URL:
   - `https://YOUR_PUBLIC_HOST/api/webhooks/whatsapp`
   - Verify token = `WHATSAPP_VERIFY_TOKEN`
8. Subscribe webhook fields: `messages`, `message_template_status_update` (and account updates as needed).
9. For local signature testing without Meta, set `WHATSAPP_WEBHOOK_SKIP_SIGNATURE=1` (never in production).

## Connect a shop

1. `POST /api/v1/lab/businesses` (or UI) — create business + main branch.
2. Optional: add more branches `POST /api/v1/lab/businesses/:id/branches`.
3. Embedded Signup → `POST /api/v1/integrations/whatsapp/connect` with `{ businessId, code, wabaId, phoneNumberId, branchId? }`.
4. Assign phone → branch: `POST /api/v1/integrations/whatsapp/phone-numbers/:id/assign-branch`.

## Still requires Meta / business verification

- Production messaging outside the 24h window (templates + approval)
- Display name / business verification
- Higher throughput tiers
- App review for some Login for Business permissions
