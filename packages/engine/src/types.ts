/**
 * Core domain types shared by EasyBasket Electron Desktop and AWS Lambda Backend.
 * Supports EasyBasket's clean-room rules-based baskets:
 *   - US500: US Large Cap 500 (market-cap weighted)
 *   - US100: US Top 100 Growth/Tech (non-financial market-cap weighted, 9.5% cap)
 */

export type Benchmark = "US500" | "US100";

export const ALLOWED_BENCHMARKS: readonly Benchmark[] = ["US500", "US100"] as const;

export const BENCHMARK_METADATA: Record<
  Benchmark,
  { code: Benchmark; name: string; shortLabel: string; description: string }
> = {
  US500: {
    code: "US500",
    name: "US Large Cap 500",
    shortLabel: "US Large Cap 500 (US500)",
    description:
      "Independent rules-based basket of the 500 largest US-listed equities weighted by market capitalization.",
  },
  US100: {
    code: "US100",
    name: "US Top 100 Growth/Tech",
    shortLabel: "US Top 100 Growth/Tech (US100)",
    description:
      "Independent rules-based basket of the 100 largest non-financial US growth/tech equities weighted by market cap (9.5% single-stock cap).",
  },
};

export type BrokerType = "ALPACA" | "IBKR";

export type AccountScopeMode = "FULL_ACCOUNT" | "VIRTUAL_SLEEVE";

export interface SleeveConfig {
  mode: AccountScopeMode;
  /** Short identifier embedded in Alpaca client_order_id (e.g. "a1b2c3d4") */
  sleeveTag?: string | null;
  /** Total dollar capital allocated by user to this virtual sleeve */
  cashBudgetUsd?: number | null;
  /** Uninvested sleeve cash remaining (budget - sleeve buys + sleeve sells) */
  cashBalanceUsd?: number | null;
}

export interface SleevePortfolioView {
  mode: AccountScopeMode;
  sleeveTag: string;
  /** Positions strictly attributed to this sleeve (external manual shares excluded) */
  positions: PortfolioPosition[];
  /** Open tax lots strictly attributed to this sleeve (clamped to live broker qty) */
  taxLots: TaxLot[];
  /** Effective deployable cash for this sleeve: clamp(cashBalanceUsd, 0, liveBrokerCash) */
  cashUsd: number;
  /** Total sleeve equity (sleeve market value + effective sleeve cash) */
  sleeveEquityUsd: number;
  /** Market value of external/manual holdings left untouched in this brokerage account */
  untouchedExternalValueUsd: number;
  /** Tickers with external/manual shares outside this sleeve */
  untouchedExternalTickers: string[];
  /**
   * Tickers held BOTH inside this sleeve AND externally in the same broker account.
   * On Alpaca FIFO, these tickers are protected from TLH/loss-selling so sleeve sells
   * never accidentally liquidate older low-basis manual lots on Form 1099-B.
   */
  overlappingExternalTickers: string[];
}

/**
 * Broker tax-lot depletion method:
 *   - FIFO: First-In, First-Out (matches Alpaca Retail 1099-B clearing!)
 *   - HIFO: Highest-In, First-Out (matches IBKR Tax Optimizer "Highest Cost" default)
 */
export type LotAccountingMethod = "FIFO" | "HIFO";

export function defaultLotMethodForBroker(broker: BrokerType): LotAccountingMethod {
  return broker === "IBKR" ? "HIFO" : "FIFO";
}

export const ALPACA_DEFAULT_MIN_ORDER_NOTIONAL_USD = 5;
export const IBKR_DEFAULT_MIN_ORDER_NOTIONAL_USD = 250;
export const IBKR_PRO_TIERED_MIN_COMMISSION_USD = 0.35;
export const IBKR_PRO_TIERED_PER_SHARE_USD = 0.0035;

export function defaultMinOrderNotionalForBroker(broker: BrokerType): number {
  return broker === "IBKR"
    ? IBKR_DEFAULT_MIN_ORDER_NOTIONAL_USD
    : ALPACA_DEFAULT_MIN_ORDER_NOTIONAL_USD;
}

export function defaultCommissionPerOrderForBroker(broker: BrokerType): number {
  return broker === "IBKR" ? IBKR_PRO_TIERED_MIN_COMMISSION_USD : 0;
}

/**
 * Estimate single-order US equity brokerage commission.
 *   - Alpaca: $0.00
 *   - IBKR Pro Tiered: max($0.35, $0.0035 * shares), capped at 1% of trade value (min $0.01)
 */
export function estimateOrderCommissionUsd(
  notionalUsd: number,
  qty: number,
  broker: BrokerType,
  minPerOrderUsd = defaultCommissionPerOrderForBroker(broker)
): number {
  if (broker !== "IBKR" || minPerOrderUsd <= 0 || notionalUsd <= 0) return 0;
  const raw = Math.max(minPerOrderUsd, Math.abs(qty) * IBKR_PRO_TIERED_PER_SHARE_USD);
  const capped = Math.min(raw, Math.max(0.01, notionalUsd * 0.01));
  return Math.round(capped * 100) / 100;
}

export type WashSaleLockType = "LOSS_SALE_BUY_LOCK" | "RECENT_BUY_SELL_GUARD";

export type WashSaleLockSource = "DB" | "LOCAL" | "CLOUD" | "ALPACA_FILL" | "IBKR_FILL";

export interface WashSaleLock {
  ticker: string;
  identicalGroup: string;
  lockType: WashSaleLockType;
  /** YYYY-MM-DD calendar date */
  triggerDate: string;
  /** YYYY-MM-DD calendar date (strictly exclusive: active while triggerDate <= asOf < expiresOn) */
  expiresOn: string;
  sourceAccountId: string;
  realizedLossUsd: number;
  source: WashSaleLockSource;
}

export interface GuardDecision {
  allowed: boolean;
  reason: string;
  expiresOn?: string;
  blockingLocks: WashSaleLock[];
}

export interface ProposedOrder {
  accountId: string;
  ticker: string;
  action: "BUY" | "SELL";
  notionalUsd: number;
  estimatedQty: number;
  refPrice: number;
  isLossSale: boolean;
  estimatedRealizedGlUsd: number;
  reason: string;
}

export interface RejectedOrder {
  order: ProposedOrder;
  reason: string;
}

export interface SkippedGainTrim {
  ticker: string;
  excessUsd: number;
  estimatedGainUsd: number;
  reason: string;
}

export interface TaxLot {
  ticker: string;
  /** YYYY-MM-DD acquisition date */
  acquiredAt: string;
  costBasisPerShare: number;
  remainingQty: number;
  originalQty?: number;
  lotId?: number;
  source?: "INITIAL" | "REBALANCE" | "TLH_BUY" | "EXTERNAL_SYNC";
  orderId?: string;
}

export interface PortfolioPosition {
  ticker: string;
  qty: number;
  marketValue: number;
  currentPrice: number;
  avgEntryPrice: number;
  unrealizedPl?: number;
  unrealizedPlPct?: number;
}

export interface IndexConstituent {
  ticker: string;
  companyName: string;
  sector: string;
  targetWeight: number;
  marketCapUsd?: number | null;
}

export interface IndexChangeItem {
  changeType: "ADDED" | "REMOVED" | "WEIGHT_SHIFT";
  ticker: string;
  previousWeight: number | null;
  newWeight: number | null;
}

export interface EngineConfig {
  benchmark: Benchmark;
  /** Brokerage type: ALPACA ($0 commission, $5 min order) or IBKR (Pro Tiered $0.35 min, $250 min order) */
  brokerType?: BrokerType;
  /** Broker lot depletion method: FIFO (Alpaca default) or HIFO (IBKR default) */
  lotAccountingMethod?: LotAccountingMethod;
  /** Estimated minimum commission per order in USD (default $0 for Alpaca, $0.35 for IBKR Pro Tiered) */
  commissionPerOrderUsd?: number;
  /** L1 portfolio drift trigger (default 0.025 = 2.5%) */
  driftThresholdPct?: number;
  tlhEnabled?: boolean;
  /**
   * Tax-Locked Rebalancing ("Never Sell Winners at a Gain").
   * When true, drift trims NEVER sell appreciated lots at a capital gain —
   * portfolio tracks the basket via TLH proceeds and cash inflows only.
   * Defaults to `tlhEnabled` (true when TLH is active).
   */
  avoidTaxableGains?: boolean;
  /**
   * Same-Day Round-Trip / PDT & GFV Guard (FINRA Rule 4210).
   * When true (default), blocks selling any ticker already bought earlier on the same US
   * trading day and blocks buying any ticker already sold earlier on the same trading day,
   * preventing Pattern Day Trader blocks (< $25k margin) and Good Faith Violations (cash).
   */
  blockSameDayRoundTrips?: boolean;
  /** Minimum unrealized loss percentage per lot (default 0.02 = 2.0%) */
  tlhMinLossPct?: number;
  /** Minimum dollar loss per ticker harvest (default $10) */
  tlhMinLossDollars?: number;
  /** Assumed marginal short-term tax rate for estimated savings display (default 0.35) */
  tlhTaxRate?: number;
  /** Single-day mega-cap harvest underweight cap (default 0.035 = 3.5% of portfolio equity) */
  maxSingleStockHarvestUnderweight?: number;
  /**
   * Optional total daily portfolio TLH sell cap as a fraction of equity (e.g. 0.08 = 8%).
   * Automated cloud runs default to 8% so sharp broad market drops harvest highest-loss lots
   * smoothly across consecutive trading days without false-tripping the 10% circuit breaker.
   */
  maxDailyTlhSellPct?: number | null;
  /** Minimum notional order size to avoid dust trades (default $5) */
  minOrderNotional?: number;
  /** Cash buffer retained for intraday fill slippage (default 0.002 = 0.2%) */
  cashReservePct?: number;
  /** Mild turnover friction penalty (default 0.0005) */
  turnoverPenaltyGamma?: number;
  /** Ledoit-Wolf shrinkage weight toward diagonal variance (default 0.25) */
  shrinkageDelta?: number;
}

export interface ResolvedEngineConfig {
  benchmark: Benchmark;
  brokerType: BrokerType;
  lotAccountingMethod: LotAccountingMethod;
  commissionPerOrderUsd: number;
  driftThresholdPct: number;
  tlhEnabled: boolean;
  avoidTaxableGains: boolean;
  blockSameDayRoundTrips: boolean;
  tlhMinLossPct: number;
  tlhMinLossDollars: number;
  tlhTaxRate: number;
  maxSingleStockHarvestUnderweight: number;
  maxDailyTlhSellPct: number | null;
  minOrderNotional: number;
  cashReservePct: number;
  turnoverPenaltyGamma: number;
  shrinkageDelta: number;
}

export interface ConstituentDriftRow {
  ticker: string;
  companyName: string;
  sector: string;
  actualWeight: number;
  targetWeight: number;
  activeWeight: number;
  marketValue: number;
  targetValue: number;
  deltaUsd: number;
  unrealizedPl: number;
  unrealizedPlPct: number;
  washSaleStatus: "CLEAR" | "BUY_LOCKED" | "LOSS_SELL_BLOCKED" | "BOTH_LOCKED";
  washSaleExpiresOn?: string;
}

export interface DriftMetrics {
  benchmark: Benchmark;
  totalEquity: number;
  cash: number;
  cashWeight: number;
  l1DriftPct: number;
  maxSingleStockDriftPct: number;
  maxDriftTicker: string | null;
  estimatedTrackingErrorPct: number;
  driftExceedsThreshold: boolean;
  constituents: ConstituentDriftRow[];
}

export interface TradePlan {
  benchmark: Benchmark;
  lotAccountingMethod: LotAccountingMethod;
  asOfDate: string;
  shouldExecute: boolean;
  summaryReason: string;
  preDriftPct: number;
  postDriftPct: number;
  preTrackingErrorPct: number;
  postTrackingErrorPct: number;
  orders: ProposedOrder[];
  rejectedWashSaleOrders: RejectedOrder[];
  /** Orders blocked on the same US trading day to prevent FINRA PDT / Good Faith Violations */
  blockedSameDayRoundTrips: RejectedOrder[];
  /** Appreciated positions intentionally held during drift rebalancing under Tax-Locked mode */
  skippedGainTrims: SkippedGainTrim[];
  totalSoldUsd: number;
  totalBoughtUsd: number;
  estimatedHarvestedLossUsd: number;
  estimatedTaxSavingsUsd: number;
  /** Estimated total brokerage commission across approved orders ($0 for Alpaca, Pro Tiered est. for IBKR) */
  estimatedCommissionUsd: number;
}

export interface ActiveLockSummaryRow {
  ticker: string;
  identicalGroup: string;
  lockType: WashSaleLockType;
  triggerDate: string;
  expiresOn: string;
  daysRemaining: number;
  sourceAccountId: string;
  realizedLossUsd: number;
  source: WashSaleLockSource;
}
