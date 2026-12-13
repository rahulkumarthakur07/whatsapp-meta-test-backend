# WhatsApp Meta Test — Backend

Multi-business WhatsApp Cloud API lab.

- One shared webhook (`/webhooks/whatsapp`) for every shop
- Each business connects with Embedded Signup OAuth (or paste token)
- AI chat + TTS: **Inworld only**
- Voice-note STT: **Groq Whisper only**
- Instagram / Gemini / Ollama / Groq chat / Piper are not part of this lab

## Run locally

```bash
cp .env.example .env
npm install
npm run dev
```

Health: `http://localhost:3001/api/whatsapp/health`

## Key routes

| Route | Purpose |
| --- | --- |
| `GET/POST /webhooks/whatsapp` | Meta webhook (routes by `phone_number_id`) |
| `GET/POST /api/businesses` | List / create shops |
| `POST /api/businesses/:id/whatsapp/oauth` | Finish Embedded Signup (`code` + phone/WABA ids) |
| `POST /api/businesses/:id/whatsapp/connect-manual` | Lab paste token |
| `POST /api/whatsapp/simulate-inbound` | Fake inbound without Meta |
| `POST /api/auto-reply` | Inworld + Whisper settings |

## Data on disk

Under `data/` (gitignored):

- `businesses.json` — shops + WhatsApp tokens
- `playground-settings.json` — Meta App ID / secret / Embedded config / public URL
- `chat-memory.json`, `knowledge-document.txt`, `auto-reply-settings.json`

## Frontend

Pair with [`whatsapp-meta-test-frontend`](https://github.com/rahulkumarthakur07/whatsapp-meta-test-frontend) on port 5173.
