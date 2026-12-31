/**
 * Local Brokerage Runtime: Alpaca/IBKR client creation, FIFO/HIFO tax-lot reconciliation,
 * cross-account 31-day wash-sale lock aggregation, same-day PDT activity tracking,
 * and UI TradePlan serialization.
 */

import {
  AlpacaClient,
  DEFAULT_IBKR_GATEWAY_URL,
  IbkrClient,
  MIN_SAFE_BUFFER_DAYS,
  WashSaleGuard,
  addDaysIso,
  buildSleevePortfolioView,
  canonicalGroup,
  deriveSleeveTag,
  extractSameDayActivity,
  reconcileSleeveLotsWithLivePositions,
  reconcileTaxLotsWithPositions,
  reconstructSleeveLotsFromOrders,
  reconstructTaxLotsFromFills,
  toUsMarketDate,
  type AlpacaClientLike,
  type FillForLotLedger,
  type IndexConstituent,
  type PortfolioPosition,
  type SleevePortfolioView,
  type TaxLot,
  type TradePlan,
  type WashSaleLock,
} from "@easybasket/engine";
import { callBackendApi } from "./backendClient";
import type { LocalAccountConfig, LocalKeyVault, LocalWashSaleLock } from "./keyVault";

export function constituentsToTargetWeights(
  constituents: IndexConstituent[]
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of constituents) {
    if (c.targetWeight > 0) out[c.ticker.toUpperCase()] = c.targetWeight;
  }
  return out;
}

export function createBrokerClient(
  acct: LocalAccountConfig,
  keys: { apiKey: string; apiSecret: string; isPaper: boolean } | null
): AlpacaClientLike {
  if (acct.brokerType === "IBKR") {
    return new IbkrClient({
      gatewayUrl: acct.ibkrGatewayUrl || DEFAULT_IBKR_GATEWAY_URL,
      accountId: acct.alpacaAccountNumber || "",
    });
  }
  if (!keys?.apiKey || !keys?.apiSecret) {
    throw new Error("Local Alpaca API keys not found in OS Keychain.");
  }
  return new AlpacaClient(keys.apiKey, keys.apiSecret, keys.isPaper);
}

/**
 * Collect tickers bought and sold earlier today (US Eastern trading date) for a single
 * account from both live broker fills and local rebalance events (catching instant double-clicks).
 */
export async function collectAccountSameDayActivity(
  vault: LocalKeyVault,
  userId: string,
  accountId: string,
  client: AlpacaClientLike,
  marketToday: string
): Promise<{ boughtToday: Set<string>; soldToday: Set<string> }> {
  const boughtToday = new Set<string>();
  const soldToday = new Set<string>();
  try {
    const fills = await client.getRecentFills(5);
    const fromFills = extractSameDayActivity(fills, marketToday);
    for (const t of fromFills.boughtToday) boughtToday.add(t);
    for (const t of fromFills.soldToday) soldToday.add(t);
  } catch {
    // Continue with local event history if broker fills fail temporarily
  }

  for (const ev of vault.getEvents(userId, accountId)) {
    if (!ev.executedAt || toUsMarketDate(ev.executedAt) !== marketToday) continue;
    for (const tr of ev.trades || []) {
      const sym = String(tr.ticker || "").trim().toUpperCase();
      if (!sym) continue;
      if (tr.action === "BUY") boughtToday.add(sym);
      else if (tr.action === "SELL") soldToday.add(sym);
    }
  }
  return { boughtToday, soldToday };
}

/**
 * Maintain an accurate local broker-aligned tax-lot ledger (FIFO for Alpaca, HIFO for IBKR).
 * Bootstraps lots from chronological fill history on first sync, then reconciles against live positions.
 */
export async function syncAndReconcileAccountTaxLots(
  vault: LocalKeyVault,
  acct: LocalAccountConfig,
  client: AlpacaClientLike,
  positions: PortfolioPosition[],
  todayIso: string
): Promise<TaxLot[]> {
  let storedLots = vault.getAccountTaxLots(acct.id);

  if (storedLots.length === 0 && positions.length > 0) {
    try {
      const rawFills =
        client instanceof AlpacaClient
          ? await client.getFillHistory(365)
          : await client.getRecentFills(35);
      const normalizedFills: FillForLotLedger[] = [];
      for (const f of rawFills) {
        const side = (f.side || "").toLowerCase();
        const qty = Number(f.qty || 0);
        const price = Number(f.price || 0);
        if ((side === "buy" || side === "sell") && qty > 0 && price > 0 && f.symbol && f.transaction_time) {
          normalizedFills.push({
            ticker: f.symbol.toUpperCase(),
            side,
            qty,
            price,
            filledAt: f.transaction_time,
            orderId: f.id,
          });
        }
      }
      if (normalizedFills.length > 0) {
        storedLots = reconstructTaxLotsFromFills(normalizedFills, acct.lotAccountingMethod);
      }
    } catch {
      // Fall back gracefully to live position baseline reconciliation
    }
  }

  const reconciled = reconcileTaxLotsWithPositions(
    storedLots,
    positions,
    todayIso,
    acct.lotAccountingMethod
  );
  vault.setAccountTaxLots(acct.id, reconciled);
  return reconciled;
}

/**
 * Reconcile an Alpaca Virtual Sleeve strictly from sleeve lots (bootstrapping from tagged
 * `eb_s_<tag>_` closed Alpaca orders if local lots are empty) and return an isolated
 * `SleevePortfolioView` that NEVER touches external manual shares or cash.
 */
export async function syncAndBuildSleeveView(
  vault: LocalKeyVault,
  acct: LocalAccountConfig,
  client: AlpacaClientLike,
  livePositions: PortfolioPosition[],
  liveCashUsd: number,
  todayIso: string
): Promise<SleevePortfolioView> {
  if (acct.sleeveMode !== "VIRTUAL_SLEEVE") {
    const taxLots = await syncAndReconcileAccountTaxLots(vault, acct, client, livePositions, todayIso);
    return buildSleevePortfolioView({
      accountId: acct.id,
      livePositions,
      liveCashUsd,
      sleeveLots: taxLots,
      sleeveConfig: { mode: "FULL_ACCOUNT" },
      lotMethod: acct.lotAccountingMethod,
    });
  }

  const tag = deriveSleeveTag(acct.id, acct.sleeveTag);
  let sleeveLots = vault.getAccountTaxLots(acct.id);

  // Self-healing bootstrap on a new device: reconstruct strictly from tagged sleeve orders
  if (sleeveLots.length === 0 && client instanceof AlpacaClient) {
    try {
      const closedOrders = await client.getClosedOrders(365);
      const fromTaggedOrders = reconstructSleeveLotsFromOrders(
        closedOrders,
        tag,
        acct.lotAccountingMethod
      );
      if (fromTaggedOrders.length > 0) {
        sleeveLots = fromTaggedOrders;
      }
    } catch {
      // Fresh sleeve with no orders yet starts cleanly with 0 sleeve lots
    }
  }

  const clamped = reconcileSleeveLotsWithLivePositions(
    sleeveLots,
    livePositions,
    acct.lotAccountingMethod
  );
  vault.setAccountTaxLots(acct.id, clamped);

  return buildSleevePortfolioView({
    accountId: acct.id,
    livePositions,
    liveCashUsd,
    sleeveLots: clamped,
    sleeveConfig: {
      mode: "VIRTUAL_SLEEVE",
      sleeveTag: tag,
      cashBudgetUsd: acct.sleeveCashBudgetUsd ?? 0,
      cashBalanceUsd: acct.sleeveCashBalanceUsd ?? acct.sleeveCashBudgetUsd ?? 0,
    },
    lotMethod: acct.lotAccountingMethod,
  });
}

export function buildWashSaleGuard(
  locks: LocalWashSaleLock[],
  bufferDays = MIN_SAFE_BUFFER_DAYS
): WashSaleGuard {
  const engineLocks: WashSaleLock[] = locks.map((l) => ({
    ticker: l.ticker,
    identicalGroup: l.identicalGroup,
    lockType: l.lockType,
    triggerDate: l.triggerDate,
    expiresOn: l.expiresOn,
    sourceAccountId: l.sourceAccountId,
    realizedLossUsd: l.realizedLossUsd,
    source: l.source,
  }));
  return new WashSaleGuard(engineLocks, Math.max(MIN_SAFE_BUFFER_DAYS, bufferDays));
}

/**
 * Gather cross-account 31-day wash-sale locks across:
 *   1. Local vault locks across all of this user's accounts (Alpaca & IBKR)
 *   2. Cloud RDS locks (when connected)
 *   3. Live recent FILL activities (past 35 days) across all connected accounts
 */
export async function collectAllUserWashSaleLocks(
  vault: LocalKeyVault,
  userId: string,
  asOfDate: string
): Promise<LocalWashSaleLock[]> {
  const locks: LocalWashSaleLock[] = [...vault.getActiveWashSaleLocks(userId, asOfDate)];

  try {
    const remote = await callBackendApi<{
      active_locks: Array<{
        ticker: string;
        identical_group: string;
        lock_type: "LOSS_SALE_BUY_LOCK" | "RECENT_BUY_SELL_GUARD";
        trigger_date: string;
        expires_on: string;
        source_account_id: string;
        realized_loss_usd: number;
      }>;
    }>("GET", "/wash-sales");
    if (remote?.active_locks) {
      for (const rl of remote.active_locks) {
        locks.push({
          id: `cloud-${rl.source_account_id}-${rl.ticker}-${rl.trigger_date}-${rl.lock_type}`,
          userId,
          sourceAccountId: rl.source_account_id,
          ticker: rl.ticker,
          identicalGroup: rl.identical_group,
          lockType: rl.lock_type,
          triggerDate: rl.trigger_date,
          expiresOn: rl.expires_on,
          realizedLossUsd: Number(rl.realized_loss_usd || 0),
          source: "CLOUD",
        });
      }
    }
  } catch {
    // Offline/local fallback continues cleanly
  }

  for (const acct of vault.listAccounts(userId)) {
    try {
      const keys = vault.getDecryptedKeys(userId, acct.id);
      const client = createBrokerClient(acct, keys);
      const fills = await client.getRecentFills(Math.max(35, acct.washSaleBufferDays + 4));
      const buf = Math.max(MIN_SAFE_BUFFER_DAYS, acct.washSaleBufferDays || MIN_SAFE_BUFFER_DAYS);
      const fillSource = acct.brokerType === "IBKR" ? "IBKR_FILL" : "ALPACA_FILL";
      for (const f of fills) {
        const sym = (f.symbol || "").trim().toUpperCase();
        const side = (f.side || "").trim().toLowerCase();
        const dt = (f.transaction_time || "").slice(0, 10);
        if (!sym || !dt) continue;
        const exp = addDaysIso(dt, buf);
        if (exp <= asOfDate) continue;
        if (side === "buy") {
          locks.push({
            id: `fill-buy-${acct.id}-${f.id}`,
            userId,
            sourceAccountId: acct.id,
            ticker: sym,
            identicalGroup: canonicalGroup(sym),
            lockType: "RECENT_BUY_SELL_GUARD",
            triggerDate: dt,
            expiresOn: exp,
            realizedLossUsd: 0,
            source: fillSource,
          });
        } else if (side === "sell" || side === "sell_short") {
          locks.push({
            id: `fill-sell-${acct.id}-${f.id}`,
            userId,
            sourceAccountId: acct.id,
            ticker: sym,
            identicalGroup: canonicalGroup(sym),
            lockType: "LOSS_SALE_BUY_LOCK",
            triggerDate: dt,
            expiresOn: exp,
            realizedLossUsd: 0,
            source: fillSource,
          });
        }
      }
    } catch {
      // Do not fail whole fetch if one secondary account or IBKR gateway is offline
    }
  }

  return locks;
}

export function toUiRebalancePlan(
  plan: TradePlan,
  accountLabelsById?: Map<string, string>
) {
  const formatReason = (reason: string): string => {
    if (!accountLabelsById || accountLabelsById.size === 0) return reason;
    let out = reason;
    for (const [id, label] of accountLabelsById.entries()) {
      if (id && label && out.includes(id)) {
        out = out.split(id).join(label);
      }
    }
    return out;
  };
  return {
    benchmark: plan.benchmark,
    lotAccountingMethod: plan.lotAccountingMethod,
    asOfDate: plan.asOfDate,
    shouldExecute: plan.shouldExecute,
    summaryReason: plan.summaryReason,
    preDriftPct: plan.preDriftPct,
    postDriftPct: plan.postDriftPct,
    preTrackingErrorPct: plan.preTrackingErrorPct,
    postTrackingErrorPct: plan.postTrackingErrorPct,
    orders: plan.orders.map((o) => ({
      ticker: o.ticker,
      action: o.action,
      notionalUsd: o.notionalUsd,
      estimatedQty: o.estimatedQty,
      refPrice: o.refPrice,
      isLossSale: o.isLossSale,
      estimatedRealizedGlUsd: o.estimatedRealizedGlUsd,
      reason: o.reason,
    })),
    blockedByWashSale: plan.rejectedWashSaleOrders.map((r) => ({
      ticker: r.order.ticker,
      action: r.order.action,
      reason: formatReason(r.reason),
    })),
    blockedByPdtGuard: (plan.blockedSameDayRoundTrips || []).map((r) => ({
      ticker: r.order.ticker,
      action: r.order.action,
      reason: formatReason(r.reason),
    })),
    skippedGainTrims: plan.skippedGainTrims.map((s) => ({
      ticker: s.ticker,
      excessUsd: s.excessUsd,
      estimatedGainUsd: s.estimatedGainUsd,
      reason: s.reason,
    })),
    totalSoldUsd: plan.totalSoldUsd,
    totalBoughtUsd: plan.totalBoughtUsd,
    estimatedHarvestedLossUsd: plan.estimatedHarvestedLossUsd,
    estimatedTaxSavingsUsd: plan.estimatedTaxSavingsUsd,
    estimatedCommissionUsd: plan.estimatedCommissionUsd ?? 0,
  };
}
