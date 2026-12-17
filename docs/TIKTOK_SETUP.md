# TikTok lab setup

Separate from WhatsApp.
Use the **TikTok** menu in `whatsapp-meta-test-frontend`.
Do not change Slotani `backend/` / `frontend/` / `mobileApp/` for this track.

## What this lab covers

| Feature | Where |
| --- | --- |
| App credentials (client key / secret) | TikTok → App settings (SUPERADMIN) |
| Login Kit OAuth connect | TikTok → Connect |
| Manual token paste (sandbox) | TikTok → Connect |
| Webhook callback + signature verify | `POST /api/webhooks/tiktok` |
| Webhook event log + simulate inject | TikTok → Webhooks |
| User info `/v2/user/info/` | TikTok → Profile & videos |
| Video list / query | TikTok → Profile & videos |
| `authorization.removed` cleanup | Webhook worker marks connection disconnected |

## Developer Portal checklist

1. Create an app at [TikTok for Developers](https://developers.tiktok.com/doc/getting-started-create-an-app/).
2. Prefer **Sandbox** while testing.
3. Add **Login Kit** (Web) with redirect URI:
   - `{PUBLIC_BASE_URL}/api/v1/integrations/tiktok/oauth/callback`
4. Set Callback URL (webhooks) to:
   - `{PUBLIC_BASE_URL}/api/webhooks/tiktok`
5. Copy Client key + Client secret into the lab TikTok settings UI.
6. Scopes (example): `user.info.basic,user.info.profile` (add video scopes when needed).

Docs:

- Overview: https://developers.tiktok.com/doc/overview/
- Webhooks: https://developers.tiktok.com/doc/webhooks-overview
- Events: https://developers.tiktok.com/doc/webhooks-events
- Login Kit Web: https://developers.tiktok.com/doc/login-kit-web

## Local env (optional)

See `.env.example`:

- `TIKTOK_CLIENT_KEY` / `TIKTOK_CLIENT_SECRET`
- `TIKTOK_WEBHOOK_SKIP_SIGNATURE=1` for local inject without HMAC
- `LAB_FRONTEND_ORIGIN=https://yetiwize.com` (fallback OAuth browser return)
- Prefer UI: **TikTok → App settings → Frontend return URL** (saved in DB; wins over request/env)

## API surface

- `GET/PATCH /api/v1/integrations/tiktok/settings` (SUPERADMIN)
- `GET /api/v1/integrations/tiktok/config`
- `POST /api/v1/integrations/tiktok/oauth/start`
- `GET /api/v1/integrations/tiktok/oauth/callback` (public browser redirect)
- `POST /api/v1/integrations/tiktok/connect-manual`
- `GET /api/v1/integrations/tiktok/status`
- `GET /api/v1/integrations/tiktok/events`
- `POST /api/v1/integrations/tiktok/events/simulate` (SUPERADMIN)
- `POST /api/webhooks/tiktok` (TikTok → lab)

## Prisma models

- `TikTokAppConfig` (singleton credentials)
- `TikTokIntegration` (per business open_id + encrypted tokens)
- `TikTokWebhookEvent` (deduped event log)
