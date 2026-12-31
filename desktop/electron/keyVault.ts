import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { app, safeStorage } from "electron";
import {
  DEFAULT_IBKR_GATEWAY_URL,
  defaultLotMethodForBroker,
  type AccountScopeMode,
  type Benchmark,
  type BrokerType,
  type LotAccountingMethod,
  type TaxLot,
} from "@easybasket/engine";

export type { AccountScopeMode, Benchmark, BrokerType, LotAccountingMethod, TaxLot };

export interface LocalAccountConfig {
  id: string;
  userId: string;
  label: string;
  brokerType: BrokerType;
  alpacaAccountNumber?: string;
  /** Only used for IBKR Client Portal Gateway accounts (default https://localhost:5000) */
  ibkrGatewayUrl?: string;
  isPaper: boolean;
  benchmark: Benchmark;
  lotAccountingMethod: LotAccountingMethod;
  autoRebalanceEnabled: boolean;
  hasServerKey: boolean;
  secretDeletedAt?: string | null;
  driftThresholdPct: number;
  tlhEnabled: boolean;
  /** Tax-Locked mode: never trim appreciated winners at a taxable gain (default true) */
  avoidTaxableGains: boolean;
  tlhMinLossPct: number;
  tlhMinLossDollars: number;
  tlhTaxRate: number;
  washSaleBufferDays: number;
  lastRebalancedAt?: string | null;
  lastDriftPct?: number | null;
  createdAt: string;
  /** True when an Alpaca account's stored OS Keychain ciphertext cannot be decrypted under the current app profile */
  needsLocalKeyReentry?: boolean;
  /** Account scope: FULL_ACCOUNT (default) or VIRTUAL_SLEEVE (Alpaca virtual sub-account) */
  sleeveMode?: AccountScopeMode;
  /** Short tag embedded in Alpaca client_order_id (`eb_s_<tag>_...`) for virtual sleeve isolation */
  sleeveTag?: string | null;
  /** Total dollar capital allocated by user to this virtual sleeve */
  sleeveCashBudgetUsd?: number | null;
  /** Remaining uninvested cash inside this virtual sleeve */
  sleeveCashBalanceUsd?: number | null;
}

interface StoredAccountEntry extends LocalAccountConfig {
  /** OS-encrypted (Electron safeStorage) local Alpaca API key — NEVER sent to server in manual mode */
  apiKeyEnc: string;
  /** OS-encrypted (Electron safeStorage) local Alpaca Secret key — NEVER sent to server in manual mode */
  apiSecretEnc: string;
}

export interface LocalWashSaleLock {
  id: string;
  userId: string;
  sourceAccountId: string;
  ticker: string;
  identicalGroup: string;
  lockType: "LOSS_SALE_BUY_LOCK" | "RECENT_BUY_SELL_GUARD";
  triggerDate: string; // YYYY-MM-DD
  expiresOn: string;   // YYYY-MM-DD
  realizedLossUsd: number;
  source: "LOCAL" | "CLOUD" | "ALPACA_FILL" | "IBKR_FILL";
}

export interface LocalRebalanceEvent {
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

export interface LocalFeedbackItem {
  id: string;
  userId: string;
  category: "FEATURE_REQUEST" | "BUG_REPORT" | "GENERAL";
  title: string;
  details: string;
  appVersion: string;
  diagnostics?: Record<string, unknown>;
  syncedToCloud: boolean;
  createdAt: string;
}

interface VaultData {
  version: 2;
  migratedLegacyVault?: boolean;
  tosAcceptedByUser: Record<string, { version: string; acceptedAt: string }>;
  accounts: StoredAccountEntry[];
  events: LocalRebalanceEvent[];
  washSaleLocks: LocalWashSaleLock[];
  taxLotsByAccount: Record<string, TaxLot[]>;
  feedbackItems?: LocalFeedbackItem[];
}

function encryptSecret(plain: string): string {
  if (!plain) return "";
  if (safeStorage.isEncryptionAvailable()) {
    return "SAFE:" + safeStorage.encryptString(plain).toString("base64");
  }
  return "B64:" + Buffer.from(plain, "utf8").toString("base64");
}

function decryptSecret(blob: string): string {
  if (!blob) return "";
  if (blob.startsWith("SAFE:")) {
    return safeStorage.decryptString(Buffer.from(blob.slice(5), "base64"));
  }
  if (blob.startsWith("B64:")) {
    return Buffer.from(blob.slice(4), "base64").toString("utf8");
  }
  return blob;
}

function canDecryptEntryKeys(entry: StoredAccountEntry): boolean {
  if (entry.brokerType === "IBKR") return true;
  if (!entry.apiKeyEnc || !entry.apiSecretEnc) return false;
  try {
    const k = decryptSecret(entry.apiKeyEnc);
    const s = decryptSecret(entry.apiSecretEnc);
    return Boolean(k && s);
  } catch {
    return false;
  }
}

function toPublicAccount(entry: StoredAccountEntry): LocalAccountConfig {
  const { apiKeyEnc: _k, apiSecretEnc: _s, ...pub } = entry;
  return {
    ...pub,
    needsLocalKeyReentry: !canDecryptEntryKeys(entry),
  };
}

function migrateAccountEntry(raw: Partial<StoredAccountEntry>): StoredAccountEntry {
  const brokerType: BrokerType = raw.brokerType === "IBKR" ? "IBKR" : "ALPACA";
  // Map any pre-rename local dev vault benchmarks seamlessly to US500 / US100
  const rawBench = String(raw.benchmark || "US100").toUpperCase();
  const benchmark: Benchmark =
    rawBench === "US500" || rawBench === "SPY" ? "US500" : "US100";
  const lotAccountingMethod: LotAccountingMethod =
    raw.lotAccountingMethod === "FIFO" || raw.lotAccountingMethod === "HIFO"
      ? raw.lotAccountingMethod
      : defaultLotMethodForBroker(brokerType);

  return {
    ...(raw as StoredAccountEntry),
    brokerType,
    benchmark,
    lotAccountingMethod,
    avoidTaxableGains:
      raw.avoidTaxableGains !== undefined ? Boolean(raw.avoidTaxableGains) : true,
    ibkrGatewayUrl:
      brokerType === "IBKR"
        ? raw.ibkrGatewayUrl || DEFAULT_IBKR_GATEWAY_URL
        : undefined,
    apiKeyEnc: raw.apiKeyEnc || "",
    apiSecretEnc: raw.apiSecretEnc || "",
  };
}

export class LocalKeyVault {
  private readonly filePath: string;
  private data: VaultData;

  constructor(customDir?: string) {
    const dir = customDir || app.getPath("userData");
    fs.mkdirSync(dir, { recursive: true });
    this.filePath = path.join(dir, "easybasket-local-vault.json");
    this.data = this.load();
    if (!customDir) {
      this.mergeLegacyDevVaultIfPresent(dir);
    }
  }

  /**
   * Non-destructively migrate accounts, tax lots, events, and wash-sale locks from
   * the pre-rename `easybasket-desktop` userData folder when `app.setName("EasyBasket")`
   * moves userData to `EasyBasket/`.
   */
  private mergeLegacyDevVaultIfPresent(currentDir: string): void {
    if (this.data.migratedLegacyVault) return;
    const legacyDir = path.join(path.dirname(currentDir), "easybasket-desktop");
    if (path.resolve(legacyDir) === path.resolve(currentDir)) return;
    const legacyPath = path.join(legacyDir, "easybasket-local-vault.json");
    if (!fs.existsSync(legacyPath)) {
      this.data.migratedLegacyVault = true;
      return;
    }

    try {
      const parsed = JSON.parse(fs.readFileSync(legacyPath, "utf8")) as Partial<VaultData>;

      const existingAcctIds = new Set(this.data.accounts.map((a) => a.id));
      for (const rawAcct of parsed.accounts || []) {
        const acct = migrateAccountEntry(rawAcct);
        if (acct.id && !existingAcctIds.has(acct.id)) {
          this.data.accounts.push(acct);
          existingAcctIds.add(acct.id);
        }
      }

      for (const [uid, rec] of Object.entries(parsed.tosAcceptedByUser || {})) {
        if (!this.data.tosAcceptedByUser[uid]) {
          this.data.tosAcceptedByUser[uid] = rec;
        }
      }

      const existingEventIds = new Set(this.data.events.map((e) => e.id));
      for (const ev of parsed.events || []) {
        if (ev.id && !existingEventIds.has(ev.id)) {
          this.data.events.push(ev);
          existingEventIds.add(ev.id);
        }
      }

      const existingLockIds = new Set(this.data.washSaleLocks.map((l) => l.id));
      for (const lk of parsed.washSaleLocks || []) {
        if (lk.id && !existingLockIds.has(lk.id)) {
          this.data.washSaleLocks.push(lk);
          existingLockIds.add(lk.id);
        }
      }

      for (const [acctId, lots] of Object.entries(parsed.taxLotsByAccount || {})) {
        if (!this.data.taxLotsByAccount[acctId]?.length && Array.isArray(lots) && lots.length) {
          this.data.taxLotsByAccount[acctId] = lots;
        }
      }

      this.data.migratedLegacyVault = true;
      this.save();
    } catch {
      // Ignore unreadable legacy file
    }
  }

  private load(): VaultData {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<VaultData>;
        return {
          version: 2,
          migratedLegacyVault: Boolean(parsed.migratedLegacyVault),
          tosAcceptedByUser: parsed.tosAcceptedByUser || {},
          accounts: (parsed.accounts || []).map(migrateAccountEntry),
          events: parsed.events || [],
          washSaleLocks: parsed.washSaleLocks || [],
          taxLotsByAccount: parsed.taxLotsByAccount || {},
          feedbackItems: parsed.feedbackItems || [],
        };
      }
    } catch {
      // Corrupt vault falls back to clean store
    }
    return {
      version: 2,
      tosAcceptedByUser: {},
      accounts: [],
      events: [],
      washSaleLocks: [],
      taxLotsByAccount: {},
      feedbackItems: [],
    };
  }

  private save(): void {
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), { mode: 0o600 });
  }

  public isHardwareEncryptionActive(): boolean {
    return safeStorage.isEncryptionAvailable();
  }

  public getTosAcceptance(userId: string): { version: string; acceptedAt: string } | null {
    return this.data.tosAcceptedByUser[userId] || null;
  }

  public setTosAccepted(userId: string, version: string): { version: string; acceptedAt: string } {
    const rec = { version, acceptedAt: new Date().toISOString() };
    this.data.tosAcceptedByUser[userId] = rec;
    this.save();
    return rec;
  }

  public listAccounts(userId: string): LocalAccountConfig[] {
    return this.data.accounts
      .filter((a) => a.userId === userId)
      .map(toPublicAccount);
  }

  public getAccountPublic(userId: string, accountId: string): LocalAccountConfig | null {
    const found = this.data.accounts.find((a) => a.userId === userId && a.id === accountId);
    if (!found) return null;
    return toPublicAccount(found);
  }

  public getDecryptedKeys(
    userId: string,
    accountId: string
  ): { apiKey: string; apiSecret: string; isPaper: boolean } | null {
    const found = this.data.accounts.find((a) => a.userId === userId && a.id === accountId);
    if (!found) return null;
    try {
      return {
        apiKey: decryptSecret(found.apiKeyEnc),
        apiSecret: decryptSecret(found.apiSecretEnc),
        isPaper: found.isPaper,
      };
    } catch {
      throw new Error(
        `LOCAL_KEY_DECRYPT_ERROR: Local API key for "${found.label}" was encrypted under an older app Keychain profile. Re-enter your Alpaca API key below to re-encrypt it locally.`
      );
    }
  }

  public updateLocalKeys(
    userId: string,
    accountId: string,
    apiKey: string,
    apiSecret: string,
    alpacaAccountNumber?: string
  ): LocalAccountConfig | null {
    const idx = this.data.accounts.findIndex((a) => a.userId === userId && a.id === accountId);
    if (idx === -1) return null;
    this.data.accounts[idx] = {
      ...this.data.accounts[idx],
      alpacaAccountNumber: alpacaAccountNumber || this.data.accounts[idx].alpacaAccountNumber,
      apiKeyEnc: encryptSecret(apiKey.trim()),
      apiSecretEnc: encryptSecret(apiSecret.trim()),
    };
    this.save();
    return toPublicAccount(this.data.accounts[idx]);
  }

  public addAccount(
    cfg: LocalAccountConfig,
    apiKey: string,
    apiSecret: string
  ): LocalAccountConfig {
    const entry: StoredAccountEntry = {
      ...cfg,
      washSaleBufferDays: Math.max(31, cfg.washSaleBufferDays || 31),
      apiKeyEnc: encryptSecret(apiKey.trim()),
      apiSecretEnc: encryptSecret(apiSecret.trim()),
    };
    this.data.accounts.push(entry);
    this.save();
    const { apiKeyEnc: _k, apiSecretEnc: _s, ...pub } = entry;
    return pub;
  }

  public updateAccount(
    userId: string,
    accountId: string,
    patch: Partial<LocalAccountConfig>
  ): LocalAccountConfig | null {
    const idx = this.data.accounts.findIndex((a) => a.userId === userId && a.id === accountId);
    if (idx === -1) return null;
    const next: StoredAccountEntry = {
      ...this.data.accounts[idx],
      ...patch,
      washSaleBufferDays: Math.max(
        31,
        patch.washSaleBufferDays ?? this.data.accounts[idx].washSaleBufferDays
      ),
    };
    this.data.accounts[idx] = next;
    this.save();
    const { apiKeyEnc: _k, apiSecretEnc: _s, ...pub } = next;
    return pub;
  }

  public deleteAccount(userId: string, accountId: string): boolean {
    const before = this.data.accounts.length;
    this.data.accounts = this.data.accounts.filter(
      (a) => !(a.userId === userId && a.id === accountId)
    );
    delete this.data.taxLotsByAccount[accountId];
    this.save();
    return this.data.accounts.length < before;
  }

  public getAccountTaxLots(accountId: string): TaxLot[] {
    return (this.data.taxLotsByAccount[accountId] || []).map((l) => ({ ...l }));
  }

  public setAccountTaxLots(accountId: string, lots: TaxLot[]): void {
    this.data.taxLotsByAccount[accountId] = lots
      .filter((l) => l.remainingQty > 1e-8)
      .map((l) => ({ ...l }));
    this.save();
  }

  public recordEventAndLocks(event: LocalRebalanceEvent, locks: LocalWashSaleLock[]): void {
    this.data.events.unshift(event);
    this.data.washSaleLocks.push(...locks);
    this.save();
  }

  public getEvents(userId: string, accountId?: string): LocalRebalanceEvent[] {
    return this.data.events.filter(
      (e) => e.userId === userId && (!accountId || e.accountId === accountId)
    );
  }

  public getActiveWashSaleLocks(userId: string, asOfIsoDate: string): LocalWashSaleLock[] {
    return this.data.washSaleLocks.filter(
      (l) => l.userId === userId && l.expiresOn > asOfIsoDate
    );
  }

  public addFeedback(item: LocalFeedbackItem): LocalFeedbackItem {
    if (!this.data.feedbackItems) this.data.feedbackItems = [];
    this.data.feedbackItems.unshift(item);
    this.save();
    return item;
  }

  public listFeedback(userId: string): LocalFeedbackItem[] {
    return (this.data.feedbackItems || []).filter((f) => f.userId === userId);
  }

  /**
   * When a user upgrades from Local Dev Mode (`local-<sha256(email)>`) to a real
   * Cognito account for the same email, seamlessly re-bind their locally stored
   * accounts/events/locks and reset any un-synced local-dev `autoRebalanceEnabled`
   * flags so they can cleanly enable real AWS Secrets Manager cloud rebalancing.
   */
  public adoptLocalDevAccountsForEmail(email: string, realUserId: string): number {
    const clean = email.trim().toLowerCase();
    if (!clean || !realUserId || realUserId.startsWith("local-")) return 0;
    const legacyDevId =
      "local-" + crypto.createHash("sha256").update(clean).digest("hex").slice(0, 16);
    let moved = 0;

    for (const acct of this.data.accounts) {
      if (acct.userId === legacyDevId) {
        acct.userId = realUserId;
        // Local dev mode never stored keys in AWS Secrets Manager
        acct.autoRebalanceEnabled = false;
        acct.hasServerKey = false;
        moved += 1;
      }
    }
    if (moved > 0) {
      for (const ev of this.data.events) {
        if (ev.userId === legacyDevId) ev.userId = realUserId;
      }
      for (const lk of this.data.washSaleLocks) {
        if (lk.userId === legacyDevId) lk.userId = realUserId;
      }
      for (const fb of this.data.feedbackItems || []) {
        if (fb.userId === legacyDevId) fb.userId = realUserId;
      }
      if (this.data.tosAcceptedByUser[legacyDevId] && !this.data.tosAcceptedByUser[realUserId]) {
        this.data.tosAcceptedByUser[realUserId] = this.data.tosAcceptedByUser[legacyDevId];
      }
      this.save();
    }
    return moved;
  }
}
