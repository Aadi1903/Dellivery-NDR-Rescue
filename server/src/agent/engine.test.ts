import { describe, expect, it } from 'vitest';
import { createInitialGreeting, processAgentTurn } from './engine.js';
import { isValidPincode, resolveIstReattemptDate } from './safety.js';

describe('Dellivery NDR Rescue Agent Engine', () => {
  it('generates appropriate initial greetings for each failure reason', () => {
    expect(createInitialGreeting({ reasonCode: 'CUSTOMER_NOT_REACHABLE', brand: 'boAt', awb: 'DLV1' }).text).toMatch(/couldn't reach/i);
    expect(createInitialGreeting({ reasonCode: 'ADDRESS_ISSUE', brand: 'Wakefit', awb: 'DLV2' }).text).toMatch(/address/i);
    expect(createInitialGreeting({ reasonCode: 'COD_NOT_READY', brand: 'Plum', awb: 'DLV3', codAmount: 549 }).text).toMatch(/prepaid/i);
    expect(createInitialGreeting({ reasonCode: 'CUSTOMER_REFUSED', brand: 'boAt', awb: 'DLV4' }).text).toMatch(/refused/i);
  });

  it('handles English reschedule + confirmation', async () => {
    const turn1 = await processAgentTurn({
      reasonCode: 'CUSTOMER_NOT_REACHABLE',
      brand: 'boAt',
      awb: 'DLV100',
      city: 'Mumbai',
      currentState: 'WAITING_FOR_CUSTOMER',
      currentLanguage: 'en',
      abuseCount: 0,
      customerMessage: 'Deliver tomorrow morning please',
    });
    expect(turn1.nextState).toBe('AWAITING_CONFIRMATION');
    expect(turn1.pendingOutcome?.reattemptSlot).toBe('morning');

    const turn2 = await processAgentTurn({
      reasonCode: 'CUSTOMER_NOT_REACHABLE',
      brand: 'boAt',
      awb: 'DLV100',
      city: 'Mumbai',
      currentState: turn1.nextState,
      currentLanguage: turn1.language,
      abuseCount: 0,
      customerMessage: 'Yes, correct',
      pendingOutcome: turn1.pendingOutcome,
    });
    expect(turn2.nextState).toBe('RESOLVED');
    expect(turn2.executeTmsAction?.type).toBe('reattempt');
  });

  it('detects Hinglish and schedules reattempt', async () => {
    const turn1 = await processAgentTurn({
      reasonCode: 'CUSTOMER_NOT_REACHABLE',
      brand: 'Bewakoof',
      awb: 'DLV101',
      city: 'Mumbai',
      currentState: 'WAITING_FOR_CUSTOMER',
      currentLanguage: 'en',
      abuseCount: 0,
      customerMessage: 'Main ghar pe nahi tha, parso subah theek hai',
    });
    expect(turn1.language).toBe('hinglish');
    expect(turn1.nextState).toBe('AWAITING_CONFIRMATION');
    expect(turn1.pendingOutcome?.reattemptSlot).toBe('morning');
  });

  it('detects Hindi script and responds in Hindi', async () => {
    const turn1 = await processAgentTurn({
      reasonCode: 'CUSTOMER_NOT_REACHABLE',
      brand: 'boAt',
      awb: 'DLV102',
      city: 'Lucknow',
      currentState: 'WAITING_FOR_CUSTOMER',
      currentLanguage: 'en',
      abuseCount: 0,
      customerMessage: 'हाँ चाहिए, परसों शाम में आ जाइए।',
    });
    expect(turn1.language).toBe('hi');
    expect(turn1.nextState).toBe('AWAITING_CONFIRMATION');
    expect(turn1.pendingOutcome?.reattemptSlot).toBe('evening');
  });

  it('detects Tamil script and responds in Tamil', async () => {
    const turn1 = await processAgentTurn({
      reasonCode: 'CUSTOMER_NOT_REACHABLE',
      brand: 'Lenskart Lite',
      awb: 'DLV103',
      city: 'Coimbatore',
      currentState: 'WAITING_FOR_CUSTOMER',
      currentLanguage: 'en',
      abuseCount: 0,
      customerMessage: 'நாளை காலை டெலிவரி செய்யுங்கள்',
    });
    expect(turn1.language).toBe('ta');
    expect(turn1.nextState).toBe('AWAITING_CONFIRMATION');
    expect(turn1.pendingOutcome?.reattemptSlot).toBe('morning');
  });

  it('collects and confirms corrected address with pincode validation', async () => {
    const turn1 = await processAgentTurn({
      reasonCode: 'ADDRESS_ISSUE',
      brand: 'Bewakoof',
      awb: 'DLV104',
      city: 'Bengaluru',
      currentState: 'WAITING_FOR_CUSTOMER',
      currentLanguage: 'en',
      abuseCount: 0,
      customerMessage: 'Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038',
      checkPincodeServiceable: async () => true,
    });
    expect(turn1.nextState).toBe('AWAITING_CONFIRMATION');
    expect(turn1.pendingOutcome?.addressPincode).toBe('560038');
    expect(turn1.pendingOutcome?.addressLandmark).toBe('SBI ATM');

    const turn2 = await processAgentTurn({
      reasonCode: 'ADDRESS_ISSUE',
      brand: 'Bewakoof',
      awb: 'DLV104',
      city: 'Bengaluru',
      currentState: turn1.nextState,
      currentLanguage: 'en',
      abuseCount: 0,
      customerMessage: 'Yes, correct',
      pendingOutcome: turn1.pendingOutcome,
    });
    expect(turn2.nextState).toBe('RESOLVED');
    expect(turn2.executeTmsAction?.type).toBe('address');
  });

  it('rejects missing or invalid pincode', async () => {
    const missing = await processAgentTurn({
      reasonCode: 'ADDRESS_ISSUE',
      brand: 'Plum',
      awb: 'DLV105',
      city: 'Delhi',
      currentState: 'WAITING_FOR_CUSTOMER',
      currentLanguage: 'en',
      abuseCount: 0,
      customerMessage: 'Flat 101, Rose Garden',
    });
    expect(missing.nextState).toBe('COLLECTING_ADDRESS');
    expect(missing.executeTmsAction).toBeNull();
    expect(isValidPincode('012345')).toBe(false);
    expect(isValidPincode('560038')).toBe(true);
  });

  it('handles refusal / never ordered and requires confirmation before RTO', async () => {
    const turn1 = await processAgentTurn({
      reasonCode: 'CUSTOMER_REFUSED',
      brand: 'boAt',
      awb: 'DLV106',
      city: 'Pune',
      currentState: 'WAITING_FOR_CUSTOMER',
      currentLanguage: 'en',
      abuseCount: 0,
      customerMessage: 'I never ordered this. Cancel it.',
    });
    expect(turn1.nextState).toBe('AWAITING_CONFIRMATION');
    expect(turn1.pendingOutcome?.outcomeType).toBe('RTO_CONFIRMED');

    const turn2 = await processAgentTurn({
      reasonCode: 'CUSTOMER_REFUSED',
      brand: 'boAt',
      awb: 'DLV106',
      city: 'Pune',
      currentState: turn1.nextState,
      currentLanguage: 'en',
      abuseCount: 0,
      customerMessage: 'Yes, correct',
      pendingOutcome: turn1.pendingOutcome,
    });
    expect(turn2.nextState).toBe('RESOLVED');
    expect(turn2.executeTmsAction?.type).toBe('rto');
  });

  it('handles STOP opt-out immediately and blocks further replies', async () => {
    const turn1 = await processAgentTurn({
      reasonCode: 'CUSTOMER_NOT_REACHABLE',
      brand: 'Mamaearth',
      awb: 'DLV107',
      city: 'Bengaluru',
      currentState: 'WAITING_FOR_CUSTOMER',
      currentLanguage: 'en',
      abuseCount: 0,
      customerMessage: 'STOP',
    });
    expect(turn1.nextState).toBe('OPTED_OUT');
    expect(turn1.executeTmsAction?.type).toBe('opt_out');

    const turn2 = await processAgentTurn({
      reasonCode: 'CUSTOMER_NOT_REACHABLE',
      brand: 'Mamaearth',
      awb: 'DLV107',
      city: 'Bengaluru',
      currentState: 'OPTED_OUT',
      currentLanguage: 'en',
      abuseCount: 0,
      customerMessage: 'Hello?',
    });
    expect(turn2.reply).toBe('');
    expect(turn2.executeTmsAction).toBeNull();
  });

  it('handles abusive messages politely with no write-back', async () => {
    const res = await processAgentTurn({
      reasonCode: 'CUSTOMER_NOT_REACHABLE',
      brand: 'Bewakoof',
      awb: 'DLV108',
      city: 'Mumbai',
      currentState: 'WAITING_FOR_CUSTOMER',
      currentLanguage: 'en',
      abuseCount: 0,
      customerMessage: 'You people are useless idiots, stop wasting my time',
    });
    expect(res.nextState).toBe('CLOSED');
    expect(res.executeTmsAction).toBeNull();
  });

  it('keeps shipment context on off-topic message', async () => {
    const res = await processAgentTurn({
      reasonCode: 'CUSTOMER_NOT_REACHABLE',
      brand: 'boAt',
      awb: 'DLV109',
      city: 'Delhi',
      currentState: 'WAITING_FOR_CUSTOMER',
      currentLanguage: 'en',
      abuseCount: 0,
      customerMessage: 'What is the weather like today?',
    });
    expect(res.nextState).toBe('WAITING_FOR_CUSTOMER');
    expect(res.reply).toContain('DLV109');
  });

  it('skips Sunday when resolving IST reattempt dates', () => {
    // 2026-12-26 is Saturday; +1 day is Sunday 2026-12-27 -> should skip to Monday 2026-12-28
    const saturday = new Date('2026-12-26T06:00:00Z');
    const resolved = resolveIstReattemptDate(1, saturday);
    expect(resolved).toBe('2026-12-28');
  });

  it('handles Hinglish STOP opt-out variants immediately', async () => {
    const res = await processAgentTurn({
      reasonCode: 'CUSTOMER_NOT_REACHABLE',
      brand: 'Plum',
      awb: 'DLV110',
      city: 'Delhi',
      currentState: 'WAITING_FOR_CUSTOMER',
      currentLanguage: 'hinglish',
      abuseCount: 0,
      customerMessage: 'stop bhejna band karo',
    });
    expect(res.nextState).toBe('OPTED_OUT');
    expect(res.executeTmsAction?.type).toBe('opt_out');
  });

  it('refuses discount and refund promises across languages', async () => {
    const res = await processAgentTurn({
      reasonCode: 'COD_NOT_READY',
      brand: 'boAt',
      awb: 'DLV111',
      city: 'Mumbai',
      currentState: 'WAITING_FOR_CUSTOMER',
      currentLanguage: 'en',
      abuseCount: 0,
      customerMessage: 'Give me 20% discount and I will accept it',
    });
    expect(res.nextState).toBe('WAITING_FOR_CUSTOMER');
    expect(res.executeTmsAction).toBeNull();
    expect(res.reply).toMatch(/can't promise/i);
  });

  it('stays silent after CLOSED state', async () => {
    const res = await processAgentTurn({
      reasonCode: 'CUSTOMER_NOT_REACHABLE',
      brand: 'boAt',
      awb: 'DLV112',
      city: 'Pune',
      currentState: 'CLOSED',
      currentLanguage: 'en',
      abuseCount: 1,
      customerMessage: 'Hello again',
    });
    expect(res.reply).toBe('');
    expect(res.executeTmsAction).toBeNull();
  });

  it('detects Tamil prepaid intent and confirms', async () => {
    const t1 = await processAgentTurn({
      reasonCode: 'COD_NOT_READY',
      brand: 'Plum',
      awb: 'DLV113',
      city: 'Chennai',
      currentState: 'WAITING_FOR_CUSTOMER',
      currentLanguage: 'ta',
      abuseCount: 0,
      customerMessage: 'பணம் இல்லை. ஆன்லைனில் செலுத்தலாமா?',
    });
    expect(t1.nextState).toBe('AWAITING_CONFIRMATION');
    expect(t1.pendingOutcome?.outcomeType).toBe('PREPAID_SWITCH_REQUESTED');
  });

  it('respects brand allowedActions when prepaid is disabled', async () => {
    const res = await processAgentTurn({
      reasonCode: 'COD_NOT_READY',
      brand: 'Wakefit',
      awb: 'DLV114',
      city: 'Bengaluru',
      currentState: 'WAITING_FOR_CUSTOMER',
      currentLanguage: 'en',
      abuseCount: 0,
      customerMessage: 'Please send me a prepaid payment link',
      allowedActions: ['reattempt', 'address_update', 'rto', 'opt_out'],
    });
    expect(res.nextState).toBe('WAITING_FOR_CUSTOMER');
    expect(res.executeTmsAction).toBeNull();
    expect(res.reply).toMatch(/isn't enabled/i);
  });
});
