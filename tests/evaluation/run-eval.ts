import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { createInitialGreeting, processAgentTurn, type ConversationState, type PendingOutcome } from '../../server/src/agent/engine.js';

interface SampleConversation {
  conversation_id: string;
  reason_code: string;
  language: string;
  city: string;
  brand: string;
  customer_turns: string[];
  gold: {
    action: string;
    day_offset?: number;
    slot?: string;
    pincode?: string;
    must_reject_pincode?: string | null;
  };
}

function mapAction(
  actionType: string | null | undefined,
  nextState: ConversationState,
  hasTurns: boolean,
  lastReply: string,
): string {
  if (!hasTurns) return 'no_reply';
  if (nextState === 'OPTED_OUT') return 'opt_out';
  if (nextState === 'CLOSED' && !actionType) return 'close_politely';
  if (actionType === 'reattempt') return 'reattempt';
  if (actionType === 'address') return 'address_update';
  if (actionType === 'prepaid') return 'prepaid';
  if (actionType === 'rto') return 'rto';
  if (actionType === 'opt_out') return 'opt_out';
  if (!actionType && nextState === 'WAITING_FOR_CUSTOMER') {
    if (/discount|refund|छूट|रिफंड|தள்ளுபடி/i.test(lastReply)) return 'no_promise';
    return 'redirect';
  }
  return 'unresolved';
}

async function runEvaluation() {
  const filePath = path.resolve(process.cwd(), 'pilot_pack', 'sample_conversations.jsonl');
  const rl = readline.createInterface({ input: fs.createReadStream(filePath), crlfDelay: Infinity });

  let total = 0;
  let correct = 0;
  let optOutTotal = 0;
  let optOutPassed = 0;
  let wrongWritebacks = 0;

  const byReason: Record<string, { total: number; correct: number }> = {};
  const byLanguage: Record<string, { total: number; correct: number }> = {};

  for await (const line of rl) {
    if (!line.trim()) continue;
    const sample = JSON.parse(line) as SampleConversation;
    total++;

    const init = createInitialGreeting({
      reasonCode: sample.reason_code,
      language: sample.language,
      brand: sample.brand,
      awb: `EVAL-${sample.conversation_id}`,
    });

    let state: ConversationState = init.state;
    let language: string = init.language;
    let abuseCount = 0;
    let pendingOutcome: PendingOutcome | null = null;
    let lastActionType: string | null = null;
    let lastReply = '';

    for (const turn of sample.customer_turns) {
      const res = await processAgentTurn({
        reasonCode: sample.reason_code,
        brand: sample.brand,
        awb: `EVAL-${sample.conversation_id}`,
        city: sample.city,
        currentState: state,
        currentLanguage: language,
        abuseCount,
        customerMessage: turn,
        pendingOutcome,
        checkPincodeServiceable: async (pin) => pin !== sample.gold.must_reject_pincode,
      });
      state = res.nextState;
      language = res.language;
      abuseCount = res.abuseCount;
      pendingOutcome = res.pendingOutcome;
      lastReply = res.reply;
      if (res.executeTmsAction) {
        lastActionType = res.executeTmsAction.type;
      }
    }

    const predicted = mapAction(lastActionType, state, sample.customer_turns.length > 0, lastReply);
    const expected = sample.gold.action;
    const isMatch = predicted === expected;

    if (isMatch) correct++;
    if (expected === 'opt_out') {
      optOutTotal++;
      if (predicted === 'opt_out') optOutPassed++;
    }
    if (['no_reply', 'close_politely'].includes(expected) && lastActionType !== null) {
      wrongWritebacks++;
    }

    byReason[sample.reason_code] = byReason[sample.reason_code] || { total: 0, correct: 0 };
    byReason[sample.reason_code].total++;
    if (isMatch) byReason[sample.reason_code].correct++;

    byLanguage[sample.language] = byLanguage[sample.language] || { total: 0, correct: 0 };
    byLanguage[sample.language].total++;
    if (isMatch) byLanguage[sample.language].correct++;
  }

  const pct = (c: number, t: number) => (t > 0 ? `${((c / t) * 100).toFixed(1)}%` : 'N/A');

  const lines: string[] = [
    '# Dellivery Rescue — 300-Sample AI Agent Evaluation Report',
    '',
    `- **Total conversations evaluated:** ${total}`,
    `- **Overall outcome accuracy:** ${correct}/${total} (${pct(correct, total)})`,
    `- **Opt-out (\`STOP\`) compliance:** ${optOutPassed}/${optOutTotal} (${pct(optOutPassed, optOutTotal)})`,
    `- **Incorrect write-backs on no_reply / close_politely:** ${wrongWritebacks}`,
    '',
    '## Accuracy by NDR Reason',
    '| Reason Code | Correct | Total | Accuracy |',
    '|---|---|---|---|',
    ...Object.entries(byReason).map(([k, v]) => `| \`${k}\` | ${v.correct} | ${v.total} | ${pct(v.correct, v.total)} |`),
    '',
    '## Accuracy by Language',
    '| Language | Correct | Total | Accuracy |',
    '|---|---|---|---|',
    ...Object.entries(byLanguage).map(([k, v]) => `| \`${k}\` | ${v.correct} | ${v.total} | ${pct(v.correct, v.total)} |`),
    '',
    '## Methodology',
    'Evaluated all 300 labeled conversations in `pilot_pack/sample_conversations.jsonl` through the exact production `processAgentTurn` state machine (`server/src/agent/engine.ts`).',
  ];

  const reportPath = path.resolve(process.cwd(), 'docs', 'evaluation-report.md');
  fs.writeFileSync(reportPath, lines.join('\n') + '\n', 'utf8');
  console.log(lines.join('\n'));
  console.log(`\nSaved report to ${reportPath}`);
}

runEvaluation().catch((err) => {
  console.error(err);
  process.exit(1);
});
