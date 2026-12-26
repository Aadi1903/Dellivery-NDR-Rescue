# Dellivery NDR Rescue — Full-Stack AI Agent MVP

A production-style MVP built for the **Dellivery NDR Rescue** hackathon challenge.

## Project Structure
- `/client` — React + TypeScript + Vite + Tailwind + Recharts + Lucide operations dashboard and WhatsApp-style customer chat (`/chat/:conversationId`).
- `/server` — Node.js + Express + TypeScript backend, TMS adapter (30 req/min rate limiter, retries, exponential backoff, idempotency, reconciliation), multilingual conversation engine, and mandatory Evaluation API.
- `/prisma` — PostgreSQL schema (`schema.prisma`) and seed script (`seed.ts`) reading the real `pilot_pack/ndr_events.jsonl`.
- `/docs` — `discovery.md`, `tms-integration.md`, and `api.md`.
- `/pilot_pack` — Official Dellivery pilot pack (2,000 NDR events, 300 sample conversations, client brief, kick-off transcript).

## Quick Start (Local)
1. Copy `.env.example` to `.env` and fill in `DATABASE_URL` and `TMS_API_KEY` (optional `GEMINI_API_KEY`).
2. Start PostgreSQL (or run `docker compose up -d postgres`).
3. Install dependencies:
   ```bash
   npm install
   ```
4. Generate Prisma client, push schema, and seed the 2,000 pilot NDR events:
   ```bash
   npm run db:generate
   npm run db:push
   npm run db:seed
   ```
5. Run backend and frontend in separate terminals:
   ```bash
   npm run dev
   npm run dev:client
   ```
6. Run automated tests:
   ```bash
   npm test
   ```
7. Build for production:
   ```bash
   npm run build
   ```

## Deploying on Render
The `render.yaml` blueprint deploys the API, PostgreSQL database, and Docker-based frontend. The API initializes and seeds the database on startup. The frontend's Nginx config proxies `/api` requests to `BACKEND_URL`; the blueprint sets this to the API's Render private hostname. If deploying the frontend separately, set `BACKEND_URL` to `http://<api-private-hostname>:10000` in the frontend service environment and redeploy. Do not use `backend` as the hostname outside Docker Compose. The Docker image defaults to the Render API hostname; Docker Compose overrides it with `http://backend:4000`.

## Evaluation API
When `ENABLE_EVAL_API=true`:
- `POST /api/eval/conversations` `{ "awb": "...", "tms_api_key": "..." }`
- `POST /api/eval/conversations/:id/messages` `{ "text": "..." }`

Both endpoints share the exact same conversation state machine, safety rules, and idempotent TMS write-back pipeline as the customer chat UI.

## Key Environment Variables
| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `postgresql://...` | PostgreSQL connection string |
| `TMS_BASE_URL` | `https://d2fx6o52qv8n2b.cloudfront.net` | TMS sandbox base URL |
| `TMS_API_KEY` | `""` | Bearer token from `POST /v1/sandbox/tenants` |
| `GEMINI_API_KEY` | `""` | Optional Gemini API key (deterministic engine works without it) |
| `ENABLE_EVAL_API` | `true` | Enables `/api/eval/*` test hooks |
| `RTO_COST_INR` | `175` | Estimated RTO cost per shipment for savings KPI |
| `REMINDER_DELAY_MINUTES` | `30` | Configurable single-reminder delay |
