/**
 * Sliding-window rate limiter to respect the TMS limit of 30 requests/minute per API key.
 */
export class RateLimiter {
  private timestamps: Map<string, number[]> = new Map();
  private readonly maxRequests: number;
  private readonly windowMs: number;

  constructor(maxRequests = 28, windowMs = 60_000) {
    // Default to 28 req/min (buffer below the 30/min hard limit)
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  async acquire(key: string): Promise<void> {
    while (true) {
      const now = Date.now();
      const history = (this.timestamps.get(key) ?? []).filter((t) => now - t < this.windowMs);
      if (history.length < this.maxRequests) {
        history.push(now);
        this.timestamps.set(key, history);
        return;
      }
      const oldest = history[0];
      const waitMs = Math.max(100, this.windowMs - (now - oldest) + 50);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

export const tmsRateLimiter = new RateLimiter(28, 60_000);
