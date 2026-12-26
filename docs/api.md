# Dellivery Rescue — API Documentation

## Public Health & Eval Endpoints
- `GET /api/health` — Returns API and database health.
- `POST /api/eval/conversations` (when `ENABLE_EVAL_API=true`)
  - Request: `{ "awb": "SHIPMENT_AWB", "tms_api_key": "TMS_API_KEY" }`
  - Response: `{ "conversation_id": "...", "messages": [{ "text": "..." }] }`
- `POST /api/eval/conversations/:id/messages` (when `ENABLE_EVAL_API=true`)
  - Request: `{ "text": "Customer message" }`
  - Response: `{ "messages": [{ "text": "..." }] }`

## Public Customer Chat Endpoints
- `GET /api/chat/:conversationId` — Returns conversation state, shipment context, and messages.
- `POST /api/chat/:conversationId/messages` — Sends a customer message through the same agent engine.

## Protected Operations Endpoints (`Authorization: Bearer <jwt>`)
- `POST /api/auth/login` — Authenticates demo ops user and returns JWT.
- `GET /api/dashboard/metrics` — Live KPIs, chart data, and recent timeline events.
- `GET /api/shipments?search=&reason=&status=&page=1&limit=20` — Paginated, masked shipment list.
- `GET /api/shipments/:id` — Detailed shipment with NDR events, conversations, timeline, and TMS writes.
- `GET /api/conversations` — Active conversations list.
- `POST /api/conversations/:id/takeover` — Pauses AI and activates human takeover.
- `POST /api/conversations/:id/resume` — Resumes AI responses.
- `POST /api/conversations/:id/operator-message` — Sends operator reply or internal note.
- `GET /api/settings/brands` — Lists brand configurations.
- `POST /api/tms/sync` — Triggers paginated NDR sync from TMS sandbox.
