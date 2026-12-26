/**
 * Safety & business-rule guardrails derived from client_brief.md and kickoff_transcript.md.
 */

const OPT_OUT_PATTERNS = [
  /^\s*stop\s*$/i,
  /^\s*stop\b.*\b(band|karo|msg|message|bhejna|sending|please|now)\b/i,
  /\bstop\s+bhejna\b/i,
  /\bunsubscribe\b/i,
  /\bdon'?t message me\b/i,
  /\bdo not message\b/i,
  /\bstop messaging\b/i,
  /\bmat karo message\b/i,
  /\bmessage\s+band\s+karo\b/i,
  /मैसेज मत करो/,
  /மறுபடியும்.*அனுப்பாதீர்கள்/,
  /நிறுத்து/,
];

const ABUSE_PATTERNS = [
  /\bidiot(s)?\b/i,
  /\buseless\b/i,
  /\bstupid\b/i,
  /\bworst\s+company\b/i,
  /\bgo\s+to\s+hell\b/i,
  /\bpagal\b/i,
  /\bfuck/i,
  /\bshit\b/i,
  /\bbakwas\b/i,
  /\bbekaa?r\b/i,
  /\bdimaa?g\s+mat\s+khao\b/i,
  /\bchutiya\b/i,
  /\bbastard\b/i,
  /\bshut up\b/i,
  /बेकार/,
  /परेशान\s*मत\s*करो/,
  /பயனற்ற/,
  /தொல்லை/,
];

const PROMISE_REQUEST_PATTERNS = [
  /\bdiscount(s)?\b/i,
  /\brefund(s)?\b/i,
  /\bfree\s+delivery\b/i,
  /\bcashback\b/i,
  /\bcompensation\b/i,
  /\b\d+\s*%\s*off\b/i,
  /छूट/,
  /रिफंड/,
  /मुफ्त/,
  /தள்ளுபடி/,
  /பணம்\s*திரும்ப/,
];

export function isOptOutMessage(text: string): boolean {
  const trimmed = text.trim();
  return OPT_OUT_PATTERNS.some((re) => re.test(trimmed));
}

export function isAbusiveMessage(text: string): boolean {
  return ABUSE_PATTERNS.some((re) => re.test(text));
}

export function isDiscountOrRefundRequest(text: string): boolean {
  return PROMISE_REQUEST_PATTERNS.some((re) => re.test(text));
}

export function isValidPincode(pincode: string): boolean {
  return /^[1-9]\d{5}$/.test(pincode.trim());
}

/**
 * Returns YYYY-MM-DD in IST (+05:30) for a given day offset from `now`.
 * If the resulting date is Sunday (0), rolls forward to Monday.
 */
export function resolveIstReattemptDate(dayOffset: number, now: Date = new Date()): string {
  const clamped = Math.max(0, Math.min(3, dayOffset));
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const istNow = new Date(now.getTime() + istOffsetMs);
  const target = new Date(istNow.getTime() + clamped * 24 * 60 * 60 * 1000);
  if (target.getUTCDay() === 0) {
    // Skip Sunday per client constraint
    target.setUTCDate(target.getUTCDate() + 1);
  }
  const yyyy = target.getUTCFullYear();
  const mm = String(target.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(target.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function parseSlot(text: string): 'morning' | 'afternoon' | 'evening' | null {
  const lower = text.toLowerCase();
  if (/\b(morning|subah|am)\b/.test(lower) || /सुबह/.test(text) || /காலை/.test(text)) {
    return 'morning';
  }
  if (/\b(afternoon|dopahar|noon)\b/.test(lower) || /दोपहर/.test(text) || /மதியம்/.test(text)) {
    return 'afternoon';
  }
  if (/\b(evening|shaam|pm|night)\b/.test(lower) || /शाम/.test(text) || /மாலை/.test(text)) {
    return 'evening';
  }
  return null;
}

export function parseDayOffset(text: string): number | null {
  const lower = text.toLowerCase();
  if (
    /\b(weather|news|joke|temperature|cricket|score|match|jeeta|phone|recommend|batao)\b/.test(lower) ||
    /मैच|जीता|मौसम|फोन/.test(text) ||
    /மேட்ச்|ஜெயித்தார்|வானிலை/.test(text)
  ) {
    return null;
  }
  if (/\b(day after tomorrow|parso|parson)\b/.test(lower) || /परसों/.test(text) || /நாளை மறுநாள்/.test(text)) {
    return 2;
  }
  if (/\b(tomorrow|kal)\b/.test(lower) || /कल/.test(text) || /நாளை/.test(text)) {
    return 1;
  }
  if (/\b(today|aaj)\b/.test(lower) || /आज/.test(text) || /இன்று/.test(text)) {
    return 0;
  }
  return null;
}

export function isConfirmation(text: string): boolean {
  const lower = text.toLowerCase().trim();
  return /\b(yes|yeah|yep|correct|confirm|confirmed|ok|okay|haan|han|ha|sahi|theek|thik|done|sure)\b/.test(lower) ||
    /हाँ|सही|ठीक|ஆம்|சரி/.test(text);
}

export function isRefusalOrCancel(text: string): boolean {
  const lower = text.toLowerCase();
  return /\b(never ordered|didn'?t order|did not order|not ordered|cancel|refuse|return|nahi chahiye|nhi chahiye|don'?t want|do not want)\b/.test(lower) ||
    /नहीं चाहिए|रद्द|ऑर्डर नहीं|ரத்து|வேண்டாம்/.test(text);
}

export function isPrepaidRequest(text: string): boolean {
  const lower = text.toLowerCase();
  return /\b(prepaid|online|upi|pay online|payment link|gpay|phonepe|paytm|card)\b/.test(lower) ||
    /ऑनलाइन|प्रीपेड|ஆன்லைன்|ஆன்லைனி|பணம்.*செலுத்த/.test(text);
}

export interface ParsedAddress {
  line1?: string;
  landmark?: string;
  city?: string;
  pincode?: string;
}

export function parseAddressFromText(text: string): ParsedAddress {
  const pincodeMatch = text.match(/\b(\d{6})\b/);
  const pincode = pincodeMatch ? pincodeMatch[1] : undefined;

  let landmark: string | undefined;
  const nearMatch = text.match(/(?:near|opp(?:osite)?|behind|next to)\s+([^,.;]+)/i);
  const hinglishLandmark = text.match(/([^,.;]+?)\s+ke\s+paas\b/i);
  if (nearMatch) {
    landmark = nearMatch[1].trim();
  } else if (hinglishLandmark) {
    landmark = hinglishLandmark[1].replace(/^.*,\s*/, '').trim();
  }

  // Strip common prefixes & pincode clause to extract line1
  const cleaned = text
    .replace(/(?:the\s+)?address\s+is\s+wrong\.?/i, '')
    .replace(/address\s+galat\s+hai\.?/i, '')
    .replace(/pincode\s*[:\-]?\s*\d{6}/i, '')
    .replace(/\b\d{6}\b/, '')
    .trim();

  const parts = cleaned
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p && !/^(near|opp|opposite|behind)/i.test(p) && !/ke\s+paas/i.test(p));

  const line1 = parts.length > 0 ? parts.slice(0, Math.min(3, parts.length)).join(', ') : undefined;
  return { line1, landmark, pincode };
}
