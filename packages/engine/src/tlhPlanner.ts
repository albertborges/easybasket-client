/**
 * Phase 1 Tax-Loss Harvesting (TLH) Planner.
 *
 * Evaluates broker-aligned tax lots (FIFO for Alpaca, HIFO for IBKR) against:
 *   1. Minimum loss percentage & dollar materiality thresholds
 *   2. Same-Day Round-Trip / FINRA PDT & GFV Guard
 *   3. Cross-account 31-day bidirectional Wash-Sale Guard
 *   4. Scale-invariant single-stock tracking-error underweight caps
 *   5. Optional daily TLH sell budget cap (multi-day tranching)
 */

import { roundTo } from "./drift";
import { computeHarvestableLots } from "./taxLots";
import type {
  PortfolioPosition,
  ProposedOrder,
  RejectedOrder,
  ResolvedEngineConfig,
  TaxLot,
} from "./types";
import type { WashSaleGuard } from "./washSaleGuard";

export interface PlanTlhSellsParams {
  accountId: string;
  sortedPosEntries: Array<[string, PortfolioPosition]>;
  lotsByTicker: Map<string, TaxLot[]>;
  normTargets: Map<string, number>;
  totalEquity: number;
  asOfIso: string;
  cfg: ResolvedEngineConfig;
  washSaleGuard: WashSaleGuard;
  sameDayBought: Set<string>;
  /**
   * Tickers held BOTH in a virtual sleeve AND externally in the same broker account.
   * On Alpaca FIFO, selling sleeve shares of an overlapping ticker would deplete older
   * manual lots on Form 1099-B, so TLH skips them to prevent surprise taxable gains.
   */
  externalOverlapTickers?: Set<string>;
}

export interface PlanTlhSellsResult {
  proposedSells: Map<string, ProposedOrder>;
  sellDollarsByTicker: Map<string, number>;
  preFilteredWashRejects: RejectedOrder[];
  blockedSameDayRoundTrips: RejectedOrder[];
  harvestedLossTotal: number;
  summaryReason: string | null;
}

interface TlhCandidate {
  ticker: string;
  pos: PortfolioPosition;
  rawSellVal: number;
  harvestableQty: number;
  harvestableLoss: number;
}

/**
 * Identify and size wash-sale-safe, tracking-error-capped tax-loss harvest sells
 * for Phase 1 of `planRebalanceAndTlh`.
 */
export function planTlhSells(params: PlanTlhSellsParams): PlanTlhSellsResult {
  const {
    accountId,
    sortedPosEntries,
    lotsByTicker,
    normTargets,
    totalEquity,
    asOfIso,
    cfg,
    washSaleGuard,
    sameDayBought,
    externalOverlapTickers,
  } = params;

  const proposedSells = new Map<string, ProposedOrder>();
  const sellDollarsByTicker = new Map<string, number>();
  const preFilteredWashRejects: RejectedOrder[] = [];
  const blockedSameDayRoundTrips: RejectedOrder[] = [];
  let harvestedLossTotal = 0;

  if (!cfg.tlhEnabled) {
    return {
      proposedSells,
      sellDollarsByTicker,
      preFilteredWashRejects,
      blockedSameDayRoundTrips,
      harvestedLossTotal,
      summaryReason: null,
    };
  }

  // Commission-aware TLH profitability floor:
  // On commissioned brokers (e.g. IBKR Pro Tiered $0.35/order -> $0.70 round-trip min),
  // require expected year-1 tax savings to be at least 10x the minimum round-trip commission
  // so small harvests never bleed fees.
  const commissionFloorLossUsd =
    cfg.commissionPerOrderUsd > 0 && cfg.tlhTaxRate > 0
      ? (10 * 2 * cfg.commissionPerOrderUsd) / cfg.tlhTaxRate
      : 0;
  const effectiveMinLossDollars = Math.max(cfg.tlhMinLossDollars, commissionFloorLossUsd);

  const tlhCandidates: TlhCandidate[] = [];

  for (const [t, pos] of sortedPosEntries) {
    if (pos.qty <= 1e-8 || pos.currentPrice <= 0) continue;

    // Virtual Sleeve FIFO Overlap Protection:
    // On Alpaca FIFO, never TLH-sell a ticker that also has external/manual shares in the
    // same brokerage account (could deplete older low-basis manual lots on Form 1099-B).
    if (cfg.lotAccountingMethod === "FIFO" && externalOverlapTickers?.has(t)) {
      continue;
    }

    const tLots = lotsByTicker.get(t) ?? [
      {
        ticker: t,
        acquiredAt: asOfIso,
        costBasisPerShare: pos.avgEntryPrice,
        remainingQty: pos.qty,
      },
    ];

    const harvest = computeHarvestableLots(
      tLots,
      pos.currentPrice,
      cfg.tlhMinLossPct,
      cfg.lotAccountingMethod
    );
    let harvestableQty = Math.min(harvest.harvestableQty, pos.qty);
    let harvestableLoss =
      harvest.harvestableQty > 0
        ? harvest.harvestableLossUsd * (harvestableQty / harvest.harvestableQty)
        : 0;
    if (harvestableQty <= 1e-8) continue;

    // Same-Day Round-Trip / PDT & GFV Guard: never sell a ticker bought earlier today
    if (cfg.blockSameDayRoundTrips && sameDayBought.has(t)) {
      const blockedNotional = roundTo(harvestableQty * pos.currentPrice, 2);
      if (blockedNotional >= cfg.minOrderNotional && harvestableLoss >= effectiveMinLossDollars) {
        blockedSameDayRoundTrips.push({
          order: {
            accountId,
            ticker: t,
            action: "SELL",
            notionalUsd: blockedNotional,
            estimatedQty: roundTo(harvestableQty, 6),
            refPrice: pos.currentPrice,
            isLossSale: true,
            estimatedRealizedGlUsd: -roundTo(harvestableLoss, 2),
            reason: "TLH harvest deferred by Same-Day Round-Trip / PDT Guard",
          },
          reason: `PDT / Same-Day Round-Trip Guard: ${t} was bought earlier today (${asOfIso}); selling same-day is blocked to prevent Pattern Day Trader (FINRA Rule 4210) and Good Faith Violations. Eligible next market day.`,
        });
      }
      continue;
    }

    // Check ironclad cross-account wash-sale lookback BEFORE harvesting
    const wsDec = washSaleGuard.canSellAtLoss(t, asOfIso);
    if (!wsDec.allowed) {
      const blockedNotional = roundTo(harvestableQty * pos.currentPrice, 2);
      if (blockedNotional >= cfg.minOrderNotional && harvestableLoss >= effectiveMinLossDollars) {
        preFilteredWashRejects.push({
          order: {
            accountId,
            ticker: t,
            action: "SELL",
            notionalUsd: blockedNotional,
            estimatedQty: roundTo(harvestableQty, 6),
            refPrice: pos.currentPrice,
            isLossSale: true,
            estimatedRealizedGlUsd: -roundTo(harvestableLoss, 2),
            reason: "TLH harvest blocked by 31d wash-sale lookback",
          },
          reason: wsDec.reason,
        });
      }
      continue;
    }

    // Scale-invariant tracking-error tranching & cumulative underweight guardrail
    const targetW = normTargets.get(t) ?? 0;
    let maxSellValueByTe: number;
    if (targetW === 0) {
      maxSellValueByTe = pos.marketValue;
    } else {
      const maxCumUnderweight = Math.max(cfg.maxSingleStockHarvestUnderweight, 0.5 * targetW);
      const minAllowedMv = Math.max(0, targetW - maxCumUnderweight) * totalEquity;
      const cumRoom = Math.max(0, pos.marketValue - minAllowedMv);
      const dailyCap = cfg.maxSingleStockHarvestUnderweight * totalEquity;
      maxSellValueByTe = Math.min(cumRoom, dailyCap);
    }

    let rawSellVal = harvestableQty * pos.currentPrice;
    if (rawSellVal > maxSellValueByTe) {
      const scale = rawSellVal > 0 ? maxSellValueByTe / rawSellVal : 0;
      harvestableQty *= scale;
      harvestableLoss *= scale;
      rawSellVal = maxSellValueByTe;
    }

    if (rawSellVal >= cfg.minOrderNotional && harvestableLoss >= effectiveMinLossDollars) {
      tlhCandidates.push({
        ticker: t,
        pos,
        rawSellVal,
        harvestableQty,
        harvestableLoss,
      });
    }
  }

  // Prioritize largest dollar tax-loss harvests first when applying optional daily TLH tranche cap
  tlhCandidates.sort(
    (a, b) => b.harvestableLoss - a.harvestableLoss || (a.ticker < b.ticker ? -1 : 1)
  );

  let remainingDailyTlhUsd =
    cfg.maxDailyTlhSellPct !== null && cfg.maxDailyTlhSellPct > 0
      ? cfg.maxDailyTlhSellPct * totalEquity
      : Number.POSITIVE_INFINITY;
  let deferredTlhCount = 0;

  for (const cand of tlhCandidates) {
    if (remainingDailyTlhUsd < cfg.minOrderNotional) {
      deferredTlhCount += 1;
      continue;
    }
    let sellVal = cand.rawSellVal;
    let lossVal = cand.harvestableLoss;
    let qtyVal = cand.harvestableQty;
    let wasTranched = false;

    if (sellVal > remainingDailyTlhUsd) {
      const scale = remainingDailyTlhUsd / sellVal;
      sellVal = remainingDailyTlhUsd;
      lossVal *= scale;
      qtyVal *= scale;
      wasTranched = true;
    }

    if (sellVal >= cfg.minOrderNotional && lossVal >= effectiveMinLossDollars) {
      const roundedNotional = roundTo(sellVal, 2);
      const effLossPct =
        qtyVal > 0 && cand.pos.currentPrice > 0
          ? lossVal / (qtyVal * cand.pos.currentPrice + lossVal)
          : 0;
      proposedSells.set(cand.ticker, {
        accountId,
        ticker: cand.ticker,
        action: "SELL",
        notionalUsd: roundedNotional,
        estimatedQty: roundTo(roundedNotional / cand.pos.currentPrice, 6),
        refPrice: cand.pos.currentPrice,
        isLossSale: true,
        estimatedRealizedGlUsd: -roundTo(lossVal, 2),
        reason: `${cfg.lotAccountingMethod} TLH harvest (-${(effLossPct * 100).toFixed(1)}% vs basis; ${wasTranched ? "daily-tranched" : "TE-capped"})`,
      });
      sellDollarsByTicker.set(cand.ticker, roundedNotional);
      harvestedLossTotal += lossVal;
      if (Number.isFinite(remainingDailyTlhUsd)) {
        remainingDailyTlhUsd = Math.max(0, remainingDailyTlhUsd - roundedNotional);
      }
      if (wasTranched) deferredTlhCount += 1;
    } else {
      deferredTlhCount += 1;
    }
  }

  const summaryReason =
    proposedSells.size > 0
      ? `${cfg.lotAccountingMethod} TLH triggered on ${proposedSells.size} underwater position(s) (est. loss $${harvestedLossTotal.toFixed(2)})` +
        (deferredTlhCount > 0 && cfg.maxDailyTlhSellPct
          ? `; capped at ${(cfg.maxDailyTlhSellPct * 100).toFixed(0)}%/day (${deferredTlhCount} deferred to next trading day)`
          : "")
      : null;

  return {
    proposedSells,
    sellDollarsByTicker,
    preFilteredWashRejects,
    blockedSameDayRoundTrips,
    harvestedLossTotal,
    summaryReason,
  };
}
