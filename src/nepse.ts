import { HttpClient, type HttpResponse } from './http';
import { endpoint, loadNepseAssets, type NepseAssets } from './data';
import { TokenManager, WasmTokenParser } from './token';
import { DummyIdManager } from './dummy';
import { derivePayloadId, type PayloadKind } from './payload';
import {
  NepseError,
  NepseHttpError,
  NepseInvalidClientRequest,
  NepseNetworkError,
  NepseSymbolNotFound,
  NepseTokenExpired,
  httpErrorFor,
} from './errors';
import type {
  Company,
  CompanyDetails,
  DateLike,
  FloorSheetPage,
  FloorSheetProgress,
  FloorSheetRow,
  IndexGraphPoint,
  LiveMarketEntry,
  MarketStatus,
  NepseIndex,
  Page,
  PriceVolumeEntry,
  PriceVolumeHistoryRow,
  ScripGraphPoint,
  Security,
  SubIndex,
  SummaryItem,
  SupplyDemand,
  TodayPriceRow,
  TopMover,
  TopTradeScrip,
  TopTransactionScrip,
  TopTurnoverScrip,
} from './types';

export interface NepseOptions {
  /** Defaults to `https://www.nepalstock.com`. */
  baseUrl?: string;
  /** Verify NEPSE's TLS certificate. Default `true`. */
  verifyTls?: boolean;
  /** Speak HTTP/2. Default `false`. */
  http2?: boolean;
  /** Per-request timeout in milliseconds. Default 30000. */
  timeoutMs?: number;
  /** Retries per request after a transient failure. Default 3. */
  maxRetries?: number;
  /** Base delay for the exponential backoff between retries. Default 300ms. */
  retryDelayMs?: number;
  /** Rows per page on the paginated endpoints. Default 500 (NEPSE's maximum). */
  pageSize?: number;
  /**
   * Pages fetched in parallel when walking a paginated endpoint. Default 3.
   *
   * NEPSE starts dropping connections at 4 and above, and raising it buys no
   * speed — the full floorsheet takes about the same time at 2, 3 or 4.
   */
  concurrency?: number;
}

export interface FloorSheetOptions {
  /** Called after each page arrives. */
  onProgress?: (progress: FloorSheetProgress) => void;
  /** Overrides the client-wide concurrency for this call. */
  concurrency?: number;
}

export interface FloorSheetOfOptions extends FloorSheetOptions {
  /**
   * Download the whole session floorsheet and filter it locally, instead of
   * calling the per-symbol endpoint that NEPSE currently blocks.
   */
  viaFullFloorSheet?: boolean;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Render a date as NEPSE's `YYYY-MM-DD`.
 *
 * Deliberately uses local calendar parts: `toISOString()` is UTC, which lands on
 * the previous day for anyone in Nepal (UTC+05:45) before quarter to six in the
 * morning.
 */
export function formatDate(value: DateLike): string {
  if (typeof value === 'string') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new NepseError(`Expected a date shaped YYYY-MM-DD, got "${value}"`);
    }
    return value;
  }
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new NepseError(`Expected a Date or a YYYY-MM-DD string, got ${String(value)}`);
  }
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${value.getFullYear()}-${month}-${day}`;
}

/** Run `task` over `items`, keeping at most `limit` in flight and preserving order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;

  const workers = Array.from({ length: Math.min(Math.max(limit, 1), items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index], index);
    }
  });

  await Promise.all(workers);
  return results;
}

/**
 * A native Node client for NEPSE's unofficial API.
 *
 * Every method returns a Promise. Instances hold a keep-alive socket pool; call
 * {@link Nepse.close} when you are done with one in a long-lived process.
 */
export class Nepse {
  private readonly assets: NepseAssets;
  private readonly baseUrl: string;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly pageSize: number;
  private readonly concurrency: number;
  private readonly timeoutMs: number;
  private readonly useHttp2: boolean;

  private verifyTls: boolean;
  private http: HttpClient;
  private tokens: TokenManager;
  private readonly dummyIds: DummyIdManager;

  private companyIdMap?: Record<string, number>;
  private securityIdMap?: Record<string, number>;
  private sectorScrips?: Record<string, string[]>;

  constructor(options: NepseOptions = {}) {
    this.assets = loadNepseAssets();
    this.baseUrl = (options.baseUrl ?? 'https://www.nepalstock.com').replace(/\/+$/, '');
    this.verifyTls = options.verifyTls ?? true;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.useHttp2 = options.http2 ?? false;
    this.maxRetries = options.maxRetries ?? 3;
    this.retryDelayMs = options.retryDelayMs ?? 300;
    this.pageSize = options.pageSize ?? 500;
    this.concurrency = options.concurrency ?? 3;

    this.http = this.createHttpClient();
    this.tokens = this.createTokenManager();
    this.dummyIds = new DummyIdManager({ fetchMarketStatus: () => this.getMarketStatus() });
  }

  // ---------------------------------------------------------------- lifecycle

  /**
   * Turn TLS certificate verification on or off.
   *
   * NEPSE's chain is occasionally misconfigured. Disabling verification drops
   * the protection against a man-in-the-middle, so prefer installing the
   * missing root certificate where you can.
   */
  setTLSVerification(enabled: boolean): void {
    if (enabled === this.verifyTls) return;
    this.verifyTls = enabled;
    this.http.close();
    this.http = this.createHttpClient();
    // The token manager holds a reference to the old client.
    this.tokens = this.createTokenManager();
  }

  /** Release pooled sockets. The instance is unusable afterwards. */
  close(): void {
    this.http.close();
  }

  private createHttpClient(): HttpClient {
    return new HttpClient({
      baseUrl: this.baseUrl,
      verifyTls: this.verifyTls,
      timeoutMs: this.timeoutMs,
      http2: this.useHttp2,
    });
  }

  private parserPromise?: Promise<WasmTokenParser>;

  private createTokenManager(): TokenManager {
    return new TokenManager({
      http: this.http,
      tokenPath: '/api/authenticate/prove',
      // css.wasm is compiled once per client and reused across token managers.
      loadParser: () => (this.parserPromise ??= WasmTokenParser.load(this.assets.wasmPath)),
      headers: () => this.baseHeaders(),
    });
  }

  // ------------------------------------------------------------------ plumbing

  private baseHeaders(): Record<string, string> {
    return {
      ...this.assets.headers,
      Referer: `${this.baseUrl}/`,
      Origin: this.baseUrl,
    };
  }

  private authHeaders(accessToken: string): Record<string, string> {
    return {
      ...this.baseHeaders(),
      Authorization: `Salter ${accessToken}`,
      'Content-Type': 'application/json',
    };
  }

  private unwrap<T>(response: HttpResponse<T>, method: string, path: string): T {
    if (response.status >= 200 && response.status < 300) {
      // Some endpoints (market depth outside trading hours) answer 200 with an
      // empty body; `null` is the honest value there.
      return response.data as T;
    }
    throw httpErrorFor({ status: response.status, method, url: this.baseUrl + path, body: response.text });
  }

  private isRetryable(error: unknown): boolean {
    if (error instanceof NepseNetworkError) return true;
    if (error instanceof NepseTokenExpired) return true;
    // A 400 on a POST usually means the derived payload id went stale.
    if (error instanceof NepseInvalidClientRequest) return true;
    if (error instanceof NepseHttpError) return error.status >= 500 || error.status === 429;
    return false;
  }

  /** Retry transient failures with exponential backoff, refreshing state that may be stale. */
  private async withRetry<T>(operation: () => Promise<T>): Promise<T> {
    let lastError: unknown;

    for (let attempt = 0; ; attempt++) {
      try {
        return await operation();
      } catch (error) {
        lastError = error;
        if (!this.isRetryable(error) || attempt >= this.maxRetries) break;

        if (error instanceof NepseTokenExpired) {
          this.tokens.invalidate();
        } else if (error instanceof NepseInvalidClientRequest) {
          this.tokens.invalidate();
          this.dummyIds.invalidate();
        } else if (error instanceof NepseNetworkError) {
          // The pooled sockets may all have been reaped together; retrying on
          // one of them would fail exactly the same way.
          this.http.resetConnections();
        }

        const backoff = this.retryDelayMs * 2 ** attempt;
        await sleep(backoff + Math.random() * this.retryDelayMs);
      }
    }
    throw lastError;
  }

  private async get<T>(path: string): Promise<T> {
    return this.withRetry(async () => {
      const { accessToken } = await this.getAuth();
      const response = await this.http.get<T>(path, { headers: this.authHeaders(accessToken) });
      return this.unwrap<T>(response, 'GET', path);
    });
  }

  /**
   * POST an endpoint whose body is a derived id.
   *
   * The id is computed from the same salts as the Authorization header on every
   * attempt, so a token rotating mid-flight cannot produce a mismatched pair.
   */
  private async postWithPayloadId<T>(path: string, kind: PayloadKind): Promise<T> {
    return this.withRetry(async () => {
      const dummyId = await this.dummyIds.getDummyId();
      const { accessToken, salts } = await this.getAuth();
      const id = this.derivePayloadId(kind, dummyId, salts);
      const response = await this.http.post<T>(path, {
        headers: this.authHeaders(accessToken),
        body: JSON.stringify({ id }),
      });
      return this.unwrap<T>(response, 'POST', path);
    });
  }

  private getAuth(): Promise<{ accessToken: string; salts: number[] }> {
    return this.tokens.getCredentials();
  }

  private derivePayloadId(kind: PayloadKind, dummyId: number, salts: readonly number[]): number {
    return derivePayloadId({ kind, dummyId, salts, dummyData: this.assets.dummyData, day: new Date().getDate() });
  }

  /** Walk every page of a Spring-style paginated endpoint. */
  private async collectPages<T>(
    firstPage: Page<T>,
    fetchPage: (page: number) => Promise<Page<T>>,
    options: FloorSheetOptions = {}
  ): Promise<T[]> {
    const totalPages = firstPage.totalPages ?? 1;
    let fetched = 1;
    let rows = firstPage.content.length;
    options.onProgress?.({ fetchedPages: fetched, totalPages, rows });

    if (totalPages <= 1) return [...firstPage.content];

    const pageNumbers = Array.from({ length: totalPages - 1 }, (_, i) => i + 1);
    const pages = await mapWithConcurrency(pageNumbers, options.concurrency ?? this.concurrency, async (page) => {
      const result = await fetchPage(page);
      const content = result?.content ?? [];
      fetched += 1;
      rows += content.length;
      options.onProgress?.({ fetchedPages: fetched, totalPages, rows });
      return content;
    });

    return [firstPage.content, ...pages].flat();
  }

  private async resolveSecurityId(symbol: string): Promise<number> {
    const map = await this.getSecurityIDKeyMap();
    const id = map[symbol.toUpperCase()];
    if (id === undefined) throw new NepseSymbolNotFound(symbol);
    return id;
  }

  private path(name: string): string {
    return endpoint(this.assets, name);
  }

  // ------------------------------------------------------------ GET endpoints

  /** Whether the market is open, plus the daily id the POST payloads are built from. */
  getMarketStatus(): Promise<MarketStatus> {
    return this.get<MarketStatus>(this.path('nepse_open_url'));
  }

  /** Alias of {@link Nepse.getMarketStatus}, kept for parity with the Python library. */
  isNepseOpen(): Promise<MarketStatus> {
    return this.getMarketStatus();
  }

  getPriceVolume(): Promise<PriceVolumeEntry[]> {
    return this.get<PriceVolumeEntry[]>(this.path('price_volume_url'));
  }

  getSummary(): Promise<SummaryItem[]> {
    return this.get<SummaryItem[]>(this.path('summary_url'));
  }

  getTopTenTradeScrips(): Promise<TopTradeScrip[]> {
    return this.get<TopTradeScrip[]>(this.path('top_ten_trade_url'));
  }

  getTopTenTransactionScrips(): Promise<TopTransactionScrip[]> {
    return this.get<TopTransactionScrip[]>(this.path('top_ten_transaction_url'));
  }

  getTopTenTurnoverScrips(): Promise<TopTurnoverScrip[]> {
    return this.get<TopTurnoverScrip[]>(this.path('top_ten_turnover_url'));
  }

  getSupplyDemand(): Promise<SupplyDemand> {
    return this.get<SupplyDemand>(this.path('supply_demand_url'));
  }

  getTopGainers(): Promise<TopMover[]> {
    return this.get<TopMover[]>(this.path('top_gainers_url'));
  }

  getTopLosers(): Promise<TopMover[]> {
    return this.get<TopMover[]>(this.path('top_losers_url'));
  }

  getNepseIndex(): Promise<NepseIndex[]> {
    return this.get<NepseIndex[]>(this.path('nepse_index_url'));
  }

  getNepseSubIndices(): Promise<SubIndex[]> {
    return this.get<SubIndex[]>(this.path('nepse_subindices_url'));
  }

  getLiveMarket(): Promise<LiveMarketEntry[]> {
    return this.get<LiveMarketEntry[]>(this.path('live-market'));
  }

  /** Order book for a symbol. NEPSE answers with an empty body outside trading hours. */
  getSymbolMarketDepth(symbol: string): Promise<unknown> {
    return this.resolveSecurityId(symbol).then((id) => this.get<unknown>(`${this.path('market-depth')}${id}/`));
  }

  // ------------------------------------------------------------------ listings

  async getCompanyList(): Promise<Company[]> {
    return this.get<Company[]>(this.path('company_list_url'));
  }

  async getSecurityList(): Promise<Security[]> {
    return this.get<Security[]>(this.path('security_list_url'));
  }

  /** Symbols grouped by sector. Securities with no matching company are promoter shares. */
  async getSectorScrips(): Promise<Record<string, string[]>> {
    if (!this.sectorScrips) {
      const [companies, securities] = await Promise.all([this.getCompanyList(), this.getSecurityList()]);
      const sectorBySymbol = new Map(companies.map((company) => [company.symbol, company.sectorName]));

      const grouped: Record<string, string[]> = {};
      for (const security of securities) {
        const sector = sectorBySymbol.get(security.symbol) ?? 'Promoter Share';
        (grouped[sector] ??= []).push(security.symbol);
      }
      this.sectorScrips = grouped;
    }
    return structuredClone(this.sectorScrips);
  }

  async getCompanyIDKeyMap(forceUpdate = false): Promise<Record<string, number>> {
    if (!this.companyIdMap || forceUpdate) {
      const companies = await this.getCompanyList();
      this.companyIdMap = Object.fromEntries(companies.map((company) => [company.symbol, company.id]));
    }
    return { ...this.companyIdMap };
  }

  async getSecurityIDKeyMap(forceUpdate = false): Promise<Record<string, number>> {
    if (!this.securityIdMap || forceUpdate) {
      const securities = await this.getSecurityList();
      this.securityIdMap = Object.fromEntries(securities.map((security) => [security.symbol, security.id]));
    }
    return { ...this.securityIdMap };
  }

  // -------------------------------------------------------------- index graphs

  /** Fetch an index graph by its `API_ENDPOINTS.json` key. */
  getIndexGraph(endpointName: string): Promise<IndexGraphPoint[]> {
    return this.postWithPayloadId<IndexGraphPoint[]>(this.path(endpointName), 'index');
  }

  getDailyNepseIndexGraph(): Promise<IndexGraphPoint[]> {
    return this.getIndexGraph('nepse_index_daily_graph');
  }
  getDailySensitiveIndexGraph(): Promise<IndexGraphPoint[]> {
    return this.getIndexGraph('sensitive_index_daily_graph');
  }
  getDailyFloatIndexGraph(): Promise<IndexGraphPoint[]> {
    return this.getIndexGraph('float_index_daily_graph');
  }
  getDailySensitiveFloatIndexGraph(): Promise<IndexGraphPoint[]> {
    return this.getIndexGraph('sensitive_float_index_daily_graph');
  }
  getDailyBankSubindexGraph(): Promise<IndexGraphPoint[]> {
    return this.getIndexGraph('banking_sub_index_graph');
  }
  getDailyDevelopmentBankSubindexGraph(): Promise<IndexGraphPoint[]> {
    return this.getIndexGraph('development_bank_sub_index_graph');
  }
  getDailyFinanceSubindexGraph(): Promise<IndexGraphPoint[]> {
    return this.getIndexGraph('finance_sub_index_graph');
  }
  getDailyHotelTourismSubindexGraph(): Promise<IndexGraphPoint[]> {
    return this.getIndexGraph('hotel_tourism_sub_index_graph');
  }
  getDailyHydroSubindexGraph(): Promise<IndexGraphPoint[]> {
    return this.getIndexGraph('hydro_sub_index_graph');
  }
  getDailyInvestmentSubindexGraph(): Promise<IndexGraphPoint[]> {
    return this.getIndexGraph('investment_sub_index_graph');
  }
  getDailyLifeInsuranceSubindexGraph(): Promise<IndexGraphPoint[]> {
    return this.getIndexGraph('life_insurance_sub_index_graph');
  }
  getDailyManufacturingSubindexGraph(): Promise<IndexGraphPoint[]> {
    return this.getIndexGraph('manufacturing_sub_index_graph');
  }
  getDailyMicrofinanceSubindexGraph(): Promise<IndexGraphPoint[]> {
    return this.getIndexGraph('microfinance_sub_index_graph');
  }
  getDailyMutualfundSubindexGraph(): Promise<IndexGraphPoint[]> {
    return this.getIndexGraph('mutual_fund_sub_index_graph');
  }
  getDailyNonLifeInsuranceSubindexGraph(): Promise<IndexGraphPoint[]> {
    return this.getIndexGraph('non_life_insurance_sub_index_graph');
  }
  getDailyOthersSubindexGraph(): Promise<IndexGraphPoint[]> {
    return this.getIndexGraph('others_sub_index_graph');
  }
  getDailyTradingSubindexGraph(): Promise<IndexGraphPoint[]> {
    return this.getIndexGraph('trading_sub_index_graph');
  }

  // -------------------------------------------------------------- per - symbol

  /** Company profile plus the day's trade summary. */
  async getCompanyDetails(symbol: string): Promise<CompanyDetails> {
    const id = await this.resolveSecurityId(symbol);
    return this.postWithPayloadId<CompanyDetails>(`${this.path('company_details')}${id}`, 'scrip');
  }

  /** Intraday price points for a symbol. */
  async getDailyScripPriceGraph(symbol: string): Promise<ScripGraphPoint[]> {
    const id = await this.resolveSecurityId(symbol);
    return this.postWithPayloadId<ScripGraphPoint[]>(`${this.path('company_daily_graph')}${id}`, 'scrip');
  }

  /**
   * Daily OHLC history for a symbol.
   *
   * Defaults to the last 365 days. NEPSE rejects the request outright if either
   * bound is missing, so both are always sent.
   */
  async getCompanyPriceVolumeHistory(
    symbol: string,
    startDate?: DateLike,
    endDate?: DateLike
  ): Promise<PriceVolumeHistoryRow[]> {
    const id = await this.resolveSecurityId(symbol);
    const end = endDate ? formatDate(endDate) : formatDate(new Date());
    const start = startDate
      ? formatDate(startDate)
      : formatDate(new Date(Date.now() - 365 * 24 * 60 * 60 * 1000));

    const base = `${this.path('company_price_volume_history')}${id}?&size=${this.pageSize}&startDate=${start}&endDate=${end}`;
    const firstPage = await this.get<Page<PriceVolumeHistoryRow>>(base);
    if (!firstPage) return [];

    return this.collectPages(firstPage, (page) => this.get<Page<PriceVolumeHistoryRow>>(`${base}&page=${page}`));
  }

  // -------------------------------------------------------------- floor sheets

  /** Closing prices for every scrip on a given business day (today by default). */
  async getPriceVolumeHistory(businessDate?: DateLike): Promise<TodayPriceRow[]> {
    const date = businessDate ? formatDate(businessDate) : '';
    const base = `${this.path('todays_price')}?&size=${this.pageSize}&businessDate=${date}`;
    const firstPage = await this.postWithPayloadId<Page<TodayPriceRow>>(base, 'floorsheet');
    if (!firstPage) return [];

    return this.collectPages(firstPage, (page) =>
      this.postWithPayloadId<Page<TodayPriceRow>>(`${base}&page=${page}`, 'floorsheet')
    );
  }

  /**
   * Every trade of the current session.
   *
   * This is tens of thousands of rows across dozens of pages; pass `onProgress`
   * to follow along.
   */
  async getFloorSheet(options: FloorSheetOptions = {}): Promise<FloorSheetRow[]> {
    const base = `${this.path('floor_sheet')}?&size=${this.pageSize}&sort=contractId,desc`;
    const firstPage = await this.postWithPayloadId<FloorSheetPage>(base, 'floorsheet');
    if (!firstPage?.floorsheets) return [];

    return this.collectPages(
      firstPage.floorsheets,
      async (page) => (await this.postWithPayloadId<FloorSheetPage>(`${base}&page=${page}`, 'floorsheet')).floorsheets,
      options
    );
  }

  /**
   * Every trade of one symbol on a given business day (today by default).
   *
   * NEPSE currently blocks the per-symbol floorsheet route at its edge and
   * answers 403 for everyone. Pass `viaFullFloorSheet` to get the same rows by
   * downloading the whole session's floorsheet and filtering it — correct, but
   * tens of thousands of rows for one symbol's worth of output.
   */
  async getFloorSheetOf(
    symbol: string,
    businessDate?: DateLike,
    options: FloorSheetOfOptions = {}
  ): Promise<FloorSheetRow[]> {
    const wanted = symbol.toUpperCase();

    if (options.viaFullFloorSheet) {
      if (businessDate && formatDate(businessDate) !== formatDate(new Date())) {
        throw new NepseError(
          'viaFullFloorSheet can only serve the current session, so it cannot honour a past businessDate.'
        );
      }
      const rows = await this.getFloorSheet(options);
      return rows.filter((row) => row.stockSymbol?.toUpperCase() === wanted);
    }

    const id = await this.resolveSecurityId(symbol);
    const date = businessDate ? formatDate(businessDate) : formatDate(new Date());
    const base = `${this.path('company_floorsheet')}${id}?&businessDate=${date}&size=${this.pageSize}&sort=contractId,desc`;

    let firstPage: FloorSheetPage;
    try {
      firstPage = await this.postWithPayloadId<FloorSheetPage>(base, 'floorsheet');
    } catch (error) {
      if (error instanceof NepseHttpError && error.status === 403) {
        throw new NepseHttpError(
          `NEPSE is blocking the per-symbol floorsheet endpoint (HTTP 403 for ${base}). ` +
            'Retry with { viaFullFloorSheet: true } to filter the full session floorsheet instead.',
          { status: error.status, method: error.method, url: error.url, body: error.body }
        );
      }
      throw error;
    }
    if (!firstPage?.floorsheets) return [];

    return this.collectPages(
      firstPage.floorsheets,
      async (page) => (await this.postWithPayloadId<FloorSheetPage>(`${base}&page=${page}`, 'floorsheet')).floorsheets,
      options
    );
  }
}

/**
 * Alias of {@link Nepse}.
 *
 * The Python library splits sync and async clients; in Node every call is
 * already asynchronous, so both names refer to the same class.
 */
export const AsyncNepse = Nepse;
export type AsyncNepse = Nepse;
