/**
 * Electron IPC Handlers: Brokerage Accounts CRUD, Local OS Keychain Key Updates,
 * and Cloud Automatic Rebalancing Opt-In / Force-Delete.
 */

import * as crypto from "crypto";
import { ipcMain } from "electron";
import {
  AlpacaClient,
  DEFAULT_IBKR_GATEWAY_URL,
  IbkrClient,
  MIN_SAFE_BUFFER_DAYS,
  adjustSleeveBudget,
  defaultLotMethodForBroker,
  deriveSleeveTag,
  type AccountScopeMode,
  type Benchmark,
  type BrokerType,
  type LotAccountingMethod,
} from "@easybasket/engine";
import { callBackendApi, requireSession } from "../backendClient";
import { getAuthConfig } from "../cognitoAuth";
import type { LocalAccountConfig, LocalKeyVault } from "../keyVault";

export function registerAccountHandlers(vault: LocalKeyVault): void {
  // ── Accounts CRUD (Local-first OS Keychain vault — Alpaca FIFO & IBKR HIFO) ──
  ipcMain.handle("accounts:list", async () => {
    const sess = requireSession();
    try {
      const remote = await callBackendApi<{
        accounts: Array<{
          id: string;
          label: string;
          broker_type?: BrokerType;
          alpaca_account_number?: string | null;
          is_paper?: boolean | number;
          benchmark?: Benchmark;
          lot_accounting_method?: LotAccountingMethod;
          auto_rebalance_enabled?: boolean | number;
          has_server_key?: boolean | number;
          secret_deleted_at?: string | null;
          drift_threshold_pct?: number;
          tlh_enabled?: boolean | number;
          avoid_taxable_gains?: boolean | number;
          tlh_min_loss_pct?: number;
          tlh_min_loss_dollars?: number;
          tlh_tax_rate?: number;
          wash_sale_buffer_days?: number;
          last_rebalanced_at?: string | null;
          last_drift_pct?: number | null;
          created_at?: string;
          sleeve_mode?: AccountScopeMode;
          sleeve_tag?: string | null;
          sleeve_cash_budget_usd?: number | null;
          sleeve_cash_balance_usd?: number | null;
        }>;
      }>("GET", "/accounts");

      if (remote?.accounts) {
        const localById = new Map(vault.listAccounts(sess.userId).map((a) => [a.id, a]));
        for (const r of remote.accounts) {
          if (localById.has(r.id)) {
            vault.updateAccount(sess.userId, r.id, {
              autoRebalanceEnabled: Boolean(r.auto_rebalance_enabled),
              hasServerKey: Boolean(r.has_server_key),
              secretDeletedAt: r.secret_deleted_at ?? null,
              lastRebalancedAt: r.last_rebalanced_at ?? null,
              lastDriftPct: r.last_drift_pct ?? undefined,
              ...(r.sleeve_mode ? { sleeveMode: r.sleeve_mode } : {}),
              ...(r.sleeve_tag !== undefined ? { sleeveTag: r.sleeve_tag } : {}),
              ...(r.sleeve_cash_budget_usd !== undefined
                ? { sleeveCashBudgetUsd: r.sleeve_cash_budget_usd !== null ? Number(r.sleeve_cash_budget_usd) : null }
                : {}),
              ...(r.sleeve_cash_balance_usd !== undefined
                ? { sleeveCashBalanceUsd: r.sleeve_cash_balance_usd !== null ? Number(r.sleeve_cash_balance_usd) : null }
                : {}),
            });
          } else {
            const broker: BrokerType = r.broker_type === "IBKR" ? "IBKR" : "ALPACA";
            const sleeveMode: AccountScopeMode =
              r.sleeve_mode === "VIRTUAL_SLEEVE" ? "VIRTUAL_SLEEVE" : "FULL_ACCOUNT";
            vault.addAccount(
              {
                id: r.id,
                userId: sess.userId,
                label: r.label,
                brokerType: broker,
                alpacaAccountNumber: r.alpaca_account_number || undefined,
                isPaper: Boolean(r.is_paper ?? true),
                benchmark: r.benchmark === "US500" ? "US500" : "US100",
                lotAccountingMethod:
                  r.lot_accounting_method === "HIFO" ? "HIFO" : defaultLotMethodForBroker(broker),
                autoRebalanceEnabled: Boolean(r.auto_rebalance_enabled),
                hasServerKey: Boolean(r.has_server_key),
                secretDeletedAt: r.secret_deleted_at ?? null,
                driftThresholdPct: Number(r.drift_threshold_pct ?? 0.025),
                tlhEnabled: Boolean(r.tlh_enabled ?? false),
                avoidTaxableGains:
                  r.avoid_taxable_gains !== undefined ? Boolean(r.avoid_taxable_gains) : true,
                tlhMinLossPct: Number(r.tlh_min_loss_pct ?? 0.02),
                tlhMinLossDollars: Number(r.tlh_min_loss_dollars ?? 10),
                tlhTaxRate: Number(r.tlh_tax_rate ?? 0.35),
                washSaleBufferDays: Math.max(
                  MIN_SAFE_BUFFER_DAYS,
                  Number(r.wash_sale_buffer_days ?? 31)
                ),
                lastRebalancedAt: r.last_rebalanced_at ?? null,
                lastDriftPct: r.last_drift_pct ?? null,
                createdAt: r.created_at || new Date().toISOString(),
                sleeveMode,
                sleeveTag: r.sleeve_tag ?? (sleeveMode === "VIRTUAL_SLEEVE" ? deriveSleeveTag(r.id) : null),
                sleeveCashBudgetUsd:
                  r.sleeve_cash_budget_usd !== undefined && r.sleeve_cash_budget_usd !== null
                    ? Number(r.sleeve_cash_budget_usd)
                    : null,
                sleeveCashBalanceUsd:
                  r.sleeve_cash_balance_usd !== undefined && r.sleeve_cash_balance_usd !== null
                    ? Number(r.sleeve_cash_balance_usd)
                    : null,
              },
              "",
              ""
            );
          }
        }
      }
    } catch {
      // Offline / local-only mode falls back to local vault seamlessly
    }
    return {
      accounts: vault.listAccounts(sess.userId),
      hardwareEncryptionActive: vault.isHardwareEncryptionActive(),
    };
  });

  ipcMain.handle(
    "accounts:add",
    async (
      _e,
      payload: {
        label: string;
        brokerType: BrokerType;
        apiKey?: string;
        apiSecret?: string;
        ibkrGatewayUrl?: string;
        ibkrAccountId?: string;
        isPaper: boolean;
        benchmark: Benchmark;
        lotAccountingMethod?: LotAccountingMethod;
        driftThresholdPct: number;
        tlhEnabled: boolean;
        avoidTaxableGains?: boolean;
        tlhMinLossPct: number;
        tlhMinLossDollars: number;
        tlhTaxRate: number;
        sleeveMode?: AccountScopeMode;
        sleeveCashBudgetUsd?: number | null;
      }
    ) => {
      const sess = requireSession();
      if (payload.benchmark !== "US500" && payload.benchmark !== "US100") {
        throw new Error(
          "EasyBasket currently supports US Large Cap 500 (US500) and US Top 100 Growth/Tech (US100)."
        );
      }

      const brokerType: BrokerType = payload.brokerType === "IBKR" ? "IBKR" : "ALPACA";
      const lotMethod: LotAccountingMethod =
        payload.lotAccountingMethod === "FIFO" || payload.lotAccountingMethod === "HIFO"
          ? payload.lotAccountingMethod
          : defaultLotMethodForBroker(brokerType);

      let accountNumber: string;
      let resolvedIsPaper = payload.isPaper;

      if (brokerType === "IBKR") {
        const gatewayUrl = (payload.ibkrGatewayUrl || DEFAULT_IBKR_GATEWAY_URL).trim();
        const ibkrClient = new IbkrClient({
          gatewayUrl,
          accountId: (payload.ibkrAccountId || "").trim(),
        });
        const ibkrInfo = await ibkrClient.getAccount();
        accountNumber = ibkrInfo.account_number;
        resolvedIsPaper = accountNumber.toUpperCase().startsWith("DU") || payload.isPaper;
      } else {
        if (!payload.apiKey?.trim() || !payload.apiSecret?.trim()) {
          throw new Error("Alpaca API Key ID and Secret Key are required.");
        }
        const client = new AlpacaClient(payload.apiKey, payload.apiSecret, payload.isPaper);
        const alpacaInfo = await client.getAccount();
        accountNumber = alpacaInfo.account_number;
      }

      const accountId = crypto.randomUUID();
      const sleeveMode: AccountScopeMode =
        brokerType === "ALPACA" && payload.sleeveMode === "VIRTUAL_SLEEVE"
          ? "VIRTUAL_SLEEVE"
          : "FULL_ACCOUNT";
      let sleeveCashBudgetUsd: number | null = null;
      let sleeveCashBalanceUsd: number | null = null;
      let sleeveTag: string | null = null;
      if (sleeveMode === "VIRTUAL_SLEEVE") {
        const budget = Number(payload.sleeveCashBudgetUsd ?? 0);
        if (!Number.isFinite(budget) || budget < 100) {
          throw new Error("Virtual Sleeve budget must be at least $100.");
        }
        sleeveCashBudgetUsd = Math.round(budget * 100) / 100;
        sleeveCashBalanceUsd = sleeveCashBudgetUsd;
        sleeveTag = deriveSleeveTag(accountId);
      }

      const newAcct: LocalAccountConfig = {
        id: accountId,
        userId: sess.userId,
        label: payload.label.trim(),
        brokerType,
        alpacaAccountNumber: accountNumber,
        ibkrGatewayUrl:
          brokerType === "IBKR"
            ? (payload.ibkrGatewayUrl || DEFAULT_IBKR_GATEWAY_URL).trim()
            : undefined,
        isPaper: resolvedIsPaper,
        benchmark: payload.benchmark,
        lotAccountingMethod: lotMethod,
        autoRebalanceEnabled: false,
        hasServerKey: false,
        secretDeletedAt: null,
        driftThresholdPct: payload.driftThresholdPct,
        tlhEnabled: payload.tlhEnabled,
        avoidTaxableGains:
          payload.avoidTaxableGains !== undefined ? Boolean(payload.avoidTaxableGains) : true,
        tlhMinLossPct: payload.tlhMinLossPct,
        tlhMinLossDollars: payload.tlhMinLossDollars,
        tlhTaxRate: payload.tlhTaxRate,
        washSaleBufferDays: MIN_SAFE_BUFFER_DAYS,
        createdAt: new Date().toISOString(),
        sleeveMode,
        sleeveTag,
        sleeveCashBudgetUsd,
        sleeveCashBalanceUsd,
      };

      const saved = vault.addAccount(
        newAcct,
        brokerType === "ALPACA" ? payload.apiKey || "" : "",
        brokerType === "ALPACA" ? payload.apiSecret || "" : ""
      );

      // Register non-secret metadata only with backend (NEVER send API keys!)
      try {
        await callBackendApi("POST", "/accounts", {
          id: saved.id,
          label: saved.label,
          broker_type: saved.brokerType,
          alpaca_account_number: saved.alpacaAccountNumber,
          is_paper: saved.isPaper,
          benchmark: saved.benchmark,
          lot_accounting_method: saved.lotAccountingMethod,
          drift_threshold_pct: saved.driftThresholdPct,
          tlh_enabled: saved.tlhEnabled,
          avoid_taxable_gains: saved.avoidTaxableGains,
          tlh_min_loss_pct: saved.tlhMinLossPct,
          tlh_min_loss_dollars: saved.tlhMinLossDollars,
          tlh_tax_rate: saved.tlhTaxRate,
          wash_sale_buffer_days: saved.washSaleBufferDays,
          sleeve_mode: saved.sleeveMode,
          sleeve_tag: saved.sleeveTag,
          sleeve_cash_budget_usd: saved.sleeveCashBudgetUsd,
          sleeve_cash_balance_usd: saved.sleeveCashBalanceUsd,
        });
      } catch {
        // Local-only mode works seamlessly without backend
      }
      return { account: saved };
    }
  );

  ipcMain.handle(
    "accounts:update",
    async (_e, { accountId, patch }: { accountId: string; patch: Partial<LocalAccountConfig> }) => {
      const sess = requireSession();
      if (patch.benchmark && patch.benchmark !== "US500" && patch.benchmark !== "US100") {
        throw new Error("Only US500 and US100 baskets are supported.");
      }
      const existing = vault.getAccountPublic(sess.userId, accountId);
      if (!existing) throw new Error("Account not found.");

      const nextPatch: Partial<LocalAccountConfig> = { ...patch };
      if (
        existing.sleeveMode === "VIRTUAL_SLEEVE" &&
        patch.sleeveCashBudgetUsd !== undefined &&
        patch.sleeveCashBudgetUsd !== null
      ) {
        const nextBudget = Number(patch.sleeveCashBudgetUsd);
        if (!Number.isFinite(nextBudget) || nextBudget < 100) {
          throw new Error("Virtual Sleeve budget must be at least $100.");
        }
        const adj = adjustSleeveBudget(
          existing.sleeveCashBudgetUsd ?? 0,
          existing.sleeveCashBalanceUsd ?? existing.sleeveCashBudgetUsd ?? 0,
          nextBudget
        );
        nextPatch.sleeveCashBudgetUsd = adj.cashBudgetUsd;
        nextPatch.sleeveCashBalanceUsd = adj.cashBalanceUsd;
      }

      const updated = vault.updateAccount(sess.userId, accountId, nextPatch);
      if (!updated) throw new Error("Account not found.");
      try {
        await callBackendApi("PATCH", `/accounts/${accountId}`, {
          label: nextPatch.label,
          benchmark: nextPatch.benchmark,
          lot_accounting_method: nextPatch.lotAccountingMethod,
          drift_threshold_pct: nextPatch.driftThresholdPct,
          tlh_enabled: nextPatch.tlhEnabled,
          avoid_taxable_gains: nextPatch.avoidTaxableGains,
          tlh_min_loss_pct: nextPatch.tlhMinLossPct,
          tlh_min_loss_dollars: nextPatch.tlhMinLossDollars,
          tlh_tax_rate: nextPatch.tlhTaxRate,
          wash_sale_buffer_days: nextPatch.washSaleBufferDays,
          sleeve_cash_budget_usd: nextPatch.sleeveCashBudgetUsd,
          sleeve_cash_balance_usd: nextPatch.sleeveCashBalanceUsd,
        });
      } catch {
        // Local persistence already updated
      }
      return { account: updated };
    }
  );

  ipcMain.handle(
    "accounts:update-local-key",
    async (
      _e,
      {
        accountId,
        apiKey,
        apiSecret,
        syncToCloud = false,
      }: { accountId: string; apiKey: string; apiSecret: string; syncToCloud?: boolean }
    ) => {
      const sess = requireSession();
      const acct = vault.getAccountPublic(sess.userId, accountId);
      if (!acct) throw new Error("Account not found.");
      if (acct.brokerType !== "ALPACA") {
        throw new Error("Local API keys are only used for Alpaca accounts.");
      }
      if (!apiKey?.trim() || !apiSecret?.trim()) {
        throw new Error("Alpaca API Key ID and Secret Key are required.");
      }
      const trimmedKey = apiKey.trim();
      const trimmedSecret = apiSecret.trim();
      const client = new AlpacaClient(trimmedKey, trimmedSecret, acct.isPaper);
      const info = await client.getAccount();

      let syncedToCloud = false;
      if (syncToCloud && acct.autoRebalanceEnabled) {
        const cfg = getAuthConfig();
        if (!cfg.apiUrl || sess.isLocalDevSession) {
          throw new Error(
            "Updating the cloud key requires a connected EasyBasket backend. Uncheck 'Also update cloud key' to update locally only."
          );
        }
        await callBackendApi("POST", `/accounts/${accountId}/auto-rebalance/enable`, {
          confirmed_server_storage: true,
          api_key: trimmedKey,
          api_secret: trimmedSecret,
        });
        syncedToCloud = true;
      }

      const updated = vault.updateLocalKeys(
        sess.userId,
        accountId,
        trimmedKey,
        trimmedSecret,
        info.account_number
      );
      if (!updated) throw new Error("Account not found.");
      return { account: updated, syncedToCloud };
    }
  );

  ipcMain.handle("accounts:delete", async (_e, { accountId }: { accountId: string }) => {
    const sess = requireSession();
    const acct = vault.getAccountPublic(sess.userId, accountId);
    if (!acct) throw new Error("Account not found.");
    if (acct.autoRebalanceEnabled || acct.hasServerKey) {
      try {
        await callBackendApi("POST", `/accounts/${accountId}/auto-rebalance/disable`);
      } catch {
        // Continue to delete backend account record
      }
    }
    try {
      await callBackendApi("DELETE", `/accounts/${accountId}`);
    } catch {
      // Continue local removal
    }
    vault.deleteAccount(sess.userId, accountId);
    return { deleted: true, accountId };
  });

  // ── Auto-Rebalance Enable (Re-prompted API Key -> AWS Secrets Manager) ──────
  ipcMain.handle(
    "accounts:enable-auto-rebalance",
    async (
      _e,
      payload: {
        accountId: string;
        apiKey: string;
        apiSecret: string;
        confirmedServerStorage: boolean;
      }
    ) => {
      const sess = requireSession();
      if (!payload.confirmedServerStorage) {
        throw new Error("You must acknowledge that your API key will be sent to AWS Secrets Manager.");
      }
      const acct = vault.getAccountPublic(sess.userId, payload.accountId);
      if (!acct) throw new Error("Account not found.");
      if (acct.brokerType === "IBKR") {
        throw new Error(
          "Interactive Brokers retail accounts use the local Client Portal Gateway (localhost:5000) and run strictly locally on your desktop."
        );
      }

      const client = new AlpacaClient(payload.apiKey, payload.apiSecret, acct.isPaper);
      const verifiedInfo = await client.getAccount();

      const cfg = getAuthConfig();
      if (!cfg.apiUrl || sess.isLocalDevSession) {
        throw new Error(
          "Cloud Automatic Rebalancing requires a connected EasyBasket backend. Sign in with an EasyBasket account first."
        );
      }

      const enablePayload = {
        confirmed_server_storage: true,
        api_key: payload.apiKey.trim(),
        api_secret: payload.apiSecret.trim(),
      };

      type EnableResp = {
        message: string;
        stored_at_utc: string;
        auto_rebalance_enabled: boolean;
        market_is_open?: boolean;
        ad_hoc_rebalance_triggered?: boolean;
      };

      let remote: EnableResp | null;
      try {
        remote = await callBackendApi<EnableResp>(
          "POST",
          `/accounts/${payload.accountId}/auto-rebalance/enable`,
          enablePayload
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.toLowerCase().includes("not found")) {
          await callBackendApi("POST", "/accounts", {
            id: acct.id,
            label: acct.label,
            broker_type: acct.brokerType,
            alpaca_account_number: acct.alpacaAccountNumber,
            is_paper: acct.isPaper,
            benchmark: acct.benchmark,
            lot_accounting_method: acct.lotAccountingMethod,
            drift_threshold_pct: acct.driftThresholdPct,
            tlh_enabled: acct.tlhEnabled,
            avoid_taxable_gains: acct.avoidTaxableGains ?? true,
            tlh_min_loss_pct: acct.tlhMinLossPct,
            tlh_min_loss_dollars: acct.tlhMinLossDollars,
            tlh_tax_rate: acct.tlhTaxRate,
            wash_sale_buffer_days: acct.washSaleBufferDays,
            sleeve_mode: acct.sleeveMode || "FULL_ACCOUNT",
            sleeve_tag: acct.sleeveTag ?? null,
            sleeve_cash_budget_usd: acct.sleeveCashBudgetUsd ?? null,
            sleeve_cash_balance_usd: acct.sleeveCashBalanceUsd ?? null,
          });
          remote = await callBackendApi<EnableResp>(
            "POST",
            `/accounts/${payload.accountId}/auto-rebalance/enable`,
            enablePayload
          );
        } else {
          throw err;
        }
      }

      if (!remote) {
        throw new Error("EasyBasket cloud API did not confirm AWS Secrets Manager storage.");
      }

      vault.updateLocalKeys(
        sess.userId,
        payload.accountId,
        payload.apiKey.trim(),
        payload.apiSecret.trim(),
        verifiedInfo.account_number
      );

      const updated = vault.updateAccount(sess.userId, payload.accountId, {
        autoRebalanceEnabled: true,
        hasServerKey: true,
        secretDeletedAt: null,
      });

      return {
        account: updated,
        storedAtUtc: remote.stored_at_utc,
        backendSynced: true,
        marketIsOpen: Boolean(remote.market_is_open),
        adHocRebalanceTriggered: Boolean(remote.ad_hoc_rebalance_triggered),
        message: remote.message,
      };
    }
  );

  // ── Auto-Rebalance Disable (Force-Delete from AWS Secrets Manager!) ─────────
  ipcMain.handle("accounts:disable-auto-rebalance", async (_e, { accountId }: { accountId: string }) => {
    const sess = requireSession();
    const acct = vault.getAccountPublic(sess.userId, accountId);
    if (!acct) throw new Error("Account not found.");

    let deletedAtUtc = new Date().toISOString();
    let forceDeletedWithoutRecovery = true;
    let message =
      "Confirmed: Your Alpaca API key has been permanently deleted from EasyBasket servers and AWS Secrets Manager (ForceDeleteWithoutRecovery). All future access remains strictly local to your desktop app.";

    const remote = await callBackendApi<{
      api_key_deleted: boolean;
      force_deleted_without_recovery: boolean;
      deleted_at_utc: string;
      message: string;
    }>("POST", `/accounts/${accountId}/auto-rebalance/disable`);

    if (remote) {
      deletedAtUtc = remote.deleted_at_utc;
      forceDeletedWithoutRecovery = remote.force_deleted_without_recovery;
      message = remote.message;
    }

    const updated = vault.updateAccount(sess.userId, accountId, {
      autoRebalanceEnabled: false,
      hasServerKey: false,
      secretDeletedAt: deletedAtUtc,
    });

    return {
      account: updated,
      apiKeyDeleted: true,
      forceDeletedWithoutRecovery,
      deletedAtUtc,
      backendSynced: Boolean(remote),
      message,
    };
  });
}
