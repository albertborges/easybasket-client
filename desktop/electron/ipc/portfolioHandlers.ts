/**
 * Electron IPC Handlers: Portfolio Fetching, Local Manual Rebalance Preview & Execution,
 * TLH Summary Ledger, Active Wash-Sale Lockouts, and Index Constituent Inspection.
 */

import * as crypto from "crypto";
import { ipcMain } from "electron";
import {
  MIN_SAFE_BUFFER_DAYS,
  WashSaleGuard,
  addDaysIso,
  applySleeveTradesToCashBalance,
  canonicalGroup,
  computePortfolioDrift,
  depleteLotsForSale,
  formatOrderClientId,
  planRebalanceAndTlh,
  toUsMarketDate,
  type Benchmark,
  type PortfolioPosition,
  type TaxLot,
} from "@easybasket/engine";
import {
  callBackendApi,
  fetchIndexConstituentsForBenchmark,
  requireSession,
} from "../backendClient";
import {
  buildWashSaleGuard,
  collectAccountSameDayActivity,
  collectAllUserWashSaleLocks,
  constituentsToTargetWeights,
  createBrokerClient,
  syncAndBuildSleeveView,
  toUiRebalancePlan,
} from "../brokerRuntime";
import type { LocalKeyVault, LocalRebalanceEvent, LocalWashSaleLock } from "../keyVault";

export interface ManualRebalanceOverrides {
  overrideTaxLocked?: boolean;
  overrideWashSaleGuard?: boolean;
}

async function buildLivePlanForAccount(
  vault: LocalKeyVault,
  userId: string,
  accountId: string,
  forceRebalance: boolean,
  overrides?: ManualRebalanceOverrides
) {
  const acct = vault.getAccountPublic(userId, accountId);
  const keys = vault.getDecryptedKeys(userId, accountId);
  if (!acct) throw new Error("Account not found.");

  const client = createBrokerClient(acct, keys);
  const [alpacaAcct, rawPositions, indexData] = await Promise.all([
    client.getAccount(),
    client.getPositions(),
    fetchIndexConstituentsForBenchmark(acct.benchmark),
  ]);

  const positions: PortfolioPosition[] = rawPositions.map((p) => ({
    ticker: p.symbol.toUpperCase(),
    qty: Number(p.qty),
    marketValue: Number(p.market_value),
    currentPrice: Number(p.current_price),
    avgEntryPrice: Number(p.avg_entry_price),
    unrealizedPl: Number(p.unrealized_pl || 0),
    unrealizedPlPct: Number(p.unrealized_plpc || 0),
  }));

  const today = toUsMarketDate(new Date());
  const liveCash = Number(alpacaAcct.cash);
  const [allLocks, sleeveView, sameDay] = await Promise.all([
    collectAllUserWashSaleLocks(vault, userId, today),
    syncAndBuildSleeveView(vault, acct, client, positions, liveCash, today),
    collectAccountSameDayActivity(vault, userId, accountId, client, today),
  ]);
  const guard = overrides?.overrideWashSaleGuard
    ? new WashSaleGuard([], Math.max(MIN_SAFE_BUFFER_DAYS, acct.washSaleBufferDays))
    : buildWashSaleGuard(allLocks, acct.washSaleBufferDays);

  const enginePlan = planRebalanceAndTlh({
    accountId,
    positions: sleeveView.positions,
    cash: sleeveView.cashUsd,
    targetWeights: constituentsToTargetWeights(indexData.constituents),
    taxLots: sleeveView.taxLots,
    constituents: indexData.constituents,
    washSaleGuard: guard,
    sameDayBoughtTickers: sameDay.boughtToday,
    sameDaySoldTickers: sameDay.soldToday,
    externalOverlapTickers: sleeveView.overlappingExternalTickers,
    asOfDate: today,
    forceRebalance,
    config: {
      benchmark: acct.benchmark,
      brokerType: acct.brokerType,
      lotAccountingMethod: acct.lotAccountingMethod,
      driftThresholdPct: acct.driftThresholdPct,
      tlhEnabled: acct.tlhEnabled,
      avoidTaxableGains: overrides?.overrideTaxLocked ? false : (acct.avoidTaxableGains ?? true),
      blockSameDayRoundTrips: true,
      tlhMinLossPct: acct.tlhMinLossPct,
      tlhMinLossDollars: acct.tlhMinLossDollars,
      tlhTaxRate: acct.tlhTaxRate,
    },
  });

  const accountLabelsById = new Map(
    vault.listAccounts(userId).map((a) => [a.id, a.label])
  );
  const livePositionByTicker = new Map(
    positions.map((p) => [p.ticker.toUpperCase(), p])
  );

  return {
    acct,
    client,
    today,
    allLocks,
    taxLots: sleeveView.taxLots,
    sleeveView,
    enginePlan,
    accountLabelsById,
    livePositionByTicker,
  };
}

export function registerPortfolioHandlers(vault: LocalKeyVault): void {
  // ── Local Portfolio Rendering, Drift & Tax-Lot Ledger Sync ──────────────────
  ipcMain.handle("portfolio:fetch", async (_e, { accountId }: { accountId: string }) => {
    const sess = requireSession();
    const acct = vault.getAccountPublic(sess.userId, accountId);
    const keys = vault.getDecryptedKeys(sess.userId, accountId);
    if (!acct) throw new Error("Account not found.");

    const client = createBrokerClient(acct, keys);
    const [alpacaAcct, rawPositions, clock, indexData] = await Promise.all([
      client.getAccount(),
      client.getPositions(),
      client.getClock().catch(() => ({ is_open: false, next_open: "", next_close: "" })),
      fetchIndexConstituentsForBenchmark(acct.benchmark),
    ]);

    const positions: PortfolioPosition[] = rawPositions.map((p) => ({
      ticker: p.symbol.toUpperCase(),
      qty: Number(p.qty),
      marketValue: Number(p.market_value),
      currentPrice: Number(p.current_price),
      avgEntryPrice: Number(p.avg_entry_price),
      unrealizedPl: Number(p.unrealized_pl || 0),
      unrealizedPlPct: Number(p.unrealized_plpc || 0),
    }));

    const today = toUsMarketDate(new Date());
    const liveCash = Number(alpacaAcct.cash);
    const [allLocks, sleeveView] = await Promise.all([
      collectAllUserWashSaleLocks(vault, sess.userId, today),
      syncAndBuildSleeveView(vault, acct, client, positions, liveCash, today),
    ]);

    const guard = buildWashSaleGuard(allLocks, acct.washSaleBufferDays);
    const targetWeights = constituentsToTargetWeights(indexData.constituents);

    const drift = computePortfolioDrift({
      positions: sleeveView.positions,
      cash: sleeveView.cashUsd,
      targetWeights,
      constituents: indexData.constituents,
      washSaleGuard: guard,
      asOfDate: today,
      config: {
        benchmark: acct.benchmark,
        brokerType: acct.brokerType,
        lotAccountingMethod: acct.lotAccountingMethod,
        driftThresholdPct: acct.driftThresholdPct,
        tlhEnabled: acct.tlhEnabled,
        avoidTaxableGains: acct.avoidTaxableGains ?? true,
        tlhMinLossPct: acct.tlhMinLossPct,
        tlhMinLossDollars: acct.tlhMinLossDollars,
        tlhTaxRate: acct.tlhTaxRate,
      },
    });

    vault.updateAccount(sess.userId, accountId, {
      lastDriftPct: drift.l1DriftPct,
      alpacaAccountNumber: alpacaAcct.account_number,
    });

    return {
      account: vault.getAccountPublic(sess.userId, accountId),
      alpacaAccount: alpacaAcct,
      positions: sleeveView.positions,
      taxLots: sleeveView.taxLots,
      clock,
      drift,
      sleeveSummary:
        acct.sleeveMode === "VIRTUAL_SLEEVE"
          ? {
              mode: "VIRTUAL_SLEEVE" as const,
              sleeveTag: sleeveView.sleeveTag,
              cashBudgetUsd: acct.sleeveCashBudgetUsd ?? 0,
              cashBalanceUsd: acct.sleeveCashBalanceUsd ?? acct.sleeveCashBudgetUsd ?? 0,
              effectiveCashUsd: sleeveView.cashUsd,
              sleeveEquityUsd: sleeveView.sleeveEquityUsd,
              untouchedExternalValueUsd: sleeveView.untouchedExternalValueUsd,
              untouchedExternalTickers: sleeveView.untouchedExternalTickers,
              overlappingExternalTickers: sleeveView.overlappingExternalTickers,
            }
          : null,
      indexSource: indexData.source,
      recentIndexChanges: indexData.recentChanges,
      activeWashSaleLocks: allLocks,
    };
  });

  // ── Preview & Execute Manual Local Rebalance + FIFO/HIFO TLH ────────────────
  ipcMain.handle(
    "rebalance:preview",
    async (
      _e,
      {
        accountId,
        forceRebalance,
        overrides,
      }: { accountId: string; forceRebalance: boolean; overrides?: ManualRebalanceOverrides }
    ) => {
      const sess = requireSession();
      const { allLocks, enginePlan, accountLabelsById } = await buildLivePlanForAccount(
        vault,
        sess.userId,
        accountId,
        forceRebalance,
        overrides
      );
      return {
        plan: toUiRebalancePlan(enginePlan, accountLabelsById),
        activeWashSaleLocks: allLocks,
      };
    }
  );

  ipcMain.handle(
    "rebalance:execute-local",
    async (
      _e,
      {
        accountId,
        forceRebalance,
        overrides,
      }: { accountId: string; forceRebalance: boolean; overrides?: ManualRebalanceOverrides }
    ) => {
      const sess = requireSession();
      const existing = vault.getAccountPublic(sess.userId, accountId);
      if (!existing) throw new Error("Account not found.");
      if (existing.autoRebalanceEnabled) {
        throw new Error(
          "Manual rebalancing is disabled while Automatic Rebalancing is ON for this account."
        );
      }

      const {
        acct,
        client,
        today,
        taxLots,
        enginePlan,
        accountLabelsById,
        livePositionByTicker,
      } = await buildLivePlanForAccount(
        vault,
        sess.userId,
        accountId,
        forceRebalance,
        overrides
      );
      const plan = toUiRebalancePlan(enginePlan, accountLabelsById);

      if (!plan.shouldExecute) {
        return { executed: false, plan };
      }

      const eventId = crypto.randomUUID();
      const sells = plan.orders.filter((o) => o.action === "SELL");
      const buys = plan.orders.filter((o) => o.action === "BUY");
      const executedTrades: LocalRebalanceEvent["trades"] = [];
      const newLocks: LocalWashSaleLock[] = [];
      const buf = Math.max(MIN_SAFE_BUFFER_DAYS, acct.washSaleBufferDays || MIN_SAFE_BUFFER_DAYS);
      const exp = addDaysIso(today, buf);

      const lotsByTicker = new Map<string, TaxLot[]>();
      for (const l of taxLots) {
        const arr = lotsByTicker.get(l.ticker) ?? [];
        arr.push({ ...l });
        lotsByTicker.set(l.ticker, arr);
      }

      let sellPauseDone = false;
      for (const order of [...sells, ...buys]) {
        if (order.action === "BUY" && sells.length > 0 && !sellPauseDone) {
          sellPauseDone = true;
          // Give market sell orders a moment to fill and release buying power before submitting buys
          await new Promise((r) => setTimeout(r, 1500));
        }
        const side = order.action.toLowerCase() as "buy" | "sell";
        const clientOrderId = formatOrderClientId({
          eventId,
          side,
          ticker: order.ticker,
          sleeveMode: acct.sleeveMode,
          sleeveTag: acct.sleeveTag,
          accountId: acct.id,
        });
        const livePos = livePositionByTicker.get(order.ticker.toUpperCase());
        let resp;
        if (
          side === "sell" &&
          client.submitQtyOrder &&
          livePos &&
          livePos.qty > 0 &&
          acct.sleeveMode !== "VIRTUAL_SLEEVE" &&
          order.notionalUsd >= livePos.marketValue * 0.985
        ) {
          // Full-position liquidation: sell exact share qty so a 1-cent intraday price dip
          // never triggers Alpaca 40310000 "insufficient qty available".
          resp = await client.submitQtyOrder(order.ticker, "sell", livePos.qty, clientOrderId);
        } else {
          const safeNotional =
            side === "sell" && livePos && livePos.marketValue > 0
              ? Math.min(order.notionalUsd, Math.floor(livePos.marketValue * 0.992 * 100) / 100)
              : order.notionalUsd;
          try {
            resp = await client.submitNotionalOrder(order.ticker, side, safeNotional, clientOrderId);
          } catch (submitErr: unknown) {
            const errMsg = submitErr instanceof Error ? submitErr.message : String(submitErr);
            const availMatch = /"available"\s*:\s*"([0-9.]+)"/.exec(errMsg);
            const availQty = availMatch ? Number(availMatch[1]) : 0;
            if (side === "sell" && client.submitQtyOrder && availQty > 1e-8) {
              resp = await client.submitQtyOrder(
                order.ticker,
                "sell",
                availQty,
                `${clientOrderId.slice(0, 40)}_q`
              );
            } else {
              throw submitErr;
            }
          }
        }
        executedTrades.push({
          action: order.action,
          ticker: order.ticker,
          qty: order.estimatedQty,
          priceUsd: order.refPrice,
          notionalUsd: order.notionalUsd,
          realizedGainLossUsd: order.action === "SELL" ? order.estimatedRealizedGlUsd : undefined,
          alpacaOrderId: resp.id,
        });

        if (order.action === "SELL") {
          const cur = lotsByTicker.get(order.ticker) ?? [];
          const dep = depleteLotsForSale(
            cur,
            order.estimatedQty,
            order.refPrice,
            acct.lotAccountingMethod
          );
          lotsByTicker.set(order.ticker, dep.remainingLots);

          if (order.isLossSale) {
            newLocks.push({
              id: crypto.randomUUID(),
              userId: sess.userId,
              sourceAccountId: accountId,
              ticker: order.ticker,
              identicalGroup: canonicalGroup(order.ticker),
              lockType: "LOSS_SALE_BUY_LOCK",
              triggerDate: today,
              expiresOn: exp,
              realizedLossUsd: Math.abs(order.estimatedRealizedGlUsd),
              source: "LOCAL",
            });
          }
        } else if (order.action === "BUY") {
          // Only record an immediate BUY lot when we have a real broker fill or live position price
          // (never persist placeholder $100 basis for newly opened tickers; next sync reconciles real fills).
          const filledPx = Number(resp.filled_avg_price || 0);
          const knownPx = filledPx > 0 ? filledPx : (livePositionByTicker.get(order.ticker.toUpperCase())?.currentPrice ?? 0);
          const filledQty = Number(resp.filled_qty || 0);
          if (knownPx > 0) {
            const qtyToRecord = filledQty > 0 ? filledQty : order.notionalUsd / knownPx;
            const cur = lotsByTicker.get(order.ticker) ?? [];
            cur.push({
              ticker: order.ticker,
              acquiredAt: today,
              costBasisPerShare: knownPx,
              remainingQty: qtyToRecord,
              originalQty: qtyToRecord,
              source: plan.estimatedHarvestedLossUsd > 0 ? "TLH_BUY" : "REBALANCE",
              orderId: resp.id,
            });
            lotsByTicker.set(order.ticker, cur);
          }

          newLocks.push({
            id: crypto.randomUUID(),
            userId: sess.userId,
            sourceAccountId: accountId,
            ticker: order.ticker,
            identicalGroup: canonicalGroup(order.ticker),
            lockType: "RECENT_BUY_SELL_GUARD",
            triggerDate: today,
            expiresOn: exp,
            realizedLossUsd: 0,
            source: "LOCAL",
          });
        }
      }

      const nextLots: TaxLot[] = [];
      for (const arr of lotsByTicker.values()) nextLots.push(...arr);
      vault.setAccountTaxLots(accountId, nextLots);

      if (acct.sleeveMode === "VIRTUAL_SLEEVE") {
        const nextCashBalance = applySleeveTradesToCashBalance(
          acct.sleeveCashBalanceUsd ?? acct.sleeveCashBudgetUsd ?? 0,
          plan.totalBoughtUsd,
          plan.totalSoldUsd
        );
        vault.updateAccount(sess.userId, accountId, {
          sleeveCashBalanceUsd: nextCashBalance,
        });
        try {
          await callBackendApi("PATCH", `/accounts/${accountId}`, {
            sleeve_cash_balance_usd: nextCashBalance,
          });
        } catch {
          // Local sleeve cash balance already persisted
        }
      }

      const eventRecord: LocalRebalanceEvent = {
        id: eventId,
        userId: sess.userId,
        accountId,
        eventType: plan.estimatedHarvestedLossUsd > 0 ? "MANUAL_TLH" : "MANUAL_REBALANCE",
        executionSource: "DESKTOP_LOCAL",
        benchmark: acct.benchmark,
        preDriftPct: plan.preDriftPct,
        postDriftPct: plan.postDriftPct,
        totalSoldUsd: plan.totalSoldUsd,
        totalBoughtUsd: plan.totalBoughtUsd,
        harvestedLossUsd: plan.estimatedHarvestedLossUsd,
        estimatedTaxSavingsUsd: plan.estimatedTaxSavingsUsd,
        executedAt: new Date().toISOString(),
        notes: plan.summaryReason,
        trades: executedTrades,
      };

      vault.recordEventAndLocks(eventRecord, newLocks);
      vault.updateAccount(sess.userId, accountId, {
        lastRebalancedAt: eventRecord.executedAt,
        lastDriftPct: plan.postDriftPct,
      });

      // Optionally sync telemetry & wash-sale locks (NEVER API keys!) to backend RDS
      try {
        await callBackendApi("POST", `/accounts/${accountId}/events/record`, {
          id: eventId,
          event_type: eventRecord.eventType,
          pre_drift_pct: eventRecord.preDriftPct,
          post_drift_pct: eventRecord.postDriftPct,
          total_sold_usd: eventRecord.totalSoldUsd,
          total_bought_usd: eventRecord.totalBoughtUsd,
          harvested_loss_usd: eventRecord.harvestedLossUsd,
          estimated_tax_savings_usd: eventRecord.estimatedTaxSavingsUsd,
          notes: eventRecord.notes,
          trades: executedTrades.map((t) => ({
            action: t.action,
            ticker: t.ticker,
            qty: t.qty,
            price_usd: t.priceUsd,
            notional_usd: t.notionalUsd,
            realized_gain_loss_usd: t.realizedGainLossUsd,
            alpaca_order_id: t.alpacaOrderId,
          })),
        });
      } catch {
        // Local vault already recorded everything
      }

      return { executed: true, event: eventRecord, plan };
    }
  );

  // ── TLH Summary, Active Wash-Sale Lockouts & Index Constituents ─────────────
  ipcMain.handle("tlh:summary", async (_e, { accountId }: { accountId?: string }) => {
    const sess = requireSession();
    const localEvents = vault.getEvents(sess.userId, accountId);
    const today = toUsMarketDate(new Date());
    const activeLocks = await collectAllUserWashSaleLocks(vault, sess.userId, today);

    const byId = new Map<string, LocalRebalanceEvent>(localEvents.map((e) => [e.id, e]));
    try {
      const route = accountId ? `/accounts/${accountId}/tlh-summary` : "/tlh-summary";
      const remote = await callBackendApi<{ events: Array<Record<string, unknown>> }>("GET", route);
      for (const re of remote?.events || []) {
        const id = String(re.id);
        if (!byId.has(id)) {
          byId.set(id, {
            id,
            userId: sess.userId,
            accountId: String(re.account_id),
            eventType: String(re.event_type) as LocalRebalanceEvent["eventType"],
            executionSource: String(re.execution_source) as LocalRebalanceEvent["executionSource"],
            benchmark: String(re.benchmark) as Benchmark,
            preDriftPct: Number(re.pre_drift_pct || 0),
            postDriftPct: Number(re.post_drift_pct || 0),
            totalSoldUsd: Number(re.total_sold_usd || 0),
            totalBoughtUsd: Number(re.total_bought_usd || 0),
            harvestedLossUsd: Number(re.harvested_loss_usd || 0),
            estimatedTaxSavingsUsd: Number(re.estimated_tax_savings_usd || 0),
            executedAt: String(re.executed_at),
            notes: String(re.notes || ""),
            trades: [],
          });
        }
      }
    } catch {
      // Local events are always available
    }

    const allEvents = Array.from(byId.values()).sort((a, b) => (a.executedAt < b.executedAt ? 1 : -1));
    const totalHarvestedLossUsd = allEvents.reduce((a, e) => a + e.harvestedLossUsd, 0);
    const totalEstimatedTaxSavingsUsd = allEvents.reduce((a, e) => a + e.estimatedTaxSavingsUsd, 0);
    const totalSoldUsd = allEvents.reduce((a, e) => a + e.totalSoldUsd, 0);
    const totalBoughtUsd = allEvents.reduce((a, e) => a + e.totalBoughtUsd, 0);

    const monthMap = new Map<
      string,
      { month: string; harvestedLossUsd: number; taxSavingsUsd: number; events: number }
    >();
    for (const ev of [...allEvents].reverse()) {
      const m = ev.executedAt.slice(0, 7);
      const prev = monthMap.get(m) || { month: m, harvestedLossUsd: 0, taxSavingsUsd: 0, events: 0 };
      prev.harvestedLossUsd += ev.harvestedLossUsd;
      prev.taxSavingsUsd += ev.estimatedTaxSavingsUsd;
      prev.events += 1;
      monthMap.set(m, prev);
    }
    let running = 0;
    const monthly = Array.from(monthMap.values()).map((row) => {
      running += row.harvestedLossUsd;
      return {
        ...row,
        harvestedLossUsd: Number(row.harvestedLossUsd.toFixed(2)),
        taxSavingsUsd: Number(row.taxSavingsUsd.toFixed(2)),
        cumulativeLossUsd: Number(running.toFixed(2)),
      };
    });

    return {
      totals: {
        totalEvents: allEvents.length,
        tlhEventsCount: allEvents.filter((e) => e.harvestedLossUsd > 0).length,
        totalHarvestedLossUsd: Number(totalHarvestedLossUsd.toFixed(2)),
        totalEstimatedTaxSavingsUsd: Number(totalEstimatedTaxSavingsUsd.toFixed(2)),
        totalSoldUsd: Number(totalSoldUsd.toFixed(2)),
        totalBoughtUsd: Number(totalBoughtUsd.toFixed(2)),
      },
      monthly,
      events: allEvents,
      activeWashSaleLocks: activeLocks,
    };
  });

  ipcMain.handle("wash-sales:list", async () => {
    const sess = requireSession();
    const today = toUsMarketDate(new Date());
    return {
      asOfDate: today,
      activeLocks: await collectAllUserWashSaleLocks(vault, sess.userId, today),
    };
  });

  ipcMain.handle("indices:get", async (_e, { benchmark }: { benchmark: Benchmark }) => {
    requireSession();
    return fetchIndexConstituentsForBenchmark(benchmark);
  });
}
