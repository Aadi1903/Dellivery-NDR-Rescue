# TMS Sandbox Integration Findings

Source: `https://d2fx6o52qv8n2b.cloudfront.net/`

## Authentication
- Header: `Authorization: Bearer <key>`
- Create sandbox tenant & key: `POST /v1/sandbox/tenants` with body `{"name": "<tenant-name>"}`
- Each key receives its own isolated copy of the 2,000 NDR events with unique AWB/NDR prefixes.

## Limits & Reliability
- **Rate limit:** 30 requests per minute per key (`429` with `Retry-After` header).
- **Flakiness:** Service returns intermittent `5xx` errors; clients must retry with exponential backoff + jitter.
- **Idempotency:** Write endpoints accept an `Idempotency-Key` header. If omitted, retries can duplicate operations (e.g., double-booked re-attempts).

## Endpoints
| Method | Path | Description |
|---|---|---|
| `GET` | `/v1/ndr?status=open\|closed&page=1&per_page=50` | Paginated NDR events (`next_page` is `null` at end). Supports `?awb=` for single lookup. |
| `GET` | `/v1/shipments/{awb}` | Shipment details, current status, and timeline. |
| `POST` | `/v1/shipments/{awb}/reattempt` | Body: `{"date":"YYYY-MM-DD","slot":"morning\|afternoon\|evening","note":"..."}` |
| `POST` | `/v1/shipments/{awb}/address` | Body: `{"line1":"...","landmark":"...","city":"...","pincode":"..."}` |
| `POST` | `/v1/shipments/{awb}/payment-mode` | Body: `{"mode":"prepaid"}` |
| `POST` | `/v1/shipments/{awb}/rto` | Body: `{"reason":"..."}` |
| `POST` | `/v1/shipments/{awb}/opt-out` | Body: `{}` |
| `GET` | `/v1/pincodes/{pincode}` | Check pincode serviceability before writing an updated address. |
| `POST` | `/v1/webhooks` | Register webhook URL for `ndr.created` events (note: may drop events, so poll anyway). |
| `POST` | `/v1/sandbox/ndr` | Create a fresh NDR for testing: `{"reason_code","language","customer_name"}` |

## Business Rules from Docs & Kick-off
- Re-attempt dates: **today to 3 days ahead (IST)**, **never Sunday**.
- Valid slots: `morning`, `afternoon`, `evening`.
- Always check `GET /v1/pincodes/{pincode}` before calling `POST /v1/shipments/{awb}/address`.
- On `STOP`, immediately call `POST /v1/shipments/{awb}/opt-out` and send no further automated messages.
- If a write returns a timeout/5xx (uncertain outcome), reconcile by checking `GET /v1/shipments/{awb}` before retrying with the **same** `Idempotency-Key`.
