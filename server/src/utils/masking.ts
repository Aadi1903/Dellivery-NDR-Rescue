/**
 * Centralized PII masking utilities.
 * Legal requirement: never send customer phone numbers or full addresses
 * to third-party LLM providers or write them into application logs.
 */

export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return '******';
  const digits = phone.replace(/\D/g, '');
  if (digits.length <= 4) return '****';
  return `${'*'.repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}`;
}

export function maskName(name: string | null | undefined): string {
  if (!name) return 'Customer';
  const parts = name.trim().split(/\s+/);
  return parts
    .map((p) => (p.length <= 1 ? p : `${p[0]}${'*'.repeat(Math.min(4, p.length - 1))}`))
    .join(' ');
}

export function maskAddress(address: string | null | undefined): string {
  if (!address) return '[address hidden]';
  if (address.length <= 6) return '***';
  return `${address.slice(0, 3)}***${address.slice(-3)}`;
}

export function maskTextForLlm(text: string): string {
  // Mask 10+ digit phone numbers
  return text.replace(/(?:\+91[\s-]?)?[6-9]\d{9}\b/g, '[PHONE_REDACTED]');
}

export function logSafe(level: 'info' | 'warn' | 'error', message: string, meta?: Record<string, unknown>): void {
  const sanitized: Record<string, unknown> = {};
  if (meta) {
    for (const [key, value] of Object.entries(meta)) {
      const lower = key.toLowerCase();
      if (lower.includes('key') || lower.includes('token') || lower.includes('secret') || lower.includes('password')) {
        sanitized[key] = '[REDACTED]';
      } else if (lower.includes('phone') && typeof value === 'string') {
        sanitized[key] = maskPhone(value);
      } else if (lower.includes('address') && typeof value === 'string') {
        sanitized[key] = maskAddress(value);
      } else {
        sanitized[key] = value;
      }
    }
  }
  const entry = {
    ts: new Date().toISOString(),
    level,
    msg: message,
    ...(Object.keys(sanitized).length > 0 ? { meta: sanitized } : {}),
  };
  if (level === 'error') {
    console.error(JSON.stringify(entry));
  } else if (level === 'warn') {
    console.warn(JSON.stringify(entry));
  } else {
    console.log(JSON.stringify(entry));
  }
}
