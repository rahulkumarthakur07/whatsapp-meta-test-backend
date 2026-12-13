# Lab auth — Superadmin and Business

This is **lab-only** auth (not Slotani login).

## Roles

| Role | Sees | Can do |
| --- | --- | --- |
| `SUPERADMIN` | All businesses | Create businesses, list all users, manage any tenant |
| `BUSINESS_OWNER` | Own business only | Branches, WhatsApp connect, inbox, invite staff |
| `STAFF` | Own business | Inbox actions (scoped) |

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
| POST | `/api/v1/auth/register-business` | Public (creates owner + business) |
| POST | `/api/v1/auth/bootstrap-superadmin` | Public only if zero superadmins |
| GET | `/api/v1/auth/me` | Bearer |
| GET | `/api/v1/auth/users` | Bearer |
| POST | `/api/v1/auth/admin/businesses` | SUPERADMIN |
| POST | `/api/v1/auth/staff` | BUSINESS_OWNER or SUPERADMIN |

All `/api/v1/lab/*`, integrations, and inbox routes require `Authorization: Bearer <token>`.
Webhooks stay public (Meta signature).

## Frontend

Open the lab UI → login screen.

- **Login** with superadmin or business owner
- **Register business** for self-serve owners
- **Users** menu lists users for your role
