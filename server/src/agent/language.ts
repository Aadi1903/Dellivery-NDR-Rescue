export type SupportedLanguage = 'en' | 'hi' | 'hinglish' | 'ta';

const DEVANAGARI_RE = /[\u0900-\u097F]/;
const TAMIL_RE = /[\u0B80-\u0BFF]/;

const HINGLISH_KEYWORDS = [
  'haan', 'nahi', 'parso', 'kal', 'subah', 'shaam', 'dopahar', 'ghar', 'mera',
  'aaj', 'theek', 'sahi', 'galat', 'pata', 'paas', 'bhej', 'order', 'karo',
  'main', 'mein', 'kya', 'kyun', 'baar', 'pagal', 'baje', 'chahiye', 'dena',
  'paise', 'cash', 'online', 'link', 'abhi', 'phir', 'rehne', 'cancel',
];

export function detectLanguage(text: string, fallback: SupportedLanguage = 'en'): SupportedLanguage {
  if (!text || !text.trim()) return fallback;
  if (TAMIL_RE.test(text)) return 'ta';
  if (DEVANAGARI_RE.test(text)) return 'hi';

  const lower = text.toLowerCase();
  const words = lower.split(/[^a-z]+/).filter(Boolean);
  const hinglishHits = words.filter((w) => HINGLISH_KEYWORDS.includes(w)).length;
  if (hinglishHits >= 2 || (hinglishHits === 1 && /\b(haan|nahi|parso|subah|shaam|galat|theek|sahi|pagal|kyun)\b/i.test(lower))) {
    return 'hinglish';
  }
  return fallback === 'ta' || fallback === 'hi' || fallback === 'hinglish' ? fallback : 'en';
}

export function normalizeLanguage(lang: string | null | undefined): SupportedLanguage {
  if (!lang) return 'en';
  const l = lang.toLowerCase();
  if (l === 'ta' || l.startsWith('tamil')) return 'ta';
  if (l === 'hi' || l === 'hindi') return 'hi';
  if (l === 'hinglish') return 'hinglish';
  return 'en';
}

export function buildReminder(lang: SupportedLanguage, brand: string, awb: string): string {
  if (lang === 'hi') {
    return `रिमाइंडर: आपका ${brand} ऑर्डर (${awb}) अभी डिलीवरी के लिए लंबित है। कृपया अपनी पसंदीदा तारीख/समय या सही पता बताएं ताकि हम डिलीवरी पूरी कर सकें।`;
  }
  if (lang === 'hinglish') {
    return `Reminder: Aapka ${brand} order (${awb}) abhi pending hai. Please apna preferred delivery slot ya sahi address bata dein. (Band karne ke liye STOP likhein.)`;
  }
  if (lang === 'ta') {
    return `நினைவூட்டல்: உங்கள் ${brand} ஆர்டர் (${awb}) இன்னும் நிலுவையில் உள்ளது. தயவுசெய்து விருப்பமான டெலிவரி நேரம் அல்லது சரியான முகவரியை அனுப்புங்கள்.`;
  }
  return `Friendly reminder: Your ${brand} order (${awb}) is still waiting for delivery instructions. Please share your preferred slot or corrected address, or reply STOP to opt out.`;
}

export function buildGreeting(reasonCode: string, lang: SupportedLanguage, brand: string, awb: string, codAmount?: number): string {
  const amountText = codAmount ? ` (₹${codAmount})` : '';
  switch (reasonCode) {
    case 'ADDRESS_ISSUE':
      if (lang === 'hi') {
        return `नमस्ते! ${brand} से आपका ऑर्डर (${awb}) डिलीवर नहीं हो पाया क्योंकि पते में समस्या थी। कृपया सही घर/फ्लैट नंबर, लैंडमार्क और 6 अंकों का पिनकोड साझा करें।`;
      }
      if (lang === 'hinglish') {
        return `Namaste! Aapka ${brand} order (${awb}) galat ya adhure address ki wajah se deliver nahi ho paaya. Please apna sahi house/flat number, landmark aur 6-digit pincode share karein.`;
      }
      if (lang === 'ta') {
        return `வணக்கம்! உங்கள் ${brand} ஆர்டர் (${awb}) முகவரி சிக்கலால் டெலிவரி செய்ய முடியவில்லை. தயவுசெய்து சரியான வீட்டு எண், அடையாளம் (landmark) மற்றும் 6 இலக்க பின்கோடை அனுப்புங்கள்.`;
      }
      return `Hi! We couldn't deliver your ${brand} order (${awb}) due to an address issue. Could you please share your complete house/flat number, a nearby landmark, and the 6-digit pincode?`;

    case 'COD_NOT_READY':
      if (lang === 'hi') {
        return `नमस्ते! ${brand} से आपका ऑर्डर (${awb})${amountText} कैश तैयार न होने के कारण डिलीवर नहीं हो पाया। क्या आप ऑनलाइन प्रीपेड भुगतान करना चाहेंगे या किसी अन्य समय पर डिलीवरी शेड्यूल करें?`;
      }
      if (lang === 'hinglish') {
        return `Namaste! Aapka ${brand} order (${awb})${amountText} cash ready na hone ki wajah se deliver nahi hua. Kya aap online prepaid link se pay karna chahenge ya koi naya delivery slot schedule karein?`;
      }
      if (lang === 'ta') {
        return `வணக்கம்! உங்கள் ${brand} ஆர்டர் (${awb})${amountText} பணம் தயாராக இல்லாததால் டெலிவரி செய்ய முடியவில்லை. ஆன்லைனில் (Prepaid) செலுத்த விரும்புகிறீர்களா அல்லது வேறு நேரத்தில் டெலிவரி செய்யவா?`;
      }
      return `Hi! We couldn't deliver your ${brand} order (${awb})${amountText} because cash wasn't ready. Would you like a prepaid payment link sent by the courier, or prefer to reschedule delivery?`;

    case 'CUSTOMER_REFUSED':
      if (lang === 'hi') {
        return `नमस्ते! ${brand} से आपका ऑर्डर (${awb}) डिलीवरी के समय अस्वीकार किया गया था। क्या आप इसे रद्द (RTO) करना चाहते हैं या दोबारा डिलीवरी करवाना चाहेंगे?`;
      }
      if (lang === 'hinglish') {
        return `Namaste! Aapka ${brand} order (${awb}) delivery par refuse hua tha. Kya aap confirm karenge ki aapko yeh order nahi chahiye (cancel/RTO), ya aap re-delivery chahenge?`;
      }
      if (lang === 'ta') {
        return `வணக்கம்! உங்கள் ${brand} ஆர்டர் (${awb}) டெலிவரி நேரத்தில் மறுக்கப்பட்டது. இதை ரத்து (RTO) செய்யவா அல்லது மீண்டும் டெலிவரி செய்யவா?`;
      }
      return `Hi! Our courier noted that your ${brand} order (${awb}) was refused at delivery. Could you please confirm if you'd like to cancel/return it, or would you like us to re-attempt delivery?`;

    case 'FUTURE_DELIVERY_REQUESTED':
      if (lang === 'hi') {
        return `नमस्ते! आपने ${brand} के अपने ऑर्डर (${awb}) के लिए बाद में डिलीवरी का अनुरोध किया था। कृपया अपनी पसंदीदा तारीख (आज से 3 दिन के भीतर, रविवार छोड़कर) और समय (सुबह/दोपहर/शाम) बताएं।`;
      }
      if (lang === 'hinglish') {
        return `Namaste! Aapne apne ${brand} order (${awb}) ke liye baad mein delivery request ki thi. Please batayein aap kab available hain (aaj se 3 din tak, Sunday chhodkar) aur kaun sa slot theek rahega: morning, afternoon ya evening?`;
      }
      if (lang === 'ta') {
        return `வணக்கம்! உங்கள் ${brand} ஆர்டர் (${awb}) பிறிதொரு நாளில் டெலிவரி செய்ய கேட்டிருந்தீர்கள். தயவுசெய்து விருப்பமான நாள் (அடுத்த 3 நாட்களுக்குள், ஞாயிறு தவிர) மற்றும் நேரம் (காலை/மதியம்/மாலை) கூறுங்கள்.`;
      }
      return `Hi! You requested a later delivery for your ${brand} order (${awb}). Which date (today to 3 days ahead, excluding Sunday) and slot (morning, afternoon, or evening) works best for you?`;

    default:
      if (lang === 'hi') {
        return `नमस्ते! हम ${brand} से आपका ऑर्डर (${awb}) डिलीवर करने की कोशिश कर रहे थे, लेकिन आपसे संपर्क नहीं हो पाया। क्या आप अगले 3 दिनों में (रविवार छोड़कर) किसी सुबह, दोपहर या शाम के स्लॉट में उपलब्ध रहेंगे?`;
      }
      if (lang === 'hinglish') {
        return `Namaste! Hum aapka ${brand} order (${awb}) deliver karne ki koshish kar rahe the par aapse contact nahi ho paaya. Kya aap re-delivery chahte hain? Please apna preferred day (aaj se 3 din tak, Sunday nahi) aur slot (morning/afternoon/evening) batayein.`;
      }
      if (lang === 'ta') {
        return `வணக்கம்! உங்கள் ${brand} ஆர்டர் (${awb}) டெலிவரி செய்ய தொடர்பு கொள்ள முடியவில்லை. மீண்டும் டெலிவரி செய்ய விருப்பமான நாள் (அடுத்த 3 நாட்களுக்குள், ஞாயிறு தவிர) மற்றும் நேரம் (காலை/மதியம்/மாலை) கூறுங்கள்.`;
      }
      return `Hi! We tried delivering your ${brand} order (${awb}) today, but couldn't reach you. Would you like us to re-attempt delivery? Please share your preferred date (today to 3 days ahead, excluding Sunday) and time slot (morning, afternoon, or evening).`;
  }
}
