# Lab auth — Superadmin and Business

This is **lab-only** auth (not Slotani login).

## Roles

| Role | Sees | Can do |
| --- | --- | --- |
| `SUPERADMIN` | All businesses | Full lab: playground, users, global AI keys, events, every inbox, simulate inbound |
| `BUSINESS_OWNER` | Own business only | Dashboard (prompt/modes), Branches (add + one-click WhatsApp), Inbox (chats only), AI activity |
| `STAFF` | Own business | Branches / Inbox / AI activity (scoped); same home dashboard when linked |

Owners do **not** create businesses (already created at register), and do not see playground Meta secrets, global AI keys, or other tenants.

Owner nav: Dashboard · Branches · Inbox · AI activity.

Per-business AI fields: `LabBusiness.systemPrompt`, `responseMode` (`text` \| `voice` \| `both`), `autoReplyEnabled`.

API: `GET/PATCH /api/v1/lab/businesses/:id/settings`.

## Setup

In `whatsapp-meta-test-backend/.env` (and Render Environment):

```bash
LAB_JWT_SECRET=long-random-string
LAB_SUPERADMIN_EMAIL=admin@example.com
LAB_SUPERADMIN_PASSWORD=min-8-chars
LAB_SUPERADMIN_NAME=Lab Super Admin
```

On boot, if no SUPERADMIN exists, the server creates one from those env vars.

Or use the UI **First superadmin** once (`POST /api/v1/auth/bootstrap-superadmin`).

## API

| Method | Path | Auth |
| --- | --- | --- |
| POST | `/api/v1/auth/login` | Public |
| POST | `/api/v1/auth/dev-login` | Public when `LAB_ALLOW_DEV_LOGIN` is on (default). Body `{ "role": "admin" \| "business" }` |
| GET | `/api/v1/auth/dev-login-status` | Public - whether one-click login is enabled |
| POST | `/api/v1/auth/register-business` | Public (creates owner + business) |
| POST | `/api/v1/auth/bootstrap-superadmin` | Public only if zero superadmins |

### Testing shortcuts

Login screen buttons **Login as admin** / **Login as business** call `POST /api/v1/auth/dev-login`.

- Admin → first SUPERADMIN (seeds from `LAB_SUPERADMIN_*` if needed)
- Business → first BUSINESS_OWNER, or creates `demo-owner@lab.local` / Demo Cafe

Set `LAB_ALLOW_DEV_LOGIN=0` on Render when you want these off.
| GET | `/api/v1/auth/me` | Bearer |
| GET | `/api/v1/auth/users` | Bearer |
| POST | `/api/v1/auth/admin/businesses` | SUPERADMIN |
| POST | `/api/v1/auth/staff` | BUSINESS_OWNER or SUPERADMIN |

All `/api/v1/lab/*`, integrations, and inbox routes require `Authorization: Bearer <token>`.
Webhooks stay public (Meta signature).

## CORS

The lab frontend sends `Authorization` + `X-Lab-Public-Origin` on authenticated calls.
Backend `cors.allowedHeaders` in `index.js` must allow both (plus `Content-Type`).
If login works but `/me` / `/config` / `/businesses` show browser CORS errors, the allowlist is missing `Authorization` - redeploy backend after fixing.

## Frontend

Open the lab UI → login screen.

- **Login** with superadmin or business owner
- **Register business** for self-serve owners
- After login: Superadmin lands on **Admin overview**; owners land on **Your dashboard** (`home`)
- Owner nav: Dashboard · Inbox · Chat · AI activity
- Admin nav: Overview · All inboxes · Users · Playground · Global AI keys · Events · legacy tools
- Owner UI: `whatsapp-meta-test-frontend/src/ownerDashboard.ts`
