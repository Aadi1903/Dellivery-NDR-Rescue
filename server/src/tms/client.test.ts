import { describe, expect, it, vi } from 'vitest';
import { TmsHttpClient } from './client.js';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('TmsHttpClient hardening', () => {
  it('retries transient 500 errors and succeeds with Idempotency-Key', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: 'boom' }, 500))
      .mockResolvedValueOnce(jsonResponse({ ok: true, id: 'r1' }, 200));

    const client = new TmsHttpClient({ apiKey: 'key-retry-500', fetchImpl: fetchMock as typeof fetch, maxRetries: 2 });
    const res = await client.scheduleReattempt('DLV1', { date: '2026-12-28', slot: 'morning' }, 'idem-123');

    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondHeaders = fetchMock.mock.calls[1][1]?.headers as Record<string, string>;
    expect(secondHeaders['Idempotency-Key']).toBe('idem-123');
    expect(secondHeaders['Authorization']).toBe('Bearer key-retry-500');
  });

  it('respects 429 Retry-After header', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: 'rate limited' }, 429, { 'Retry-After': '1' }))
      .mockResolvedValueOnce(jsonResponse({ serviceable: true, pincode: '560038' }, 200));

    const client = new TmsHttpClient({ apiKey: 'key-429', fetchImpl: fetchMock as typeof fetch, maxRetries: 2 });
    const res = await client.checkPincode('560038');

    expect(res.serviceable).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not blindly retry 400 validation errors', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ error: 'invalid pincode' }, 400));
    const client = new TmsHttpClient({ apiKey: 'key-400', fetchImpl: fetchMock as typeof fetch, maxRetries: 3 });
    const res = await client.updateAddress(
      'DLV2',
      { line1: 'A', landmark: 'B', city: 'C', pincode: '000000' },
      'idem-400',
    );

    expect(res.ok).toBe(false);
    expect(res.status).toBe(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('paginates across multiple NDR pages until next_page is null', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          items: [{ ndr_id: 'N1', awb: 'A1', brand: 'boAt', reason_code: 'ADDRESS_ISSUE', attempted_at: '2026-12-20T00:00:00Z' }],
          next_page: 2,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          items: [{ ndr_id: 'N2', awb: 'A2', brand: 'Plum', reason_code: 'CUSTOMER_NOT_REACHABLE', attempted_at: '2026-12-20T00:00:00Z' }],
          next_page: null,
        }),
      );

    const client = new TmsHttpClient({ apiKey: 'key-page', fetchImpl: fetchMock as typeof fetch });
    const all = await client.listAllNdrEvents('open', 10);

    expect(all).toHaveLength(2);
    expect(all.map((e) => e.awb)).toEqual(['A1', 'A2']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reconciles lost write responses by checking shipment timeline', async () => {
    const fetchMock = vi
      .fn()
      // POST /reattempt fails with 500 after TMS actually applied it
      .mockResolvedValueOnce(jsonResponse({ error: 'gateway timeout' }, 500))
      // Reconciliation GET /v1/shipments/DLV3 shows the idempotency key already applied
      .mockResolvedValueOnce(
        jsonResponse({
          awb: 'DLV3',
          status: 'REATTEMPT_SCHEDULED',
          timeline: [{ event: 'reattempt', note: 'idem-lost-999' }],
        }),
      );

    const client = new TmsHttpClient({ apiKey: 'key-reconcile', fetchImpl: fetchMock as typeof fetch, maxRetries: 0 });
    const res = await client.scheduleReattempt('DLV3', { date: '2026-12-28', slot: 'afternoon' }, 'idem-lost-999');

    expect(res.ok).toBe(true);
    expect((res.data as { reconciled?: boolean })?.reconciled).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
