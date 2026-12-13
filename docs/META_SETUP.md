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
5. Facebook Login for Business → **Settings** (Client OAuth):
   - Client OAuth login = Yes
   - Web OAuth login = Yes
   - Enforce HTTPS = Yes
   - Embedded Browser OAuth Login = Yes
   - Use Strict Mode for redirect URIs = Yes
   - Login with the JavaScript SDK = Yes
   - **Allowed Domains for the JavaScript SDK**: `yetiwize.com`
   - **Valid OAuth Redirect URIs**: `https://yetiwize.com/`
   - App Domains (App settings → Basic): `yetiwize.com`
   Server token exchange uses only `client_id` + `client_secret` + `code` (no `redirect_uri`).
6. In the lab UI → Playground: paste App ID, App Secret, Embedded Signup config ID.  
   These are saved in Postgres (`LabPlatformSettings`) so they survive Render redeploys.  
   Secrets are encrypted at rest.
7. Set Public base URL to your API host, e.g. `https://whatsapp-meta-api.onrender.com`.
8. WhatsApp → Configuration → Callback URL:
   - `https://whatsapp-meta-api.onrender.com/api/webhooks/whatsapp`
   - Verify token = `WHATSAPP_VERIFY_TOKEN`
9. Subscribe webhook fields: `messages`, `message_template_status_update` (and account updates as needed).
10. For local signature testing without Meta, set `WHATSAPP_WEBHOOK_SKIP_SIGNATURE=1` (never in production).

## Connect a shop (easy path for owners)

1. Log in as business owner (or register a business).
2. Open **Branches**.
3. Tap **Connect WhatsApp** on a branch.
4. Finish the Meta popup (or use **Connect (lab demo)** when Meta App ID is not set yet).
5. See the phone number on the branch card. Use **Disconnect** to remove it.

You never paste WABA id, Phone Number ID, or access token in the UI.

Server still exchanges the OAuth `code` with `META_APP_SECRET` (never sent to the browser).

Safe config for the button: `GET /api/v1/integrations/whatsapp/embedded-signup-config`.

API equivalent:

1. `POST /api/v1/lab/businesses` (or UI) — create business + main branch.
2. Optional: add more branches `POST /api/v1/lab/businesses/:id/branches`.
3. Embedded Signup → `POST /api/v1/integrations/whatsapp/connect` with `{ businessId, code, wabaId, phoneNumberId, branchId? }`.
4. Disconnect one number: `POST /api/v1/integrations/whatsapp/phone-numbers/:id/disconnect`.

## Still requires Meta / business verification

- Tech Provider / Solution Partner status for production Embedded Signup
- Production messaging outside the 24h window (templates + approval)
- Display name / business verification
- Higher throughput tiers
- App review for some Login for Business permissions
