# Dellivery NDR Rescue — Discovery Document

## 1. Users and Stakeholders
- **Ritu Malhotra** — Head of Last-Mile Operations (pilot sponsor; cares about RTO reduction, rescue rate, cost per rescued shipment < ₹10, and no unauthorized brand promises).
- **Fatima** — NDR Desk Lead (manages the 40-person Gurugram calling team; needs visibility into all chats, instant human takeover, polite abuse handling, and multilingual support).
- **Karan** — TMS Engineer (owns the legacy Transport Management System; enforces 30 req/min rate limit, pagination, `Idempotency-Key` deduplication, and pincode serviceability checks).
- **D2C Brands (2,000+)** — Pay ₹150–₹200 per RTO in two-way freight; strict about no unauthorized discounts or refunds.
- **End Customers** — Receive WhatsApp-style messages in English, Hindi, Hinglish, or Tamil.

## 2. Current Manual Process
A 40-person NDR desk in Gurugram calls customers from a spreadsheet after first-attempt failures (~18% of COD orders). They reach ~35% of customers, often *after* the courier has already marked the shipment for return-to-origin (RTO).

## 3. Business Problem
- ~18% of COD orders fail on the first delivery attempt.
- Only ~35% of NDR customers are reached manually.
- Each RTO costs brands ₹150–₹200 in two-way freight.
- Pilot brands currently experience ~31% RTO rates and are churning.

## 4. Success Metrics
| Metric | Baseline (Assumption) | 4-Week Pilot Target | Measurable in Pilot? |
|---|---|---|---|
| First-attempt NDR contact rate | ~35% (manual calls) | 100% within 30 min | Yes (from NDR & conversation timestamps) |
| Customer response rate | Not tracked | Track & optimize | Yes (conversations with ≥1 customer turn) |
| Re-attempt success rate | Not tracked | > 70% | Yes (TMS shipment outcome after reattempt) |
| Rescue rate | Not tracked | > 50% of contacted | Yes (reattempt + address update + prepaid) |
| RTO rate on pilot brands | ~31% | < 24% | Yes (TMS status at cycle close) |
| Median time to resolution | Hours/days (manual) | < 2 hours | Yes (`resolved_at - initiated_at`) |
| Cost per rescued shipment | Manual desk labor | < ₹10 | Estimate (LLM tokens + messaging assumption) |

## 5. Project Scope (MVP)
- Paginated TMS NDR ingestion with 30 req/min rate limiting, retries, backoff, and idempotent write-backs.
- Multilingual AI conversation agent (English, Hindi, Hinglish, Tamil) with deterministic fallback.
- Structured outcome collection: re-attempt scheduling (validating IST date window and excluding Sundays), address correction (checking pincode serviceability before writing), prepaid switch request, RTO confirmation, opt-out (`STOP`), and polite closure for abusive customers.
- Single reminder for unresponsive customers before handing to ops.
- Immutable shipment timeline and database-persisted conversation state machine.
- Operations dashboard with real DB metrics, shipment table, WhatsApp-style customer chat (`/chat/:conversationId`), and human takeover.
- Mandatory evaluation API hooks (`POST /api/eval/conversations`, `POST /api/eval/conversations/:id/messages`).

## 6. Non-Scope
- Real WhatsApp Business API provisioning (simulated via web chat UI).
- Payment gateway checkout or collecting card/UPI credentials (TMS sends the link).
- Automated refunds, discounts, or compensation.
- Multi-region microservices architecture.

## 7. Operational Risks
- **Unauthorized promises:** Offering discounts or refunds damages brand trust and causes chargebacks. Mitigated by strict prompt rules and deterministic guardrails.
- **Customer spam / legal risk:** Messaging after `STOP` or sending multiple reminders. Mitigated by persistent `OPTED_OUT` status and single-reminder constraint.
- **Double-booked re-attempts:** Couriers get penalized. Mitigated by `Idempotency-Key` headers and reconciliation before retries.
- **Abusive customers:** Handled with calm, brief, polite closure and no escalation of tone.

## 8. Technical Risks
- **TMS instability:** Random 5xx responses, dropped webhooks, and lost write responses. Mitigated by polling, exponential backoff with jitter, and database-backed idempotency records.
- **Rate limit (30 req/min):** Mitigated by an in-process token-bucket / queue rate limiter respecting `Retry-After`.
- **PII exposure to LLM:** Legal strictly forbids phone numbers or full addresses in third-party AI logs. Mitigated by centralized masking before any LLM call or log entry.

## 9. Assumptions
- Average RTO cost is ₹175 (configurable in Settings; client brief quotes ₹150–₹200).
- Re-attempt dates are today through 3 days ahead in IST, excluding Sundays.
- If a customer is unreachable or does not reply after one reminder, the conversation is routed to ops (`HUMAN_ESCALATION`).

## 10. Rollout Considerations
- Start with a single shadow/pilot cohort of brands and enable `ENABLE_EVAL_API=true` only in evaluation environments.
- Monitor rescue rate, TMS write failure rate, and opt-out volume daily.
- Keep human takeover one click away for the Gurugram NDR desk.
