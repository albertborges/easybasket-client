import { contextBridge, ipcRenderer } from "electron";

/**
 * Unwraps Electron's verbose `"Error invoking remote method '<channel>': Error: ..."`
 * prefix so every IPC rejection reaches the UI as a clean, readable Error message.
 */
async function invokeClean<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
  try {
    return (await ipcRenderer.invoke(channel, ...args)) as T;
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err ?? "");
    const clean = raw
      .replace(/^Error invoking remote method '[^']+':\s*/i, "")
      .replace(/^(?:Error|TypeError|RangeError|SyntaxError):\s*/i, "")
      .trim();
    throw new Error(clean || "Something went wrong. Please try again.");
  }
}

export const easybasketBridge = {
  // Auth (Custom Cognito + In-App Google — no external redirect)
  getAuthConfig: () => invokeClean("auth:get-config"),
  getSession: () => invokeClean("auth:get-session"),
  signInCognito: (email: string, password: string) =>
    invokeClean("auth:sign-in-cognito", { email, password }),
  signUpCognito: (email: string, password: string, fullName?: string) =>
    invokeClean("auth:sign-up-cognito", { email, password, fullName }),
  confirmSignUp: (email: string, code: string) =>
    invokeClean("auth:confirm-sign-up", { email, code }),
  startForgotPassword: (email: string) =>
    invokeClean("auth:forgot-password", { email }),
  confirmForgotPassword: (email: string, code: string, newPassword: string) =>
    invokeClean("auth:confirm-forgot-password", { email, code, newPassword }),
  signInGoogle: () => invokeClean("auth:sign-in-google"),
  signOut: () => invokeClean("auth:sign-out"),

  // Terms of Service & Local Key Guarantee
  getTosStatus: () => invokeClean("tos:get-status"),
  acceptTos: (version: string) => invokeClean("tos:accept", { version }),

  // IBKR Client Portal Gateway Helpers (strictly local localhost:5000 2FA session)
  ibkrCheckGateway: (gatewayUrl?: string) =>
    invokeClean("ibkr:check-gateway", { gatewayUrl }),
  ibkrOpenGatewayLogin: (gatewayUrl?: string) =>
    invokeClean("ibkr:open-gateway-login", { gatewayUrl }),

  // Multi-Broker Account Management (Alpaca FIFO + IBKR HIFO — keys stay strictly local when manual!)
  listAccounts: () => invokeClean("accounts:list"),
  addAccount: (payload: {
    label: string;
    brokerType: "ALPACA" | "IBKR";
    apiKey?: string;
    apiSecret?: string;
    ibkrGatewayUrl?: string;
    ibkrAccountId?: string;
    isPaper: boolean;
    benchmark: "US500" | "US100";
    lotAccountingMethod: "FIFO" | "HIFO";
    driftThresholdPct: number;
    tlhEnabled: boolean;
    avoidTaxableGains?: boolean;
    tlhMinLossPct: number;
    tlhMinLossDollars: number;
    tlhTaxRate: number;
  }) => invokeClean("accounts:add", payload),
  updateAccountSettings: (
    accountId: string,
    patch: {
      label?: string;
      benchmark?: "US500" | "US100";
      lotAccountingMethod?: "FIFO" | "HIFO";
      driftThresholdPct?: number;
      tlhEnabled?: boolean;
      avoidTaxableGains?: boolean;
      tlhMinLossPct?: number;
      tlhMinLossDollars?: number;
      tlhTaxRate?: number;
      washSaleBufferDays?: number;
    }
  ) => invokeClean("accounts:update", { accountId, patch }),
  updateLocalKey: (accountId: string, apiKey: string, apiSecret: string, syncToCloud = false) =>
    invokeClean("accounts:update-local-key", { accountId, apiKey, apiSecret, syncToCloud }),
  deleteAccount: (accountId: string) => invokeClean("accounts:delete", { accountId }),

  // Auto-Rebalance Enable (Alpaca only: re-prompt key -> AWS Secrets Manager) & Disable (ForceDelete confirmation)
  enableAutoRebalance: (payload: {
    accountId: string;
    apiKey: string;
    apiSecret: string;
    confirmedServerStorage: boolean;
  }) => invokeClean("accounts:enable-auto-rebalance", payload),
  disableAutoRebalance: (accountId: string) =>
    invokeClean("accounts:disable-auto-rebalance", { accountId }),

  // Local Portfolio Rendering, Drift Analysis, Tax-Lot Ledger, Manual Rebalance & TLH
  fetchPortfolio: (accountId: string) => invokeClean("portfolio:fetch", { accountId }),
  previewRebalance: (
    accountId: string,
    forceRebalance: boolean,
    overrides?: { overrideTaxLocked?: boolean; overrideWashSaleGuard?: boolean }
  ) => invokeClean("rebalance:preview", { accountId, forceRebalance, overrides }),
  executeLocalRebalance: (
    accountId: string,
    forceRebalance: boolean,
    overrides?: { overrideTaxLocked?: boolean; overrideWashSaleGuard?: boolean }
  ) => invokeClean("rebalance:execute-local", { accountId, forceRebalance, overrides }),

  // TLH Totals & Cross-Account 31-Day Wash-Sale Lockouts
  getTlhSummary: (accountId?: string) => invokeClean("tlh:summary", { accountId }),
  getWashSaleLocks: () => invokeClean("wash-sales:list"),
  getIndexChanges: (benchmark: "US500" | "US100") =>
    invokeClean("indices:get", { benchmark }),

  // Feature Requests & Bug Reports
  submitFeedback: (payload: {
    category: "FEATURE_REQUEST" | "BUG_REPORT" | "GENERAL";
    title: string;
    details: string;
    includeDiagnostics?: boolean;
    context?: { activeBenchmark?: string | null; activeBrokerType?: string | null };
  }) => invokeClean("feedback:submit", payload),
  listFeedback: () => invokeClean("feedback:list"),
};

contextBridge.exposeInMainWorld("easybasket", easybasketBridge);
