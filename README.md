# WhatsApp Meta Test - Backend

Express API for the WhatsApp / Instagram Cloud Lab.

Frontend lives in a separate repo: [whatsapp-meta-test-frontend](https://github.com/rahulkumarthakur07/whatsapp-meta-test-frontend).

## Setup

```bash
cp .env.example .env   # fill Meta / Groq / Gemini / Inworld keys
npm install
npm run dev            # http://localhost:3001
```

Health: `GET /api/whatsapp/health`

## Pair with frontend (local)

```bash
# terminal 1 - this repo
npm run dev

# terminal 2 - frontend repo
cd ../whatsapp-meta-test-frontend
npm install && npm run dev   # http://localhost:5173 (proxies /api → :3001)
```

## Webhooks

Point Meta WhatsApp / Instagram callbacks at this backend:

- `https://YOUR_BACKEND/webhooks/whatsapp`
- `https://YOUR_BACKEND/webhooks/instagram`

```bash
cloudflared tunnel --url http://localhost:3001
# or: ngrok http 3001
```

## Deploy (Render Web Service)

- Runtime: Node
- Build: `npm install`
- Start: `npm start`
- Health: `/api/whatsapp/health`
- Do **not** use a Static Site (no Express → `/api` 404)

Optional: `FRONTEND_DIST=/path/to/frontend/dist` if you want this process to also serve a built UI.

## Inworld / voice

Same as the lab Auto-reply settings:

- `AI_PROVIDER=inworld|groq|gemini|ollama`
- `STT_PROVIDER=groq|inworld`
- `TTS_PROVIDER=auto|local|groq|inworld`
- `INWORLD_API_KEY=` (Base64 Portal credential)
