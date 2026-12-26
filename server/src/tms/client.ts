import { config } from '../config.js';
import { logSafe } from '../utils/masking.js';
import { tmsRateLimiter } from './rateLimiter.js';

export interface TmsNdrEvent {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: string;
  courier_remark?: string;
  attempt_no?: number;
  attempted_at: string;
  payment_mode?: string;
  cod_amount?: number;
  status?: string;
  customer?: {
    name?: string;
    phone?: string;
    preferred_language?: string | null;
  };
  address?: {
    line1?: string;
    landmark?: string;
    city?: string;
    state?: string;
    pincode?: string;
  };
  items?: Array<{ sku?: string; name?: string; qty?: number }>;
}

export interface TmsNdrPage {
  items?: TmsNdrEvent[];
  data?: TmsNdrEvent[];
  results?: TmsNdrEvent[];
  page?: number;
  per_page?: number;
  next_page?: number | null;
}

export interface TmsShipmentDetail {
  awb: string;
  status?: string;
  timeline?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

export interface TmsPincodeResult {
  pincode?: string;
  serviceable?: boolean;
  city?: string;
  state?: string;
  [key: string]: unknown;
}

export interface TmsWriteResult {
  ok: boolean;
  uncertain?: boolean;
  status: number;
  data?: unknown;
  error?: string;
}

export interface TmsAdapter {
  getNdrByAwb(awb: string): Promise<TmsNdrEvent | null>;
  listAllNdrEvents(status?: 'open' | 'closed', maxPages?: number): Promise<TmsNdrEvent[]>;
  getShipment(awb: string): Promise<TmsShipmentDetail | null>;
  checkPincode(pincode: string): Promise<TmsPincodeResult>;
  scheduleReattempt(awb: string, body: { date: string; slot: string; note?: string }, idempotencyKey: string): Promise<TmsWriteResult>;
  updateAddress(awb: string, body: { line1: string; landmark: string; city: string; pincode: string }, idempotencyKey: string): Promise<TmsWriteResult>;
  switchPaymentMode(awb: string, idempotencyKey: string): Promise<TmsWriteResult>;
  markRto(awb: string, reason: string, idempotencyKey: string): Promise<TmsWriteResult>;
  markOptOut(awb: string, idempotencyKey: string): Promise<TmsWriteResult>;
}

export class TmsHttpClient implements TmsAdapter {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {
    baseUrl?: string;
    apiKey: string;
    maxRetries?: number;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    useRateLimiter?: boolean;
  }) {
    this.baseUrl = (options.baseUrl ?? config.TMS_BASE_URL).replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.maxRetries = options.maxRetries ?? 3;
    this.timeoutMs = options.timeoutMs ?? 12_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async request<T>(
    method: string,
    path: string,
    options: {
      body?: unknown;
      idempotencyKey?: string;
      isWrite?: boolean;
    } = {},
  ): Promise<{ ok: boolean; status: number; data?: T; error?: string; uncertain?: boolean }> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
    };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (options.idempotencyKey) {
      headers['Idempotency-Key'] = options.idempotencyKey;
    }

    let lastError = 'Unknown TMS error';
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      await tmsRateLimiter.acquire(this.apiKey.slice(0, 12));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await this.fetchImpl(url, {
          method,
          headers,
          body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (res.status === 429) {
          const retryAfter = Number(res.headers.get('Retry-After') || '2');
          const delayMs = Math.max(500, retryAfter * 1000);
          logSafe('warn', 'TMS 429 rate limited, retrying', { path, attempt, delayMs });
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }

        const text = await res.text();
        let parsed: unknown = undefined;
        try {
          parsed = text ? JSON.parse(text) : {};
        } catch {
          parsed = { raw: text };
        }

        if (res.ok) {
          return { ok: true, status: res.status, data: parsed as T };
        }

        // Do not blindly retry 4xx validation errors (except 429 handled above)
        if (res.status >= 400 && res.status < 500) {
          return {
            ok: false,
            status: res.status,
            data: parsed as T,
            error: typeof parsed === 'object' && parsed && 'error' in parsed ? String((parsed as Record<string, unknown>).error) : `HTTP ${res.status}`,
          };
        }

        // 5xx transient error — retry with exponential backoff + jitter
        lastError = `HTTP ${res.status}`;
        logSafe('warn', 'TMS 5xx error, retrying', { path, status: res.status, attempt });
      } catch (err) {
        clearTimeout(timer);
        lastError = err instanceof Error ? err.message : String(err);
        logSafe('warn', 'TMS request exception', { path, attempt, error: lastError });
      }

      if (attempt < this.maxRetries) {
        const backoff = Math.min(8000, 400 * 2 ** attempt) + Math.floor(Math.random() * 250);
        await new Promise((r) => setTimeout(r, backoff));
      }
    }

    return {
      ok: false,
      status: 500,
      error: lastError,
      uncertain: options.isWrite === true,
    };
  }

  async getNdrByAwb(awb: string): Promise<TmsNdrEvent | null> {
    const res = await this.request<TmsNdrPage | TmsNdrEvent[]>('GET', `/v1/ndr?awb=${encodeURIComponent(awb)}`);
    if (!res.ok || !res.data) return null;
    if (Array.isArray(res.data)) return res.data[0] ?? null;
    const list = res.data.items ?? res.data.data ?? res.data.results ?? [];
    return list[0] ?? null;
  }

  async listAllNdrEvents(status: 'open' | 'closed' = 'open', maxPages = 50): Promise<TmsNdrEvent[]> {
    const all: TmsNdrEvent[] = [];
    let page: number | null = 1;
    let count = 0;

    while (page !== null && count < maxPages) {
      count++;
      const res: {
        ok: boolean;
        status: number;
        data?: TmsNdrPage;
        error?: string;
        uncertain?: boolean;
      } = await this.request<TmsNdrPage>('GET', `/v1/ndr?status=${status}&page=${page}&per_page=50`);
      if (!res.ok || !res.data) break;
      const list = res.data.items ?? res.data.data ?? res.data.results ?? [];
      all.push(...list);
      page = res.data.next_page ?? null;
    }
    return all;
  }

  async getShipment(awb: string): Promise<TmsShipmentDetail | null> {
    const res: {
      ok: boolean;
      status: number;
      data?: TmsShipmentDetail;
      error?: string;
      uncertain?: boolean;
    } = await this.request<TmsShipmentDetail>('GET', `/v1/shipments/${encodeURIComponent(awb)}`);
    if (!res.ok || !res.data) return null;
    return res.data;
  }

  async checkPincode(pincode: string): Promise<TmsPincodeResult> {
    const res = await this.request<TmsPincodeResult>('GET', `/v1/pincodes/${encodeURIComponent(pincode)}`);
    if (!res.ok || !res.data) {
      return { pincode, serviceable: false };
    }
    return {
      pincode,
      ...res.data,
      serviceable: res.data.serviceable !== false,
    };
  }

  async scheduleReattempt(
    awb: string,
    body: { date: string; slot: string; note?: string },
    idempotencyKey: string,
  ): Promise<TmsWriteResult> {
    return this.writeWithReconciliation(
      awb,
      `/v1/shipments/${encodeURIComponent(awb)}/reattempt`,
      body,
      idempotencyKey,
      'reattempt',
    );
  }

  async updateAddress(
    awb: string,
    body: { line1: string; landmark: string; city: string; pincode: string },
    idempotencyKey: string,
  ): Promise<TmsWriteResult> {
    return this.writeWithReconciliation(
      awb,
      `/v1/shipments/${encodeURIComponent(awb)}/address`,
      body,
      idempotencyKey,
      'address',
    );
  }

  async switchPaymentMode(awb: string, idempotencyKey: string): Promise<TmsWriteResult> {
    return this.writeWithReconciliation(
      awb,
      `/v1/shipments/${encodeURIComponent(awb)}/payment-mode`,
      { mode: 'prepaid' },
      idempotencyKey,
      'payment-mode',
    );
  }

  async markRto(awb: string, reason: string, idempotencyKey: string): Promise<TmsWriteResult> {
    return this.writeWithReconciliation(
      awb,
      `/v1/shipments/${encodeURIComponent(awb)}/rto`,
      { reason },
      idempotencyKey,
      'rto',
    );
  }

  async markOptOut(awb: string, idempotencyKey: string): Promise<TmsWriteResult> {
    return this.writeWithReconciliation(
      awb,
      `/v1/shipments/${encodeURIComponent(awb)}/opt-out`,
      {},
      idempotencyKey,
      'opt-out',
    );
  }

  private async writeWithReconciliation(
    awb: string,
    path: string,
    body: unknown,
    idempotencyKey: string,
    opLabel: string,
  ): Promise<TmsWriteResult> {
    const res = await this.request('POST', path, { body, idempotencyKey, isWrite: true });
    if (res.ok) {
      return { ok: true, status: res.status, data: res.data };
    }

    // Reconcile uncertain write responses by inspecting shipment timeline
    if (res.uncertain) {
      logSafe('warn', 'Reconciling uncertain TMS write', { awb, opLabel, idempotencyKey });
      const shipment = await this.getShipment(awb);
      if (shipment && Array.isArray(shipment.timeline)) {
        const found = shipment.timeline.some((evt) => {
          const text = JSON.stringify(evt).toLowerCase();
          return text.includes(idempotencyKey.toLowerCase()) || text.includes(opLabel.toLowerCase());
        });
        if (found) {
          return { ok: true, status: 200, data: { reconciled: true, shipment } };
        }
      }
    }

    return { ok: false, uncertain: res.uncertain, status: res.status, error: res.error, data: res.data };
  }
}
