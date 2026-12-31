export type Benchmark = "US500" | "US100";

export type BrokerType = "ALPACA" | "IBKR";

export type AccountScopeMode = "FULL_ACCOUNT" | "VIRTUAL_SLEEVE";

export type LotAccountingMethod = "FIFO" | "HIFO";

export const BENCHMARK_LABELS: Record<Benchmark, string> = {
  US500: "US Large Cap 500 (US500)",
  US100: "US Top 100 Growth/Tech (US100)",
};

export interface AuthConfig {
  region: string;
  userPoolId: string;
  clientId: string;
  cognitoDomain: string;
  apiUrl: string;
  cognitoConfigured: boolean;
  googleConfigured: boolean;
  localDevAuthAllowed?: boolean;
  hardwareEncryptionActive: boolean;
}

export interface AuthSession {
  userId: string;
  email: string;
  displayName: string;
  provider: "COGNITO" | "GOOGLE";
  idToken: string;
  accessToken: string;
  expiresAt: number;
  isLocalDevSession?: boolean;
}

export interface AccountConfig {
  id: string;
  userId: string;
  label: string;
  brokerType: BrokerType;
  alpacaAccountNumber?: string;
  ibkrGatewayUrl?: string;
  isPaper: boolean;
  benchmark: Benchmark;
  lotAccountingMethod: LotAccountingMethod;
  autoRebalanceEnabled: boolean;
  hasServerKey: boolean;
  secretDeletedAt?: string | null;
  driftThresholdPct: number;
  tlhEnabled: boolean;
  avoidTaxableGains: boolean;
  tlhMinLossPct: number;
  tlhMinLossDollars: number;
  tlhTaxRate: number;
  washSaleBufferDays: number;
  lastRebalancedAt?: string | null;
  lastDriftPct?: number | null;
  createdAt: string;
  needsLocalKeyReentry?: boolean;
  sleeveMode?: AccountScopeMode;
  sleeveTag?: string | null;
  sleeveCashBudgetUsd?: number | null;
  sleeveCashBalanceUsd?: number | null;
}

export interface SleeveSummary {
  mode: "VIRTUAL_SLEEVE";
  sleeveTag: string;
  cashBudgetUsd: number;
  cashBalanceUsd: number;
  effectiveCashUsd: number;
  sleeveEquityUsd: number;
  untouchedExternalValueUsd: number;
  untouchedExternalTickers: string[];
  overlappingExternalTickers: string[];
}

export interface TaxLotItem {
  ticker: string;
  acquiredAt: string;
  costBasisPerShare: number;
  remainingQty: number;
  originalQty?: number;
  source?: string;
}

export interface WashSaleLock {
  id: string;
  userId: string;
  sourceAccountId: string;
  ticker: string;
  identicalGroup: string;
  lockType: "LOSS_SALE_BUY_LOCK" | "RECENT_BUY_SELL_GUARD";
  triggerDate: string;
  expiresOn: string;
  realizedLossUsd: number;
  source: "LOCAL" | "CLOUD" | "ALPACA_FILL" | "IBKR_FILL";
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

export interface DriftSummary {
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

export interface PortfolioPayload {
  account: AccountConfig;
  alpacaAccount: {
    account_number: string;
    status: string;
    cash: string;
    equity: string;
    last_equity: string;
    buying_power: string;
    portfolio_value: string;
  };
  positions: Array<{
    ticker: string;
    qty: number;
    marketValue: number;
    currentPrice: number;
    avgEntryPrice: number;
    unrealizedPl: number;
    unrealizedPlPct: number;
  }>;
  taxLots: TaxLotItem[];
  clock: { is_open: boolean; next_open: string; next_close: string };
  drift: DriftSummary;
  sleeveSummary?: SleeveSummary | null;
  indexSource: string;
  recentIndexChanges: Array<{
    id?: number;
    benchmark: Benchmark;
    change_type: "ADDED" | "REMOVED" | "WEIGHT_SHIFT";
    ticker: string;
    previous_weight?: number | null;
    new_weight?: number | null;
    quarter_label: string;
    detected_at?: string;
  }>;
  activeWashSaleLocks: WashSaleLock[];
}

export interface ProposedTrade {
  ticker: string;
  action: "BUY" | "SELL";
  notionalUsd: number;
  estimatedQty: number;
  refPrice: number;
  isLossSale: boolean;
  estimatedRealizedGlUsd: number;
  reason: string;
}

export interface ManualRebalanceOverrides {
  overrideTaxLocked?: boolean;
  overrideWashSaleGuard?: boolean;
}

export interface RebalancePlan {
  benchmark: Benchmark;
  lotAccountingMethod: LotAccountingMethod;
  asOfDate: string;
  shouldExecute: boolean;
  summaryReason: string;
  preDriftPct: number;
  postDriftPct: number;
  preTrackingErrorPct: number;
  postTrackingErrorPct: number;
  orders: ProposedTrade[];
  blockedByWashSale: Array<{ ticker: string; action: "BUY" | "SELL"; reason: string }>;
  blockedByPdtGuard?: Array<{ ticker: string; action: "BUY" | "SELL"; reason: string }>;
  skippedGainTrims: Array<{ ticker: string; excessUsd: number; estimatedGainUsd: number; reason: string }>;
  totalSoldUsd: number;
  totalBoughtUsd: number;
  estimatedHarvestedLossUsd: number;
  estimatedTaxSavingsUsd: number;
  estimatedCommissionUsd?: number;
}

export interface RebalanceEvent {
  id: string;
  userId: string;
  accountId: string;
  eventType: "MANUAL_REBALANCE" | "AUTO_REBALANCE" | "MANUAL_TLH" | "AUTO_TLH";
  executionSource: "DESKTOP_LOCAL" | "CLOUD_CRON";
  benchmark: Benchmark;
  preDriftPct: number;
  postDriftPct: number;
  totalSoldUsd: number;
  totalBoughtUsd: number;
  harvestedLossUsd: number;
  estimatedTaxSavingsUsd: number;
  executedAt: string;
  notes: string;
  trades: Array<{
    action: "BUY" | "SELL";
    ticker: string;
    qty: number;
    priceUsd: number;
    notionalUsd: number;
    realizedGainLossUsd?: number;
    alpacaOrderId?: string;
  }>;
}

export interface TlhSummaryPayload {
  totals: {
    totalEvents: number;
    tlhEventsCount: number;
    totalHarvestedLossUsd: number;
    totalEstimatedTaxSavingsUsd: number;
    totalSoldUsd: number;
    totalBoughtUsd: number;
  };
  monthly: Array<{
    month: string;
    harvestedLossUsd: number;
    taxSavingsUsd: number;
    cumulativeLossUsd: number;
    events: number;
  }>;
  events: RebalanceEvent[];
  activeWashSaleLocks: WashSaleLock[];
}

export type FeedbackCategory = "FEATURE_REQUEST" | "BUG_REPORT" | "GENERAL";

export interface FeedbackItem {
  id: string;
  userId: string;
  category: FeedbackCategory;
  title: string;
  details: string;
  appVersion: string;
  diagnostics?: Record<string, unknown>;
  syncedToCloud: boolean;
  createdAt: string;
}

export interface IbkrGatewayCheckResult {
  reachable: boolean;
  authenticated: boolean;
  gatewayUrl: string;
  accounts: Array<{ accountId: string; displayName: string; isPaper: boolean }>;
  error?: string;
}

declare global {
  interface Window {
    easybasket: {
      getAuthConfig: () => Promise<AuthConfig>;
      getSession: () => Promise<AuthSession | null>;
      signInCognito: (email: string, password: string) => Promise<AuthSession>;
      signUpCognito: (email: string, password: string, fullName?: string) => Promise<{ userSub: string; userConfirmed: boolean; isLocalDev?: boolean }>;
      confirmSignUp: (email: string, code: string) => Promise<{ confirmed: boolean }>;
      startForgotPassword: (email: string) => Promise<{ sent: boolean; deliveryDestination?: string; isLocalDev?: boolean }>;
      confirmForgotPassword: (email: string, code: string, newPassword: string) => Promise<{ reset: boolean; isLocalDev?: boolean }>;
      signInGoogle: () => Promise<AuthSession>;
      signOut: () => Promise<{ signedOut: boolean }>;
      getTosStatus: () => Promise<{ accepted: boolean; version: string | null; acceptedAt: string | null }>;
      acceptTos: (version: string) => Promise<{ accepted: boolean; version: string; acceptedAt: string }>;
      ibkrCheckGateway: (gatewayUrl?: string) => Promise<IbkrGatewayCheckResult>;
      ibkrOpenGatewayLogin: (gatewayUrl?: string) => Promise<{ opened: boolean; gatewayUrl: string }>;
      listAccounts: () => Promise<{ accounts: AccountConfig[]; hardwareEncryptionActive: boolean }>;
      addAccount: (payload: {
        label: string;
        brokerType: BrokerType;
        apiKey?: string;
        apiSecret?: string;
        ibkrGatewayUrl?: string;
        ibkrAccountId?: string;
        isPaper: boolean;
        benchmark: Benchmark;
        lotAccountingMethod: LotAccountingMethod;
        driftThresholdPct: number;
        tlhEnabled: boolean;
        avoidTaxableGains?: boolean;
        tlhMinLossPct: number;
        tlhMinLossDollars: number;
        tlhTaxRate: number;
        sleeveMode?: AccountScopeMode;
        sleeveCashBudgetUsd?: number | null;
      }) => Promise<{ account: AccountConfig }>;
      updateAccountSettings: (accountId: string, patch: Partial<AccountConfig>) => Promise<{ account: AccountConfig }>;
      updateLocalKey: (
        accountId: string,
        apiKey: string,
        apiSecret: string,
        syncToCloud?: boolean
      ) => Promise<{ account: AccountConfig; syncedToCloud?: boolean }>;
      deleteAccount: (accountId: string) => Promise<{ deleted: boolean; accountId: string }>;
      enableAutoRebalance: (payload: {
        accountId: string;
        apiKey: string;
        apiSecret: string;
        confirmedServerStorage: boolean;
      }) => Promise<{
        account: AccountConfig;
        storedAtUtc: string;
        backendSynced: boolean;
        marketIsOpen?: boolean;
        adHocRebalanceTriggered?: boolean;
        message: string;
      }>;
      disableAutoRebalance: (accountId: string) => Promise<{
        account: AccountConfig;
        apiKeyDeleted: boolean;
        forceDeletedWithoutRecovery: boolean;
        deletedAtUtc: string;
        backendSynced: boolean;
        message: string;
      }>;
      fetchPortfolio: (accountId: string) => Promise<PortfolioPayload>;
      previewRebalance: (
        accountId: string,
        forceRebalance: boolean,
        overrides?: ManualRebalanceOverrides
      ) => Promise<{ plan: RebalancePlan; activeWashSaleLocks: WashSaleLock[] }>;
      executeLocalRebalance: (
        accountId: string,
        forceRebalance: boolean,
        overrides?: ManualRebalanceOverrides
      ) => Promise<{ executed: boolean; event?: RebalanceEvent; plan: RebalancePlan }>;
      getTlhSummary: (accountId?: string) => Promise<TlhSummaryPayload>;
      getWashSaleLocks: () => Promise<{ asOfDate: string; activeLocks: WashSaleLock[] }>;
      getIndexChanges: (benchmark: Benchmark) => Promise<{ constituents: unknown[]; recentChanges: unknown[]; source: string }>;
      submitFeedback: (payload: {
        category: FeedbackCategory;
        title: string;
        details: string;
        includeDiagnostics?: boolean;
        context?: { activeBenchmark?: string | null; activeBrokerType?: string | null };
      }) => Promise<{ feedback: FeedbackItem }>;
      listFeedback: () => Promise<{ feedback: FeedbackItem[] }>;
    };
  }
}
