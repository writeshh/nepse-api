/**
 * Response shapes for the NEPSE endpoints.
 *
 * NEPSE is an unofficial, undocumented API: fields appear and disappear without
 * notice. Every interface below was derived from live responses and is declared
 * open-ended so an added field never becomes a compile error.
 */

/** Allows a documented union while still accepting values NEPSE adds later. */
type Open<T extends string> = T | (string & {});

/** Objects carry unknown extra keys rather than being sealed. */
export interface Extensible {
  [key: string]: unknown;
}

export type MarketState = Open<'OPEN' | 'CLOSE'>;

export interface MarketStatus extends Extensible {
  isOpen: MarketState;
  /** Local NEPSE timestamp, e.g. `2026-08-14T15:00:00`. */
  asOf: string;
  /** Feeds the POST payload-id derivation. */
  id: number;
}

export interface SummaryItem extends Extensible {
  detail: string;
  value: number;
}

export interface NepseIndex extends Extensible {
  id: number;
  index: string;
  close: number;
  high: number;
  low: number;
  previousClose: number;
  change: number;
  perChange: number;
  fiftyTwoWeekHigh: number;
  fiftyTwoWeekLow: number;
  currentValue: number;
}

export interface SubIndex extends Extensible {
  id: number;
  index: string;
  change: number;
  perChange: number;
  currentValue: number;
}

export interface LiveMarketEntry extends Extensible {
  securityId: string;
  securityName: string;
  symbol: string;
  indexId: number;
  openPrice: number;
  highPrice: number;
  lowPrice: number;
  totalTradeQuantity: number;
  totalTradeValue: number;
  lastTradedPrice: number;
  percentageChange: number;
  lastUpdatedDateTime: string;
  lastTradedVolume: number;
  previousClose: number;
  averageTradedPrice: number;
}

export interface PriceVolumeEntry extends Extensible {
  securityId: string;
  securityName: string;
  symbol: string;
  indexId: number;
  totalTradeQuantity: number;
  lastTradedPrice: number;
  percentageChange: number;
  previousClose: number;
  closePrice: number;
}

export interface SupplyDemand extends Extensible {
  supplyList: Extensible[];
  demandList: Extensible[];
}

/** Shared by `getTopGainers` and `getTopLosers`. */
export interface TopMover extends Extensible {
  symbol: string;
  securityId: number;
  securityName: string;
  /** Last traded price. */
  ltp: number;
  /** Closing price. */
  cp: number;
  pointChange: number;
  percentageChange: number;
}

export interface TopTradeScrip extends Extensible {
  symbol: string;
  securityId: number;
  securityName: string;
  shareTraded: number;
  closingPrice: number;
}

export interface TopTransactionScrip extends Extensible {
  symbol: string;
  securityId: number;
  securityName: string;
  totalTrades: number;
  lastTradedPrice: number;
}

export interface TopTurnoverScrip extends Extensible {
  symbol: string;
  securityId: number;
  securityName: string;
  turnover: number;
  closingPrice: number;
}

export interface Company extends Extensible {
  id: number;
  companyName: string;
  symbol: string;
  securityName: string;
  status: string;
  companyEmail: string;
  website: string;
  sectorName: string;
  regulatoryBody: string;
  instrumentType: string;
}

export interface Security extends Extensible {
  id: number;
  symbol: string;
  securityName: string;
  name: string;
  activeStatus: string;
}

export interface SecurityDailyTrade extends Extensible {
  securityId: string;
  openPrice: number;
  highPrice: number;
  lowPrice: number;
  totalTradeQuantity: number;
  totalTrades: number;
  lastTradedPrice: number;
  previousClose: number;
  businessDate: string;
  closePrice: number;
  fiftyTwoWeekHigh: number;
  fiftyTwoWeekLow: number;
  lastUpdatedDateTime: string;
}

export interface CompanyDetails extends Extensible {
  securityDailyTradeDto: SecurityDailyTrade;
  security: Extensible;
  stockListedShares?: number;
  paidUpCapital?: number;
  issuedCapital?: number;
  marketCapitalization?: number;
  publicShares?: number;
  publicPercentage?: number;
  promoterShares?: number;
  promoterPercentage?: number;
}

export interface FloorSheetRow extends Extensible {
  contractId: number;
  stockSymbol: string;
  buyerMemberId: string;
  sellerMemberId: string;
  buyerBrokerName: string;
  sellerBrokerName: string;
  contractQuantity: number;
  contractRate: number;
  contractAmount: number;
  businessDate: string;
  tradeBookId: number;
  stockId: number;
  tradeTime: string;
  securityName: string;
}

export interface TodayPriceRow extends Extensible {
  id: number | null;
  businessDate: string;
  securityId: number;
  symbol: string;
  securityName: string;
  openPrice: number;
  highPrice: number;
  lowPrice: number;
  closePrice: number;
  totalTradedQuantity: number;
  totalTradedValue: number;
  previousDayClosePrice: number;
  fiftyTwoWeekHigh: number;
  fiftyTwoWeekLow: number;
  lastUpdatedTime: string;
  lastUpdatedPrice: number;
  totalTrades: number;
  averageTradedPrice: number;
  marketCapitalization: number;
}

export interface PriceVolumeHistoryRow extends Extensible {
  businessDate: string;
  totalTrades: number;
  totalTradedQuantity: number;
  totalTradedValue: number;
  highPrice: number;
  lowPrice: number;
  closePrice: number;
}

/** A single point on an intraday scrip graph. */
export interface ScripGraphPoint extends Extensible {
  contractQuantity: number | null;
  contractRate: number;
  /** Epoch seconds. */
  time: number;
}

/** Index graphs come back as `[epochSeconds, value]` pairs. */
export type IndexGraphPoint = [number, number];

/** Spring Data's page envelope, as returned by the paginated endpoints. */
export interface Page<T> extends Extensible {
  content: T[];
  totalPages: number;
  totalElements: number;
  size: number;
  number: number;
  first: boolean;
  last: boolean;
  numberOfElements: number;
  empty: boolean;
}

export interface FloorSheetPage extends Extensible {
  totalAmount: number;
  totalQty: number;
  totalTrades: number;
  floorsheets: Page<FloorSheetRow>;
}

/** Reported while `getFloorSheet` walks the pages. */
export interface FloorSheetProgress {
  fetchedPages: number;
  totalPages: number;
  rows: number;
}

/** A date accepted anywhere the API wants `YYYY-MM-DD`. */
export type DateLike = Date | string;
