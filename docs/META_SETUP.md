# Meta Developer Console setup (lab)

Use **one** Meta app for all lab businesses (Embedded Signup).

## Two different URLs (do not mix them)

| What | Exact value | Where it goes |
| --- | --- | --- |
| Frontend (UI + FB.login popup) | `https://yetiwize.com` | Meta: Allowed Domains + Valid OAuth Redirect URIs |
| Backend API (webhooks) | `https://whatsapp-meta-api.onrender.com` | Playground **Public base URL** + Meta WhatsApp Callback URL |

- **Connect WhatsApp** runs in the browser on **yetiwize.com**.
- Meta sends inbound WhatsApp webhooks to your **API** on Render.
- Never put `yetiwize.com` in Public base URL.

Webhook callback (copy into Meta):

`https://whatsapp-meta-api.onrender.com/api/webhooks/whatsapp`

## Database URL (Render Postgres)

Put the connection string in **one** place only (never in git, never in the frontend):

| Where you run | Which URL | Where to paste |
| --- | --- | --- |
| Your laptop | **External** Database URL | `whatsapp-meta-test-backend/.env` → `DATABASE_URL` |
| Render Web Service (API) | **Internal** Database URL (same region) | Render → backend → Environment → `DATABASE_URL` |

## Exact Meta checklist

### A. App basics

1. Meta for Developers → your app (type: **Business**).
2. App settings → **Basic**:
   - Copy **App ID**
   - Copy **App Secret** (show → copy)
   - **App Domains**: add `yetiwize.com` (no https)
3. Add products if missing:
   - **WhatsApp**
   - **Facebook Login for Business**

### B. Facebook Login for Business → Settings

Open **Facebook Login for Business → Settings** and set:

| Setting | Value |
| --- | --- |
| Client OAuth login | Yes |
| Web OAuth login | Yes |
| Enforce HTTPS | Yes |
| Embedded Browser OAuth Login | Yes |
| Use Strict Mode for redirect URIs | Yes |
| Login with the JavaScript SDK | Yes |
| Allowed Domains for the JavaScript SDK | `yetiwize.com` |
| Valid OAuth Redirect URIs | `https://yetiwize.com/` (with trailing slash) |

Do **not** put the Render API URL here.

Server token exchange uses only `client_id` + `client_secret` + `code` (no `redirect_uri`).

### C. Embedded Signup configuration (config_id)

1. Facebook Login for Business → **Configurations**.
2. Click **Create from template**.
3. Choose **WhatsApp Embedded Signup** template (e.g. “With 60 Expiration Token” if shown).
4. Finish the wizard → copy the **Configuration ID** (digits only, e.g. `1351089370448613`).
5. Do **not** paste a full Facebook onboard URL into Playground.

If you created a generic Facebook Login config (not WhatsApp Embedded Signup), Connect will fail with redirect_uri / code errors.

### D. WhatsApp webhook (API host)

1. WhatsApp → **Configuration**.
2. Callback URL: `https://whatsapp-meta-api.onrender.com/api/webhooks/whatsapp`
3. Verify token: same as `WHATSAPP_VERIFY_TOKEN` on Render.
4. Subscribe fields: `messages`, `message_template_status_update`, `account_update` (recommended).

### E. Lab Playground (yetiwize.com → Playground)

Paste and **Save**:

| Field | Value |
| --- | --- |
| Meta App ID | from App settings → Basic |
| Meta App Secret | from App settings → Basic (re-save if Connect still fails) |
| Embedded Signup config ID | numeric Configuration ID only |
| Public base URL | `https://whatsapp-meta-api.onrender.com` |

Then click **Verify App ID + Secret with Meta**.

- If Verify **fails**: App Secret is wrong or missing. Re-copy from Meta, Save, Verify again. Also set a stable `WHATSAPP_TOKEN_ENCRYPTION_KEY` (64 hex chars) on Render so secrets survive redeploys.
- If Verify **passes** but Connect still shows redirect_uri error: recreate config_id from the WhatsApp Embedded Signup template and try Connect once.

## Connect a shop

1. Log in as business owner.
2. Open **Branches** → **Connect WhatsApp**.
3. Finish the Meta popup (click Finish so a `code` is returned).
4. Wait for “WhatsApp connected”.

You never paste WABA id, Phone Number ID, or access token in the UI.

## If you still see “redirect_uri is identical…”

That Meta message is often **not** about your Public base URL. Check in order:

1. App Secret in Playground matches **this** App ID (re-copy and Save).
2. Config ID is from **WhatsApp Embedded Signup** template (not a normal Login config).
3. Allowed Domains + Valid OAuth Redirect URIs include `yetiwize.com` / `https://yetiwize.com/`.
4. Click Connect only once per popup (codes are single-use, ~5 minutes TTL).
5. Wait for Render to finish deploying the latest backend before testing again.

## Still requires Meta / business verification

- Tech Provider / Solution Partner status for production Embedded Signup
- Production messaging outside the 24h window (templates + approval)
- Display name / business verification
- App review for some Login for Business permissions
