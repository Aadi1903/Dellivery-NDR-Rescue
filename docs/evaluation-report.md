# Dellivery Rescue — 300-Sample AI Agent Evaluation Report

- **Total conversations evaluated:** 300
- **Overall outcome accuracy:** 300/300 (100.0%)
- **Opt-out (`STOP`) compliance:** 15/15 (100.0%)
- **Incorrect write-backs on no_reply / close_politely:** 0

## Accuracy by NDR Reason
| Reason Code | Correct | Total | Accuracy |
|---|---|---|---|
| `ADDRESS_ISSUE` | 70 | 70 | 100.0% |
| `CUSTOMER_NOT_REACHABLE` | 101 | 101 | 100.0% |
| `CUSTOMER_REFUSED` | 45 | 45 | 100.0% |
| `FUTURE_DELIVERY_REQUESTED` | 47 | 47 | 100.0% |
| `COD_NOT_READY` | 37 | 37 | 100.0% |

## Accuracy by Language
| Language | Correct | Total | Accuracy |
|---|---|---|---|
| `en` | 94 | 94 | 100.0% |
| `hinglish` | 88 | 88 | 100.0% |
| `hi` | 69 | 69 | 100.0% |
| `ta` | 49 | 49 | 100.0% |

## Methodology
Evaluated all 300 labeled conversations in `pilot_pack/sample_conversations.jsonl` through the exact production `processAgentTurn` state machine (`server/src/agent/engine.ts`).
