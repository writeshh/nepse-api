import type { MarketStatus } from './types';

export interface DummyIdManagerOptions {
  fetchMarketStatus: () => Promise<MarketStatus>;
  /** Test seam for the clock. */
  now?: () => Date;
}

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/**
 * Caches the `id` from `market-open`, which seeds every POST payload id.
 *
 * The value only changes once a day, so it is fetched at most once per calendar
 * day and shared by all concurrent callers.
 */
export class DummyIdManager {
  private readonly fetchMarketStatus: () => Promise<MarketStatus>;
  private readonly now: () => Date;

  private dummyId?: number;
  private cachedOn?: string;
  private inFlight?: Promise<void>;

  constructor(options: DummyIdManagerOptions) {
    this.fetchMarketStatus = options.fetchMarketStatus;
    this.now = options.now ?? (() => new Date());
  }

  async getDummyId(): Promise<number> {
    if (this.dummyId !== undefined && this.cachedOn === dayKey(this.now())) {
      return this.dummyId;
    }
    if (!this.inFlight) {
      this.inFlight = this.refresh().finally(() => {
        this.inFlight = undefined;
      });
    }
    await this.inFlight;
    return this.dummyId as number;
  }

  /** Drop the cached id so the next call refetches. */
  invalidate(): void {
    this.cachedOn = undefined;
  }

  private async refresh(): Promise<void> {
    const status = await this.fetchMarketStatus();
    this.dummyId = status.id;
    this.cachedOn = dayKey(this.now());
  }
}
