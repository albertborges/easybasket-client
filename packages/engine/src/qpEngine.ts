/**
 * Deterministic Direct-Indexing Rebalancer & Convex QP Tax-Loss Harvesting Engine.
 *
 * Strictly supports EasyBasket's clean-room rules-based baskets:
 *   - `US500`: US Large Cap 500
 *   - `US100`: US Top 100 Growth/Tech
 *
 * Supports broker-aligned tax-lot accounting:
 *   - `FIFO` (First-In, First-Out — matches Alpaca Retail 1099-B clearing!)
 *   - `HIFO` (Highest-In, First-Out — matches IBKR Tax Optimizer "Highest Cost")
 *
 * Architecture:
 *   min_{w_new}  (w_new - w_idx)^T Sigma (w_new - w_idx)
 *                - lambda_tax * sum_l [ tau * max(0, Cost_l - P_t) * dq_sell_l ]
 *                + gamma * sum_i |dw_i|
 *
 * Subject to:
 *   - Strict cross-account WashSaleGuard (31+ calendar day bidirectional lockouts)
 *   - Multi-lot underwater wash-sale check with 0.5% intraday slippage cushion
 *   - Broker-aligned FIFO/HIFO lot depletion (FIFO never triggers a gain on an older lot!)
 *   - Same-day cash neutrality: sum(Buys) == sum(Sells) + deployableCash
 *   - Scale-invariant mega-cap tranching guardrail (cumulative floor + 3.5% daily harvest slice)
 *   - Tax-aware overweight band when TLH is active
 */

import { buildShrunkCovariance, sectorBeta, type CovarianceOperator } from "./covariance";
import {
  computePortfolioDrift,
  estimateSaleGl,
  hasAnyUnderwaterLot,
  normalizePositionsMap,
  resolveEngineConfig,
  roundTo,
  validateBenchmark,
  type ComputeDriftParams,
} from "./drift";
import { solveQpBuyAllocation } from "./qpSolver";
import { sortLotsForMethod } from "./taxLots";
import { planTlhSells } from "./tlhPlanner";
import {
  estimateOrderCommissionUsd,
  type EngineConfig,
  type IndexConstituent,
  type PortfolioPosition,
  type ProposedOrder,
  type RejectedOrder,
  type SkippedGainTrim,
  type TaxLot,
  type TradePlan,
} from "./types";
import { canonicalGroup, toIsoDate, type WashSaleGuard } from "./washSaleGuard";

export {
  buildShrunkCovariance,
  computePortfolioDrift,
  estimateSaleGl,
  hasAnyUnderwaterLot,
  resolveEngineConfig,
  sectorBeta,
  solveQpBuyAllocation,
  validateBenchmark,
  type ComputeDriftParams,
  type CovarianceOperator,
};

export interface PlanRebalanceParams {
  accountId: string;
  positions: Record<string, PortfolioPosition> | PortfolioPosition[];
  cash: number;
  targetWeights: Record<string, number>;
  taxLots?: TaxLot[];
  washSaleGuard: WashSaleGuard;
  config: EngineConfig;
  asOfDate: Date | string;
  forceRebalance?: boolean;
  /** Tickers bought earlier on the same US trading day in THIS account (for PDT / GFV guard) */
  sameDayBoughtTickers?: Iterable<string>;
  /** Tickers sold earlier on the same US trading day in THIS account (for PDT / GFV guard) */
  sameDaySoldTickers?: Iterable<string>;
  /**
   * Virtual Sleeve FIFO Overlap Guard: tickers held BOTH in this sleeve AND externally
   * in the same brokerage account (protected from TLH/FIFO gain sells on Alpaca).
   */
  externalOverlapTickers?: Iterable<string>;
  constituents?: IndexConstituent[];
  returnsMatrix?: number[][];
  betas?: Record<string, number>;
  vols?: Record<string, number>;
}

/** Deterministically plan all sells (broker-aligned FIFO/HIFO TLH + drift trims) and QP replacement buys. */
export function planRebalanceAndTlh(params: PlanRebalanceParams): TradePlan {
  const cfg = resolveEngineConfig(params.config);
  const asOfIso = toIsoDate(params.asOfDate);
  const posMap = normalizePositionsMap(params.positions);
  const sectors: Record<string, string> = {};
  for (const c of params.constituents || []) {
    if (c.sector) sectors[c.ticker.trim().toUpperCase()] = c.sector;
  }

  const drift = computePortfolioDrift({
    positions: params.positions,
    cash: params.cash,
    targetWeights: params.targetWeights,
    config: cfg,
    constituents: params.constituents,
    washSaleGuard: params.washSaleGuard,
    asOfDate: asOfIso,
    returnsMatrix: params.returnsMatrix,
    betas: params.betas,
    vols: params.vols,
  });

  const totalEquity = drift.totalEquity;
  if (totalEquity < cfg.minOrderNotional) {
    return {
      benchmark: cfg.benchmark,
      lotAccountingMethod: cfg.lotAccountingMethod,
      asOfDate: asOfIso,
      shouldExecute: false,
      summaryReason: "Account equity is below minimum tradeable threshold.",
      preDriftPct: drift.l1DriftPct,
      postDriftPct: drift.l1DriftPct,
      preTrackingErrorPct: drift.estimatedTrackingErrorPct,
      postTrackingErrorPct: drift.estimatedTrackingErrorPct,
      orders: [],
      rejectedWashSaleOrders: [],
      blockedSameDayRoundTrips: [],
      skippedGainTrims: [],
      totalSoldUsd: 0,
      totalBoughtUsd: 0,
      estimatedHarvestedLossUsd: 0,
      estimatedTaxSavingsUsd: 0,
      estimatedCommissionUsd: 0,
    };
  }

  let twSum = 0;
  for (const w of Object.values(params.targetWeights)) {
    if (w > 0) twSum += w;
  }
  const normTargets = new Map<string, number>();
  if (twSum > 0) {
    for (const [k, w] of Object.entries(params.targetWeights)) {
      if (w > 0) normTargets.set(k.trim().toUpperCase(), w / twSum);
    }
  }

  const allTickers = Array.from(new Set([...normTargets.keys(), ...posMap.keys()])).sort();
  const idxMap = new Map<string, number>(allTickers.map((t, i) => [t, i]));
  const n = allTickers.length;

  const wActual = new Float64Array(n);
  const wTarget = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = allTickers[i];
    const p = posMap.get(t);
    wActual[i] = p ? Math.max(p.marketValue, 0) / totalEquity : 0;
    wTarget[i] = normTargets.get(t) ?? 0;
  }

  const sigma = buildShrunkCovariance(allTickers, {
    returnsMatrix: params.returnsMatrix,
    betas: params.betas,
    vols: params.vols,
    sectors: Object.keys(sectors).length ? sectors : undefined,
    shrinkageDelta: cfg.shrinkageDelta,
  });

  // Organize tax lots per ticker sorted in broker depletion order (FIFO or HIFO)
  const lotsByTicker = new Map<string, TaxLot[]>();
  for (const lot of params.taxLots || []) {
    if (lot.remainingQty > 1e-8) {
      const t = lot.ticker.trim().toUpperCase();
      const arr = lotsByTicker.get(t) ?? [];
      arr.push({ ...lot, ticker: t });
      lotsByTicker.set(t, arr);
    }
  }
  for (const [t, arr] of lotsByTicker.entries()) {
    lotsByTicker.set(t, sortLotsForMethod(arr, cfg.lotAccountingMethod));
  }

  const sameDayBought = new Set<string>(
    Array.from(params.sameDayBoughtTickers || [], (t) => String(t).trim().toUpperCase())
  );
  const sameDaySold = new Set<string>(
    Array.from(params.sameDaySoldTickers || [], (t) => String(t).trim().toUpperCase())
  );
  const externalOverlap = new Set<string>(
    Array.from(params.externalOverlapTickers || [], (t) => String(t).trim().toUpperCase())
  );
  const skippedGainTrims: SkippedGainTrim[] = [];
  const reasons: string[] = [];

  const sortedPosEntries = Array.from(posMap.entries()).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  );

  // ------------------------------------------------------------------
  // PHASE 1: TAX-LOSS HARVESTING SELLS (FIFO/HIFO + 2% Gate + Wash-Sale + TE Cap + Daily Tranche)
  // ------------------------------------------------------------------
  const tlhPhase = planTlhSells({
    accountId: params.accountId,
    sortedPosEntries,
    lotsByTicker,
    normTargets,
    totalEquity,
    asOfIso,
    cfg,
    washSaleGuard: params.washSaleGuard,
    sameDayBought,
    externalOverlapTickers: externalOverlap,
  });
  const proposedSells = tlhPhase.proposedSells;
  const sellDollarsByTicker = tlhPhase.sellDollarsByTicker;
  const preFilteredWashRejects = tlhPhase.preFilteredWashRejects;
  const blockedSameDayRoundTrips = tlhPhase.blockedSameDayRoundTrips;
  let harvestedLossTotal = tlhPhase.harvestedLossTotal;
  if (tlhPhase.summaryReason) {
    reasons.push(tlhPhase.summaryReason);
  }

  // ------------------------------------------------------------------
  // PHASE 2: TAX-AWARE DRIFT REBALANCING TRIMS (When Drift >= Threshold or Forced)
  // ------------------------------------------------------------------
  const doRebalance = Boolean(params.forceRebalance) || drift.driftExceedsThreshold;
  if (doRebalance) {
    reasons.push(
      `Drift rebalance triggered (L1 drift ${(drift.l1DriftPct * 100).toFixed(2)}% vs threshold ${(cfg.driftThresholdPct * 100).toFixed(2)}%)`
    );
    for (const [t, pos] of sortedPosEntries) {
      const alreadySelling = sellDollarsByTicker.get(t) ?? 0;
      const remainingMv = Math.max(pos.marketValue - alreadySelling, 0);
      const targetW = normTargets.get(t) ?? 0;
      const targetMv = targetW * totalEquity;
      const excessMv = remainingMv - targetMv;
      const excessW = excessMv / totalEquity;

      // Scale trim band proportionally so 100-stock & 500-stock baskets (where typical weights
      // are 0.1%–2%) actually trim overweight positions—especially on explicit manual rebalance—
      // while Tax-Locked (`avoidTaxableGains`) and 31-day Wash-Sale Guard still protect lots.
      const overweightBand = params.forceRebalance
        ? Math.max(0.001, 0.1 * targetW)
        : cfg.tlhEnabled
          ? Math.max(0.0075, 0.4 * targetW)
          : Math.max(0.0035, 0.25 * targetW);
      const shouldTrim =
        (targetW === 0 && remainingMv >= cfg.minOrderNotional) ||
        (excessW >= overweightBand && excessMv >= cfg.minOrderNotional);
      if (!shouldTrim) continue;

      const trimVal = targetW === 0 ? remainingMv : excessMv;
      const tLots = lotsByTicker.get(t) ?? [];

      // IRONCLAD MULTI-LOT WASH-SALE CHECK + 0.5% SLIPPAGE CUSHION
      const hasUnderwater = hasAnyUnderwaterLot(pos.currentPrice, tLots, pos.avgEntryPrice);
      const trimQty = trimVal / Math.max(pos.currentPrice, 1e-6);
      const {
        totalGl: estGl,
        anyLotLoss,
        anyLotGain,
      } = estimateSaleGl(
        trimQty,
        pos.currentPrice,
        tLots,
        pos.avgEntryPrice,
        cfg.lotAccountingMethod
      );

      // SAME-DAY ROUND-TRIP / PDT & GFV GUARD (FINRA Rule 4210):
      // Never sell a ticker that was bought earlier on the same US trading day in this account.
      if (cfg.blockSameDayRoundTrips && sameDayBought.has(t)) {
        blockedSameDayRoundTrips.push({
          order: {
            accountId: params.accountId,
            ticker: t,
            action: "SELL",
            notionalUsd: roundTo(trimVal, 2),
            estimatedQty: roundTo(trimQty, 6),
            refPrice: pos.currentPrice,
            isLossSale: anyLotLoss || estGl < 0,
            estimatedRealizedGlUsd: roundTo(estGl, 2),
            reason: "Drift trim deferred by Same-Day Round-Trip / PDT Guard",
          },
          reason: `PDT / Same-Day Round-Trip Guard: ${t} was bought earlier today (${asOfIso}); selling same-day is blocked to prevent Pattern Day Trader (FINRA Rule 4210) and Good Faith Violations. Eligible next market day.`,
        });
        continue;
      }

      // VIRTUAL SLEEVE FIFO OVERLAP GUARD:
      // On Alpaca FIFO, avoid trimming an overlapping ticker that also has external manual
      // shares when Tax-Locked mode is active, preventing accidental sale of older manual lots.
      if (cfg.avoidTaxableGains && cfg.lotAccountingMethod === "FIFO" && externalOverlap.has(t)) {
        skippedGainTrims.push({
          ticker: t,
          excessUsd: roundTo(trimVal, 2),
          estimatedGainUsd: roundTo(Math.max(estGl, 0), 2),
          reason: `Sleeve FIFO Guard: skipped trimming ${t} because external manual shares exist in this Alpaca account`,
        });
        continue;
      }

      // TAX-LOCKED REBALANCING ("Never Sell Winners at a Gain"):
      // Never liquidate appreciated lots just to trim overweight drift; instead
      // let TLH proceeds and future cash inflows naturally rebalance the basket!
      if (cfg.avoidTaxableGains && (anyLotGain || estGl > 0.01)) {
        const gainUsd = roundTo(Math.max(estGl, 0), 2);
        skippedGainTrims.push({
          ticker: t,
          excessUsd: roundTo(trimVal, 2),
          estimatedGainUsd: gainUsd,
          reason:
            targetW === 0
              ? `Tax-Locked: held removed constituent to avoid ~$${gainUsd.toFixed(2)} taxable gain`
              : `Tax-Locked: held overweight winner to avoid ~$${gainUsd.toFixed(2)} taxable gain`,
        });
        continue;
      }

      const couldBeLoss = anyLotLoss || estGl < 0 || hasUnderwater;

      if (couldBeLoss) {
        const wsDec = params.washSaleGuard.canSellAtLoss(t, asOfIso);
        if (!wsDec.allowed) {
          preFilteredWashRejects.push({
            order: {
              accountId: params.accountId,
              ticker: t,
              action: "SELL",
              notionalUsd: roundTo(trimVal, 2),
              estimatedQty: roundTo(trimQty, 6),
              refPrice: pos.currentPrice,
              isLossSale: true,
              estimatedRealizedGlUsd: roundTo(estGl, 2),
              reason: "Drift trim with potential loss blocked by 31d wash-sale guard",
            },
            reason: wsDec.reason,
          });
          continue;
        }
      }

      const isLoss = anyLotLoss || estGl < 0;
      const prev = proposedSells.get(t);
      if (prev) {
        const newNotional = roundTo(prev.notionalUsd + trimVal, 2);
        const newGl = roundTo(prev.estimatedRealizedGlUsd + estGl, 2);
        proposedSells.set(t, {
          accountId: params.accountId,
          ticker: t,
          action: "SELL",
          notionalUsd: newNotional,
          estimatedQty: roundTo(newNotional / Math.max(pos.currentPrice, 1e-6), 6),
          refPrice: pos.currentPrice,
          isLossSale: prev.isLossSale || isLoss,
          estimatedRealizedGlUsd: newGl,
          reason: targetW === 0 ? "Removed from basket" : prev.reason,
        });
        sellDollarsByTicker.set(t, newNotional);
      } else {
        const roundedTrim = roundTo(trimVal, 2);
        proposedSells.set(t, {
          accountId: params.accountId,
          ticker: t,
          action: "SELL",
          notionalUsd: roundedTrim,
          estimatedQty: roundTo(roundedTrim / Math.max(pos.currentPrice, 1e-6), 6),
          refPrice: pos.currentPrice,
          isLossSale: isLoss,
          estimatedRealizedGlUsd: roundTo(estGl, 2),
          reason: targetW === 0 ? "Removed from basket" : "Trim overweight drift",
        });
        sellDollarsByTicker.set(t, roundedTrim);
      }
      if (estGl < 0) {
        harvestedLossTotal += Math.abs(estGl);
      }
    }
    if (skippedGainTrims.length > 0) {
      const avoidedSum = skippedGainTrims.reduce((acc, s) => acc + s.estimatedGainUsd, 0);
      reasons.push(
        `Tax-Locked held ${skippedGainTrims.length} appreciated position(s) (avoided ~$${avoidedSum.toFixed(2)} taxable gains)`
      );
    }
  }

  let totalSellUsd = 0;
  for (const v of sellDollarsByTicker.values()) totalSellUsd += v;
  const excessCash = doRebalance ? Math.max(0, params.cash - cfg.cashReservePct * totalEquity) : 0;
  const buyBudgetUsd = totalSellUsd + excessCash;

  if (buyBudgetUsd < cfg.minOrderNotional && proposedSells.size === 0) {
    const avoidedSum = skippedGainTrims.reduce((acc, s) => acc + s.estimatedGainUsd, 0);
    const driftPctStr = `${(drift.l1DriftPct * 100).toFixed(2)}%`;
    let summaryReason: string;
    if (blockedSameDayRoundTrips.length > 0 && skippedGainTrims.length === 0 && preFilteredWashRejects.length === 0) {
      summaryReason =
        `Portfolio drift is ${driftPctStr}, but the Same-Day Round-Trip / PDT Guard deferred ${blockedSameDayRoundTrips.length} sale(s) ` +
        `on stocks already bought earlier today to avoid FINRA Pattern Day Trader / Good Faith Violations. Try again on the next trading day.`;
    } else if (skippedGainTrims.length > 0 && (preFilteredWashRejects.length > 0 || blockedSameDayRoundTrips.length > 0)) {
      const extraParts: string[] = [];
      if (preFilteredWashRejects.length > 0) {
        extraParts.push(`the 31-day Wash-Sale Guard blocked ${preFilteredWashRejects.length} loss sale(s)`);
      }
      if (blockedSameDayRoundTrips.length > 0) {
        extraParts.push(`the Same-Day PDT Guard deferred ${blockedSameDayRoundTrips.length} same-day sale(s) until tomorrow`);
      }
      summaryReason =
        `Portfolio drift is ${driftPctStr}, but Tax-Locked mode held ${skippedGainTrims.length} appreciated overweight position(s) ` +
        `(avoiding ~$${avoidedSum.toFixed(2)} in taxable gains) and ${extraParts.join(" and ")}.`;
    } else if (skippedGainTrims.length > 0) {
      summaryReason =
        `Portfolio drift is ${driftPctStr}, but Tax-Locked mode held ${skippedGainTrims.length} appreciated overweight position(s) ` +
        `(avoiding ~$${avoidedSum.toFixed(2)} in taxable gains) and no excess cash is available. ` +
        `To trim winners now, temporarily turn off "Never Sell Winners at a Gain" under Advanced Settings.`;
    } else if (preFilteredWashRejects.length > 0 || blockedSameDayRoundTrips.length > 0) {
      const parts: string[] = [];
      if (blockedSameDayRoundTrips.length > 0) {
        parts.push(`the Same-Day PDT Guard deferred ${blockedSameDayRoundTrips.length} sale(s) on stocks bought today`);
      }
      if (preFilteredWashRejects.length > 0) {
        parts.push(`the 31-day Wash-Sale Guard blocked ${preFilteredWashRejects.length} loss sale(s)`);
      }
      summaryReason = `Portfolio drift is ${driftPctStr}, but ${parts.join(" and ")} with no excess cash available.`;
    } else if (drift.driftExceedsThreshold || params.forceRebalance) {
      summaryReason =
        `Portfolio drift is ${driftPctStr}, but no overweight holdings exceeded the minimum trim size ($${cfg.minOrderNotional}) and no excess cash is available.`;
    } else {
      summaryReason =
        "Portfolio is within drift threshold and no wash-sale-safe TLH opportunities exist.";
    }
    return {
      benchmark: cfg.benchmark,
      lotAccountingMethod: cfg.lotAccountingMethod,
      asOfDate: asOfIso,
      shouldExecute: false,
      summaryReason,
      preDriftPct: drift.l1DriftPct,
      postDriftPct: drift.l1DriftPct,
      preTrackingErrorPct: drift.estimatedTrackingErrorPct,
      postTrackingErrorPct: drift.estimatedTrackingErrorPct,
      orders: [],
      rejectedWashSaleOrders: deduplicateRejectedOrders(preFilteredWashRejects),
      blockedSameDayRoundTrips: deduplicateRejectedOrders(blockedSameDayRoundTrips),
      skippedGainTrims,
      totalSoldUsd: 0,
      totalBoughtUsd: 0,
      estimatedHarvestedLossUsd: 0,
      estimatedTaxSavingsUsd: 0,
      estimatedCommissionUsd: 0,
    };
  }

  // ------------------------------------------------------------------
  // PHASE 3: QP BUY OPTIMIZATION OVER WASH-SALE-ELIGIBLE BASKET STOCKS
  // ------------------------------------------------------------------
  const wPostSell = new Float64Array(wActual);
  const soldLossGroups = new Set<string>();
  for (const [t, amt] of sellDollarsByTicker.entries()) {
    const idx = idxMap.get(t);
    if (idx !== undefined) {
      wPostSell[idx] = Math.max(0, wPostSell[idx] - amt / totalEquity);
    }
    if (proposedSells.get(t)?.isLossSale) {
      soldLossGroups.add(canonicalGroup(t));
    }
  }

  const eligibleIndices: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = allTickers[i];
    const targetW = normTargets.get(t) ?? 0;
    if (targetW <= 0) continue;
    if (proposedSells.has(t) || soldLossGroups.has(canonicalGroup(t))) {
      continue;
    }
    // Same-Day Round-Trip / PDT Guard: never buy back a stock already sold earlier today
    if (cfg.blockSameDayRoundTrips && sameDaySold.has(t)) {
      if (targetW - wPostSell[i] >= 0.001) {
        const deficitUsd = roundTo((targetW - wPostSell[i]) * totalEquity, 2);
        const px = posMap.get(t)?.currentPrice || 100;
        blockedSameDayRoundTrips.push({
          order: {
            accountId: params.accountId,
            ticker: t,
            action: "BUY",
            notionalUsd: deficitUsd,
            estimatedQty: roundTo(deficitUsd / Math.max(px, 0.01), 6),
            refPrice: px,
            isLossSale: false,
            estimatedRealizedGlUsd: 0,
            reason: "Rebuy deferred by Same-Day Round-Trip / PDT Guard",
          },
          reason: `PDT / Same-Day Round-Trip Guard: ${t} was sold earlier today (${asOfIso}); buying back same-day is blocked to prevent Pattern Day Trader / Good Faith Violations. Eligible next market day.`,
        });
      }
      continue;
    }
    if (params.washSaleGuard.canBuy(t, asOfIso).allowed) {
      eligibleIndices.push(i);
    }
  }

  const buyBudgetWeight = buyBudgetUsd / totalEquity;
  const buyWeights = solveQpBuyAllocation(
    wPostSell,
    wTarget,
    sigma,
    eligibleIndices,
    buyBudgetWeight
  );

  const buyDollars = new Float64Array(n);
  let filteredSum = 0;
  for (let i = 0; i < n; i++) {
    const d = buyWeights[i] * totalEquity;
    if (d >= cfg.minOrderNotional) {
      buyDollars[i] = d;
      filteredSum += d;
    }
  }

  // Commission-aware consolidation: if buyBudgetUsd >= minOrderNotional, but the unconstrained QP
  // spread it into many small slices each below minOrderNotional (common on IBKR's $250 floor),
  // concentrate into the top K highest-priority QP candidates so every order >= minOrderNotional
  // and 100% of proceeds remain invested rather than stranded in cash.
  if (filteredSum === 0 && buyBudgetUsd >= cfg.minOrderNotional && eligibleIndices.length > 0) {
    const maxOrders = Math.max(1, Math.floor(buyBudgetUsd / cfg.minOrderNotional));
    const ranked = eligibleIndices
      .map((idx) => ({
        idx,
        qpUsd: buyWeights[idx] * totalEquity,
        deficit: wTarget[idx] - wPostSell[idx],
      }))
      .sort((a, b) => b.qpUsd - a.qpUsd || b.deficit - a.deficit || a.idx - b.idx);
    const topIndices = ranked.slice(0, maxOrders).map((r) => r.idx);
    const concentratedWeights = solveQpBuyAllocation(
      wPostSell,
      wTarget,
      sigma,
      topIndices,
      buyBudgetWeight
    );
    for (const idx of topIndices) {
      const d = concentratedWeights[idx] * totalEquity;
      if (d >= cfg.minOrderNotional) {
        buyDollars[idx] = d;
        filteredSum += d;
      }
    }
    if (filteredSum === 0 && topIndices.length > 0) {
      // Fallback: place the full budget on the single highest-priority replacement
      buyDollars[topIndices[0]] = buyBudgetUsd;
      filteredSum = buyBudgetUsd;
    }
  }

  if (filteredSum > 0) {
    const scale = buyBudgetUsd / filteredSum;
    for (let i = 0; i < n; i++) {
      buyDollars[i] *= scale;
    }
  }

  const proposedBuys: ProposedOrder[] = [];
  for (let i = 0; i < n; i++) {
    const amt = roundTo(buyDollars[i], 2);
    if (amt >= cfg.minOrderNotional) {
      const t = allTickers[i];
      const px = posMap.get(t)?.currentPrice || 100;
      proposedBuys.push({
        accountId: params.accountId,
        ticker: t,
        action: "BUY",
        notionalUsd: amt,
        estimatedQty: roundTo(amt / Math.max(px, 0.01), 6),
        refPrice: px,
        isLossSale: false,
        estimatedRealizedGlUsd: 0,
        reason: "QP tracking-error optimal replacement",
      });
    }
  }

  // ------------------------------------------------------------------
  // PHASE 4: FINAL ATOMIC WASH-SALE GATE
  // ------------------------------------------------------------------
  const rawBatch = [...Array.from(proposedSells.values()), ...proposedBuys];
  const { approved, rejected } = params.washSaleGuard.validateOrderBatch(rawBatch, asOfIso);

  const wPost = new Float64Array(wActual);
  let totSoldApproved = 0;
  let totBoughtApproved = 0;
  let approvedHarvestedLoss = 0;
  let estimatedCommissionUsd = 0;

  for (const o of approved) {
    const i = idxMap.get(o.ticker.toUpperCase());
    estimatedCommissionUsd += estimateOrderCommissionUsd(
      o.notionalUsd,
      o.estimatedQty,
      cfg.brokerType,
      cfg.commissionPerOrderUsd
    );
    if (o.action === "SELL") {
      totSoldApproved += o.notionalUsd;
      if (o.isLossSale) {
        approvedHarvestedLoss += Math.abs(o.estimatedRealizedGlUsd);
      }
      if (i !== undefined) {
        wPost[i] = Math.max(0, wPost[i] - o.notionalUsd / totalEquity);
      }
    } else if (o.action === "BUY") {
      totBoughtApproved += o.notionalUsd;
      if (i !== undefined) {
        wPost[i] += o.notionalUsd / totalEquity;
      }
    }
  }

  const postCash = Math.max(0, params.cash + totSoldApproved - totBoughtApproved);
  const postCashW = postCash / totalEquity;
  const postActive = new Float64Array(n);
  let postSumAbs = 0;
  for (let i = 0; i < n; i++) {
    const diff = wPost[i] - wTarget[i];
    postActive[i] = diff;
    postSumAbs += Math.abs(diff);
  }
  const postL1Drift = 0.5 * (postSumAbs + Math.max(0, postCashW - cfg.cashReservePct));
  const postTe = n > 0 ? Math.sqrt(Math.max(sigma.quadForm(postActive), 0)) : 0;

  return {
    benchmark: cfg.benchmark,
    lotAccountingMethod: cfg.lotAccountingMethod,
    asOfDate: asOfIso,
    shouldExecute: approved.length > 0,
    summaryReason: reasons.length ? reasons.join("; ") : "No action required",
    preDriftPct: roundTo(drift.l1DriftPct, 6),
    postDriftPct: roundTo(postL1Drift, 6),
    preTrackingErrorPct: roundTo(drift.estimatedTrackingErrorPct, 6),
    postTrackingErrorPct: roundTo(postTe, 6),
    orders: approved,
    rejectedWashSaleOrders: deduplicateRejectedOrders([...preFilteredWashRejects, ...rejected]),
    blockedSameDayRoundTrips: deduplicateRejectedOrders(blockedSameDayRoundTrips),
    skippedGainTrims,
    totalSoldUsd: roundTo(totSoldApproved, 2),
    totalBoughtUsd: roundTo(totBoughtApproved, 2),
    estimatedHarvestedLossUsd: roundTo(approvedHarvestedLoss, 2),
    estimatedTaxSavingsUsd: roundTo(approvedHarvestedLoss * cfg.tlhTaxRate, 2),
    estimatedCommissionUsd: roundTo(estimatedCommissionUsd, 2),
  };
}

function deduplicateRejectedOrders(items: RejectedOrder[]): RejectedOrder[] {
  const seen = new Set<string>();
  const out: RejectedOrder[] = [];
  for (const item of items) {
    const key = `${item.order.action}:${item.order.ticker.toUpperCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}
