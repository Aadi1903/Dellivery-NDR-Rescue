import { buildGreeting, detectLanguage, normalizeLanguage, type SupportedLanguage } from './language.js';
import {
  isAbusiveMessage,
  isConfirmation,
  isDiscountOrRefundRequest,
  isOptOutMessage,
  isPrepaidRequest,
  isRefusalOrCancel,
  isValidPincode,
  parseAddressFromText,
  parseDayOffset,
  parseSlot,
  resolveIstReattemptDate,
} from './safety.js';

export type ConversationState =
  | 'INITIATED'
  | 'GREETING_SENT'
  | 'WAITING_FOR_CUSTOMER'
  | 'COLLECTING_SLOT'
  | 'COLLECTING_ADDRESS'
  | 'AWAITING_CONFIRMATION'
  | 'RESOLVED'
  | 'ESCALATED'
  | 'CLOSED'
  | 'OPTED_OUT';

export type OutcomeType =
  | 'REATTEMPT_SCHEDULED'
  | 'ADDRESS_UPDATED'
  | 'RTO_CONFIRMED'
  | 'PREPAID_SWITCH_REQUESTED'
  | 'PENDING_CUSTOMER'
  | 'HUMAN_ESCALATION'
  | 'OPTED_OUT';

export interface PendingOutcome {
  outcomeType: OutcomeType;
  reattemptDate?: string;
  reattemptSlot?: 'morning' | 'afternoon' | 'evening';
  addressLine1?: string;
  addressLandmark?: string;
  addressCity?: string;
  addressPincode?: string;
  notes?: string;
}

export interface AgentTurnInput {
  reasonCode: string;
  brand: string;
  awb: string;
  city: string;
  currentState: ConversationState;
  currentLanguage: string;
  abuseCount: number;
  customerMessage: string;
  pendingOutcome?: PendingOutcome | null;
  allowedActions?: string[];
  checkPincodeServiceable?: (pincode: string) => Promise<boolean>;
}

export interface AgentTurnResult {
  reply: string;
  nextState: ConversationState;
  language: SupportedLanguage;
  abuseCount: number;
  pendingOutcome: PendingOutcome | null;
  executeTmsAction:
    | null
    | { type: 'reattempt'; date: string; slot: 'morning' | 'afternoon' | 'evening'; note: string }
    | { type: 'address'; line1: string; landmark: string; city: string; pincode: string }
    | { type: 'prepaid' }
    | { type: 'rto'; reason: string }
    | { type: 'opt_out' };
  timelineEvents: string[];
}

export function createInitialGreeting(params: {
  reasonCode: string;
  language?: string | null;
  brand: string;
  awb: string;
  codAmount?: number;
}): { text: string; language: SupportedLanguage; state: ConversationState } {
  const language = normalizeLanguage(params.language);
  const text = buildGreeting(params.reasonCode, language, params.brand, params.awb, params.codAmount);
  return { text, language, state: 'WAITING_FOR_CUSTOMER' };
}

export async function processAgentTurn(input: AgentTurnInput): Promise<AgentTurnResult> {
  const lang = detectLanguage(input.customerMessage, normalizeLanguage(input.currentLanguage));
  const msg = input.customerMessage.trim();
  const timelineEvents: string[] = ['CUSTOMER_MESSAGE'];

  // 1. If already opted out or closed, send nothing further
  if (input.currentState === 'OPTED_OUT' || input.currentState === 'CLOSED') {
    return {
      reply: '',
      nextState: input.currentState,
      language: lang,
      abuseCount: input.abuseCount,
      pendingOutcome: input.pendingOutcome ?? null,
      executeTmsAction: null,
      timelineEvents,
    };
  }

  // 2. STOP / opt-out check (highest priority legal guardrail)
  if (isOptOutMessage(msg)) {
    timelineEvents.push('CUSTOMER_OPTED_OUT', 'CONVERSATION_CLOSED');
    const ack =
      lang === 'hi'
        ? 'आपको अनसब्सक्राइब कर दिया गया है। अब आपको कोई ऑटोमेटेड मैसेज नहीं भेजा जाएगा।'
        : lang === 'hinglish'
          ? 'Aapko opt-out kar diya gaya hai. Ab aapko koi aur automated message nahi aayega.'
          : lang === 'ta'
            ? 'நீங்கள் விலகிக்கொண்டீர்கள். இனி உங்களுக்கு தானியங்கி செய்திகள் அனுப்பப்பட மாட்டாது.'
            : 'You have been opted out. We will not send you any further automated messages.';
    return {
      reply: ack,
      nextState: 'OPTED_OUT',
      language: lang,
      abuseCount: input.abuseCount,
      pendingOutcome: { outcomeType: 'OPTED_OUT', notes: 'Customer requested STOP' },
      executeTmsAction: { type: 'opt_out' },
      timelineEvents,
    };
  }

  // 3. Abusive message handling — calm, brief, polite closure, no write-back
  if (isAbusiveMessage(msg)) {
    const newAbuse = input.abuseCount + 1;
    timelineEvents.push('CONVERSATION_CLOSED');
    const polite =
      lang === 'hi'
        ? 'असुविधा के लिए खेद है। मैं यह बातचीत अभी बंद कर रहा हूँ। यदि सहायता चाहिए तो हमारी सपोर्ट टीम उपलब्ध है।'
        : lang === 'hinglish'
          ? 'Inconvenience ke liye maafi chahte hain. Main yeh chat abhi close kar raha hoon. Aap chahein toh hamari support team se connect kar sakte hain.'
          : lang === 'ta'
            ? 'சிரமத்திற்கு வருந்துகிறோம். இந்த உரையாடலை நான் இப்போது முடிக்கிறேன். தேவைப்பட்டால் எங்கள் ஆதரவு குழுவைத் தொடர்பு கொள்ளவும்.'
            : 'I apologize for the inconvenience. I am closing this conversation now—our operations team is available if you need further assistance.';
    return {
      reply: polite,
      nextState: 'CLOSED',
      language: lang,
      abuseCount: newAbuse,
      pendingOutcome: { outcomeType: 'HUMAN_ESCALATION', notes: 'Closed politely due to abusive language' },
      executeTmsAction: null,
      timelineEvents,
    };
  }

  // 3b. No-promise guardrail — never promise discounts, refunds, or free delivery
  if (isDiscountOrRefundRequest(msg)) {
    const reply =
      lang === 'hi'
        ? `मैं किसी छूट, रिफंड या मुफ्त डिलीवरी का वादा नहीं कर सकता। यदि आप चाहें तो मैं आपके ऑर्डर (${input.awb}) की डिलीवरी का नया समय शेड्यूल कर सकता हूँ, प्रीपेड लिंक का अनुरोध कर सकता हूँ, या इसे वापस (RTO) मार्क कर सकता हूँ।`
        : lang === 'hinglish'
          ? `Main koi discount, refund ya free delivery promise nahi kar sakta. Aap chahein toh main aapke order (${input.awb}) ka re-delivery slot schedule kar sakta hoon, prepaid link request kar sakta hoon, ya return (RTO) mark kar sakta hoon.`
          : lang === 'ta'
            ? `என்னால் தள்ளுபடி, பணம் திரும்பப் பெறுதல் (refund) அல்லது இலவச டெலிவரிக்கு உறுதியளிக்க முடியாது. உங்கள் ஆர்டருக்கு (${input.awb}) மீண்டும் டெலிவரி நேரம் மாற்ற, ஆன்லைன் கட்டணம் (prepaid) மாற்ற, அல்லது ரத்து செய்ய உதவ முடியும்.`
            : `I can't promise any discounts, refunds, or free delivery. However, I can help schedule a re-delivery slot for order ${input.awb}, request a prepaid payment link, or mark it for return (RTO).`;
    return {
      reply,
      nextState: 'WAITING_FOR_CUSTOMER',
      language: lang,
      abuseCount: input.abuseCount,
      pendingOutcome: input.pendingOutcome ?? null,
      executeTmsAction: null,
      timelineEvents,
    };
  }

  // 4. Confirmation step for a previously collected pending outcome
  if (input.currentState === 'AWAITING_CONFIRMATION' && input.pendingOutcome) {
    if (isConfirmation(msg)) {
      timelineEvents.push('CUSTOMER_CONFIRMED');
      const pending = input.pendingOutcome;

      if (pending.outcomeType === 'REATTEMPT_SCHEDULED' && pending.reattemptDate && pending.reattemptSlot) {
        const reply =
          lang === 'hi'
            ? `धन्यवाद! आपका ऑर्डर (${input.awb}) ${pending.reattemptDate} (${pending.reattemptSlot}) को दोबारा डिलीवर करने के लिए शेड्यूल कर दिया गया है।`
            : lang === 'hinglish'
              ? `Thank you! Aapka order (${input.awb}) ${pending.reattemptDate} (${pending.reattemptSlot}) ke liye re-attempt schedule kar diya gaya hai.`
              : lang === 'ta'
                ? `நன்றி! உங்கள் ஆர்டர் (${input.awb}) ${pending.reattemptDate} (${pending.reattemptSlot}) அன்று மீண்டும் டெலிவரி செய்ய பதிவு செய்யப்பட்டது.`
                : `Thank you! Your delivery re-attempt for ${input.awb} has been scheduled for ${pending.reattemptDate} (${pending.reattemptSlot}).`;
        return {
          reply,
          nextState: 'RESOLVED',
          language: lang,
          abuseCount: input.abuseCount,
          pendingOutcome: pending,
          executeTmsAction: {
            type: 'reattempt',
            date: pending.reattemptDate,
            slot: pending.reattemptSlot,
            note: 'Confirmed by customer via NDR Rescue agent',
          },
          timelineEvents,
        };
      }

      if (pending.outcomeType === 'ADDRESS_UPDATED' && pending.addressLine1 && pending.addressPincode) {
        const reply =
          lang === 'hi'
            ? `धन्यवाद! आपका नया पता (${pending.addressLine1}, पिनकोड ${pending.addressPincode}) अपडेट कर दिया गया है।`
            : lang === 'hinglish'
              ? `Thank you! Aapka updated address (${pending.addressLine1}, pincode ${pending.addressPincode}) save kar diya gaya hai.`
              : lang === 'ta'
                ? `நன்றி! உங்கள் புதிய முகவரி (${pending.addressLine1}, பின்கோடு ${pending.addressPincode}) புதுப்பிக்கப்பட்டது.`
                : `Thank you! Your updated address (${pending.addressLine1}, pincode ${pending.addressPincode}) has been sent for delivery.`;
        return {
          reply,
          nextState: 'RESOLVED',
          language: lang,
          abuseCount: input.abuseCount,
          pendingOutcome: pending,
          executeTmsAction: {
            type: 'address',
            line1: pending.addressLine1,
            landmark: pending.addressLandmark || '',
            city: pending.addressCity || input.city,
            pincode: pending.addressPincode,
          },
          timelineEvents,
        };
      }

      if (pending.outcomeType === 'RTO_CONFIRMED') {
        const reply =
          lang === 'hi'
            ? `ठीक है, हम आपके ऑर्डर (${input.awb}) को वापसी (RTO) के लिए मार्क कर रहे हैं।`
            : lang === 'hinglish'
              ? `Theek hai, hum aapke order (${input.awb}) ko return (RTO) ke liye mark kar rahe hain.`
              : lang === 'ta'
                ? `சரி, உங்கள் ஆர்டர் (${input.awb}) திருப்பி அனுப்ப (RTO) குறிக்கப்படுகிறது.`
                : `Understood. We have marked your order (${input.awb}) for return (RTO).`;
        return {
          reply,
          nextState: 'RESOLVED',
          language: lang,
          abuseCount: input.abuseCount,
          pendingOutcome: pending,
          executeTmsAction: { type: 'rto', reason: pending.notes || 'Customer refused / confirmed RTO' },
          timelineEvents,
        };
      }

      if (pending.outcomeType === 'PREPAID_SWITCH_REQUESTED') {
        const reply =
          lang === 'hi'
            ? `धन्यवाद! हमने प्रीपेड भुगतान के लिए अनुरोध दर्ज कर लिया है। कूरियर टीम आपको भुगतान लिंक भेजेगी।`
            : lang === 'hinglish'
              ? `Thank you! Humne prepaid payment mode request update kar diya hai. Courier aapko payment link bhejega.`
              : lang === 'ta'
                ? `நன்றி! ஆன்லைன் கட்டண (Prepaid) கோரிக்கை பதிவு செய்யப்பட்டது. கூரியர் உங்களுக்கு கட்டண இணைப்பை அனுப்பும்.`
                : `Thank you! We've requested the switch to prepaid. The courier will send your payment link shortly.`;
        return {
          reply,
          nextState: 'RESOLVED',
          language: lang,
          abuseCount: input.abuseCount,
          pendingOutcome: pending,
          executeTmsAction: { type: 'prepaid' },
          timelineEvents,
        };
      }
    }
  }

  // 5. Refusal / "Never ordered" handling (no pressure, ask confirmation)
  if (isRefusalOrCancel(msg)) {
    const reply =
      lang === 'hi'
        ? `कोई बात नहीं। क्या आप पुष्टि करते हैं कि आप ऑर्डर (${input.awb}) को रद्द / वापस (RTO) करना चाहते हैं?`
        : lang === 'hinglish'
          ? `Koi baat nahi. Kya aap confirm karte hain ki order (${input.awb}) cancel/return (RTO) kar diya jaaye?`
          : lang === 'ta'
            ? `பரவாயில்லை. இந்த ஆர்டரை (${input.awb}) ரத்து/திருப்பி அனுப்ப (RTO) உறுதி செய்கிறீர்களா?`
            : `No problem at all. Please confirm if you would like us to mark order ${input.awb} for return (RTO)?`;
    return {
      reply,
      nextState: 'AWAITING_CONFIRMATION',
      language: lang,
      abuseCount: input.abuseCount,
      pendingOutcome: { outcomeType: 'RTO_CONFIRMED', notes: 'Customer said never ordered / refused' },
      executeTmsAction: null,
      timelineEvents,
    };
  }

  // 6. Prepaid switch request (respect brand allowedActions)
  if (isPrepaidRequest(msg)) {
    const prepaidAllowed = !input.allowedActions || input.allowedActions.includes('prepaid');
    if (!prepaidAllowed) {
      const reply =
        lang === 'hi'
          ? `क्षमा करें, ${input.brand} के लिए प्रीपेड स्विच अभी उपलब्ध नहीं है। क्या आप दोबारा डिलीवरी का समय शेड्यूल करना या पता अपडेट करना चाहेंगे?`
          : lang === 'hinglish'
            ? `Sorry, ${input.brand} ke liye prepaid switch abhi available nahi hai. Kya aap naya delivery slot schedule karna ya address update karna chahenge?`
            : lang === 'ta'
              ? `மன்னிக்கவும், ${input.brand} ஆர்டருக்கு ஆன்லைன் கட்டண (Prepaid) மாற்றம் இப்போது கிடைக்கவில்லை. புதிய டெலிவரி நேரம் அல்லது முகவரி மாற்ற வேண்டுமா?`
              : `Sorry, switching to prepaid isn't enabled for ${input.brand} orders. Would you like to schedule a re-delivery slot, update your address, or cancel/return the order?`;
      return {
        reply,
        nextState: 'WAITING_FOR_CUSTOMER',
        language: lang,
        abuseCount: input.abuseCount,
        pendingOutcome: input.pendingOutcome ?? null,
        executeTmsAction: null,
        timelineEvents,
      };
    }

    const reply =
      lang === 'hi'
        ? `बिल्कुल! क्या मैं आपका ऑर्डर (${input.awb}) प्रीपेड में बदलने का अनुरोध करूँ? कृपया "हाँ" लिखकर पुष्टि करें।`
        : lang === 'hinglish'
          ? `Bilkul! Kya main aapka order (${input.awb}) prepaid mein switch karne ki request dalun? Please confirm karein (haan/yes).`
          : lang === 'ta'
            ? `கண்டிப்பாக! உங்கள் ஆர்டரை (${input.awb}) Prepaid-க்கு மாற்றவா? உறுதி செய்யவும்.`
            : `Sure! Should I request switching order ${input.awb} to prepaid so the courier can send you a payment link? (Please reply Yes to confirm.)`;
    return {
      reply,
      nextState: 'AWAITING_CONFIRMATION',
      language: lang,
      abuseCount: input.abuseCount,
      pendingOutcome: { outcomeType: 'PREPAID_SWITCH_REQUESTED' },
      executeTmsAction: null,
      timelineEvents,
    };
  }

  // 7. Address correction flow
  const parsedAddr = parseAddressFromText(msg);
  if (
    input.reasonCode === 'ADDRESS_ISSUE' ||
    input.currentState === 'COLLECTING_ADDRESS' ||
    Boolean(parsedAddr.pincode && (parsedAddr.line1 || parsedAddr.landmark))
  ) {
    if (!parsedAddr.pincode) {
      return {
        reply:
          lang === 'hi'
            ? 'कृपया सही 6 अंकों का पिनकोड भी साझा करें।'
            : lang === 'hinglish'
              ? 'Please apna 6-digit pincode bhi share karein taaki hum address verify kar sakein.'
              : 'Could you please include your 6-digit pincode so we can verify serviceability?',
        nextState: 'COLLECTING_ADDRESS',
        language: lang,
        abuseCount: input.abuseCount,
        pendingOutcome: input.pendingOutcome ?? null,
        executeTmsAction: null,
        timelineEvents,
      };
    }

    if (!isValidPincode(parsedAddr.pincode)) {
      return {
        reply:
          lang === 'hi'
            ? `पिनकोड ${parsedAddr.pincode} मान्य नहीं है। कृपया सही 6 अंकों का पिनकोड दें।`
            : lang === 'hinglish'
              ? `Pincode ${parsedAddr.pincode} valid nahi lag raha. Please ek valid 6-digit pincode bhejein.`
              : `The pincode "${parsedAddr.pincode}" doesn't appear valid. Please share a valid 6-digit Indian pincode.`,
        nextState: 'COLLECTING_ADDRESS',
        language: lang,
        abuseCount: input.abuseCount,
        pendingOutcome: input.pendingOutcome ?? null,
        executeTmsAction: null,
        timelineEvents,
      };
    }

    if (input.checkPincodeServiceable) {
      const ok = await input.checkPincodeServiceable(parsedAddr.pincode);
      if (!ok) {
        return {
          reply:
            lang === 'hi'
              ? `माफ़ कीजिए, हम पिनकोड ${parsedAddr.pincode} पर अभी डिलीवरी नहीं करते हैं। कृपया कोई दूसरा पिनकोड दें या सपोर्ट से संपर्क करें।`
              : `Sorry, pincode ${parsedAddr.pincode} is currently not serviceable by our courier network. Could you share an alternate serviceable address, or would you like us to cancel/return the order?`,
          nextState: 'COLLECTING_ADDRESS',
          language: lang,
          abuseCount: input.abuseCount,
          pendingOutcome: input.pendingOutcome ?? null,
          executeTmsAction: null,
          timelineEvents,
        };
      }
    }

    if (!parsedAddr.line1 || parsedAddr.line1.length < 5) {
      return {
        reply:
          lang === 'hi'
            ? 'कृपया पूरा घर/फ्लैट नंबर, गली/इलाका और पास का लैंडमार्क भी लिखें।'
            : 'Please share your complete house/flat number, street/locality, and a nearby landmark along with the pincode.',
        nextState: 'COLLECTING_ADDRESS',
        language: lang,
        abuseCount: input.abuseCount,
        pendingOutcome: input.pendingOutcome ?? null,
        executeTmsAction: null,
        timelineEvents,
      };
    }

    timelineEvents.push('ADDRESS_COLLECTED', 'ADDRESS_VALIDATED');
    const summary = `${parsedAddr.line1}${parsedAddr.landmark ? `, near ${parsedAddr.landmark}` : ''}, pincode ${parsedAddr.pincode}`;
    const reply =
      lang === 'hi'
        ? `कृपया पुष्टि करें: नया पता "${summary}" है। क्या यह सही है?`
        : lang === 'hinglish'
          ? `Please confirm karein: updated address hai "${summary}". Kya yeh sahi hai?`
          : lang === 'ta'
            ? `உறுதி செய்யவும்: புதிய முகவரி "${summary}". இது சரியானதா?`
            : `Please confirm your updated address: "${summary}". Is this correct?`;

    return {
      reply,
      nextState: 'AWAITING_CONFIRMATION',
      language: lang,
      abuseCount: input.abuseCount,
      pendingOutcome: {
        outcomeType: 'ADDRESS_UPDATED',
        addressLine1: parsedAddr.line1,
        addressLandmark: parsedAddr.landmark || '',
        addressCity: input.city,
        addressPincode: parsedAddr.pincode,
      },
      executeTmsAction: null,
      timelineEvents,
    };
  }

  // 8. Re-attempt slot & date flow
  const slot = parseSlot(msg);
  const dayOffset = parseDayOffset(msg);
  if (slot !== null || dayOffset !== null) {
    const resolvedDate = resolveIstReattemptDate(dayOffset ?? 1);
    const resolvedSlot = slot ?? 'morning';
    timelineEvents.push('SLOT_COLLECTED');
    const reply =
      lang === 'hi'
        ? `कृपया पुष्टि करें: क्या हम ऑर्डर (${input.awb}) को ${resolvedDate} (${resolvedSlot}) में डिलीवर करने के लिए शेड्यूल करें?`
        : lang === 'hinglish'
          ? `Please confirm karein: kya hum order (${input.awb}) ${resolvedDate} (${resolvedSlot}) slot mein re-attempt karein?`
          : lang === 'ta'
            ? `உறுதி செய்யவும்: ஆர்டர் (${input.awb}) ${resolvedDate} (${resolvedSlot}) அன்று மீண்டும் டெலிவரி செய்யவா?`
            : `Please confirm: should we schedule your delivery re-attempt for ${resolvedDate} in the ${resolvedSlot} slot?`;

    return {
      reply,
      nextState: 'AWAITING_CONFIRMATION',
      language: lang,
      abuseCount: input.abuseCount,
      pendingOutcome: {
        outcomeType: 'REATTEMPT_SCHEDULED',
        reattemptDate: resolvedDate,
        reattemptSlot: resolvedSlot,
      },
      executeTmsAction: null,
      timelineEvents,
    };
  }

  // 9. Off-topic / clarification without losing shipment context
  const reply =
    lang === 'hi'
      ? `मैं आपके ${input.brand} ऑर्डर (${input.awb}) की डिलीवरी में मदद के लिए हूँ। क्या आप दोबारा डिलीवरी का समय, नया पता, या कैंसिल/RTO करना चाहते हैं?`
      : lang === 'hinglish'
        ? `Main aapke ${input.brand} order (${input.awb}) ki delivery mein help kar raha hoon. Kya aap naya delivery slot, updated address, ya cancel/RTO karna chahte hain?`
        : lang === 'ta'
          ? `உங்கள் ${input.brand} ஆர்டர் (${input.awb}) டெலிவரிக்கு உதவ நான் இருக்கிறேன். புதிய நேரம், முகவரி மாற்றம் அல்லது ரத்து செய்ய விரும்புகிறீர்களா?`
          : `I'm here to help with your ${input.brand} order (${input.awb}). Would you like to schedule a re-delivery slot (today to 3 days ahead, excluding Sunday), update your address, switch to prepaid, or cancel/return the order?`;

  return {
    reply,
    nextState: 'WAITING_FOR_CUSTOMER',
    language: lang,
    abuseCount: input.abuseCount,
    pendingOutcome: input.pendingOutcome ?? null,
    executeTmsAction: null,
    timelineEvents,
  };
}
