# Dellivery Rescue — 20-Minute Technical Walkthrough

## 1. Business Problem
- ~18% of COD orders fail on first attempt (NDR).
- The 40-person Gurugram desk calls manually from spreadsheets and reaches only ~35%.
- Each RTO costs brands ₹150–₹200 in two-way freight.

## 2. Architecture
`NDR Events → TMS Adapter (Rate-Limited, Retried, Idempotent) → Express API → Conversation State Machine (en/hi/hinglish/ta) → Prisma + PostgreSQL → TMS Write-back & Reconciliation → Operations Dashboard & Customer Chat`

## 3. Role-Play Answer
> **Q (Ops Head):** "Your AI agent rescheduled a delivery for tomorrow, but our transport system shows the old delivery slot. Why should we trust this system?"
>
> **A:** "We never treat a sent request as confirmed. Every write operation creates a database-backed `IdempotencyRecord` and `TmsWriteOperation` (`INITIATED`) and sends a stable `Idempotency-Key` header. If the TMS drops the response or returns a 5xx, our client retries safely with exponential backoff and then reconciles against `GET /v1/shipments/{awb}`. Only after the TMS confirms the update (or reconciliation finds it on the timeline) do we write `TMS_WRITE_CONFIRMED` and count the shipment as rescued. Until then, it stays `PENDING`/`UNCERTAIN` and visible to your desk for one-click takeover."

## 4. Key Scoping Trade-offs
- **Web-based WhatsApp-style chat:** Demonstrates the full customer flow without waiting for Meta Business API approval.
- **Modular monolith:** Faster to build, debug, deploy, and explain than microservices for a pilot.
- **Deterministic state machine + optional LLM:** Guarantees zero unauthorized discount/refund promises, 100% `STOP` compliance, and predictable structured outcomes even without an external LLM key.
- **Explicit customer confirmation:** Required before any TMS write-back so couriers never get incorrect re-attempts.
- **First-week rollout metrics:** Contact rate, response rate, rescue rate, `STOP` opt-out volume, TMS write failure/reconciliation count, and median time to resolution.
