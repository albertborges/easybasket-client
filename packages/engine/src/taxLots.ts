/**
 * Broker-Aligned Tax-Lot Ledger, Reconstruction, Reconciliation & FIFO/HIFO Depletion.
 *
 * Critical brokerage accuracy:
 *   - Alpaca Retail Trading API reports sells on Form 1099-B using FIFO (First-In, First-Out).
 *     If a user owns an old low-basis lot (gain) AND a newer high-basis lot (loss), selling
 *     under FIFO realizes the OLD GAIN, not the new loss!
 *   - Interactive Brokers (IBKR) supports setting the global Tax Optimizer default to
 *     "Highest Cost" (HIFO), allowing highest-cost underwater lots to be harvested first.
 *
 * This module ensures EasyBasket's TLH planner, drift trims, local vault, and RDS ledger
 * match the exact lot depletion rules of the underlying brokerage.
 */

import type { LotAccountingMethod, PortfolioPosition, TaxLot } from "./types";
import { addDaysIso, toIsoDate } from "./washSaleGuard";

export interface FillForLotLedger {
  ticker: string;
  side: "buy" | "sell";
  qty: number;
  price: number;
  /** ISO date or timestamp */
  filledAt: string;
  orderId?: string;
}

export interface LotDepletionResult {
  realizedGl: number;
  anyLotLoss: boolean;
  anyLotGain: boolean;
  soldQty: number;
  remainingLots: TaxLot[];
}

export interface HarvestableLotsResult {
  harvestableQty: number;
  harvestableLossUsd: number;
  /** Number of lots eligible under the chosen method */
  eligibleLotCount: number;
  /** True if newer underwater lots exist but were blocked by an older appreciated FIFO lot */
  blockedByOlderFifoGainLot: boolean;
}

/** Sort a ticker's open lots in exact sale depletion order for FIFO or HIFO. */
export function sortLotsForMethod(
  lots: TaxLot[],
  method: LotAccountingMethod
): TaxLot[] {
  const copy = lots.filter((l) => l.remainingQty > 1e-8).map((l) => ({ ...l }));
  if (method === "HIFO") {
    return copy.sort((a, b) => {
      if (b.costBasisPerShare !== a.costBasisPerShare) {
        return b.costBasisPerShare - a.costBasisPerShare;
      }
      return a.acquiredAt < b.acquiredAt ? -1 : a.acquiredAt > b.acquiredAt ? 1 : 0;
    });
  }
  // FIFO: oldest acquiredAt first
  return copy.sort((a, b) => {
    if (a.acquiredAt !== b.acquiredAt) {
      return a.acquiredAt < b.acquiredAt ? -1 : 1;
    }
    return (a.lotId ?? 0) - (b.lotId ?? 0);
  });
}

/** Deplete open lots for a sell quantity under FIFO or HIFO and compute exact realized G/L. */
export function depleteLotsForSale(
  lots: TaxLot[],
  sellQty: number,
  salePrice: number,
  method: LotAccountingMethod
): LotDepletionResult {
  const ordered = sortLotsForMethod(lots, method);
  let rem = Math.max(0, sellQty);
  let realizedGl = 0;
  let anyLotLoss = false;
  let anyLotGain = false;
  let soldQty = 0;
  const remainingLots: TaxLot[] = [];

  for (const lot of ordered) {
    if (rem <= 1e-10) {
      remainingLots.push(lot);
      continue;
    }
    const take = Math.min(lot.remainingQty, rem);
    const lotGl = (salePrice - lot.costBasisPerShare) * take;
    realizedGl += lotGl;
    soldQty += take;
    if (lotGl < -1e-6) {
      anyLotLoss = true;
    } else if (lotGl > 1e-6) {
      anyLotGain = true;
    }
    const left = lot.remainingQty - take;
    rem -= take;
    if (left > 1e-8) {
      remainingLots.push({ ...lot, remainingQty: left });
    }
  }

  return { realizedGl, anyLotLoss, anyLotGain, soldQty, remainingLots };
}

/**
 * Determine how many shares of a ticker can safely be harvested for TLH under FIFO vs HIFO.
 *
 * - HIFO: harvests every lot down >= `minLossPct` starting with highest cost basis.
 * - FIFO: walks strictly from the OLDEST lot forward and ONLY harvests a contiguous
 *   prefix of oldest lots that are EACH underwater by >= `minLossPct`. If the oldest
 *   lot is at a gain (or below `minLossPct`), FIFO harvesting stops immediately so the
 *   broker never inadvertently realizes an older capital gain!
 */
export function computeHarvestableLots(
  tLots: TaxLot[],
  currentPrice: number,
  minLossPct: number,
  method: LotAccountingMethod
): HarvestableLotsResult {
  const ordered = sortLotsForMethod(tLots, method);
  let harvestableQty = 0;
  let harvestableLossUsd = 0;
  let eligibleLotCount = 0;
  let blockedByOlderFifoGainLot = false;

  if (method === "HIFO") {
    for (const lot of ordered) {
      if (lot.costBasisPerShare <= 0) continue;
      const lossPerShare = lot.costBasisPerShare - currentPrice;
      const lossPct = lossPerShare / lot.costBasisPerShare;
      if (lossPct >= minLossPct) {
        harvestableQty += lot.remainingQty;
        harvestableLossUsd += lossPerShare * lot.remainingQty;
        eligibleLotCount += 1;
      }
    }
    return {
      harvestableQty,
      harvestableLossUsd,
      eligibleLotCount,
      blockedByOlderFifoGainLot: false,
    };
  }

  // FIFO: must sell oldest lots first!
  let stopped = false;
  for (const lot of ordered) {
    if (lot.costBasisPerShare <= 0) continue;
    const lossPerShare = lot.costBasisPerShare - currentPrice;
    const lossPct = lossPerShare / lot.costBasisPerShare;
    if (!stopped && lossPct >= minLossPct) {
      harvestableQty += lot.remainingQty;
      harvestableLossUsd += lossPerShare * lot.remainingQty;
      eligibleLotCount += 1;
    } else {
      if (!stopped) {
        stopped = true;
      } else if (lossPct >= minLossPct) {
        // Newer lot IS underwater, but older FIFO lot blocks harvesting it safely
        blockedByOlderFifoGainLot = true;
      }
    }
  }

  return {
    harvestableQty,
    harvestableLossUsd,
    eligibleLotCount,
    blockedByOlderFifoGainLot,
  };
}

/**
 * Reconstruct exact open tax lots by replaying historical broker BUY/SELL fills in
 * chronological order using the account's lot accounting method (FIFO or HIFO).
 */
export function reconstructTaxLotsFromFills(
  fills: FillForLotLedger[],
  method: LotAccountingMethod = "FIFO"
): TaxLot[] {
  const sorted = [...fills]
    .filter((f) => f.ticker && f.qty > 1e-8 && f.price > 0 && f.filledAt)
    .sort((a, b) => (a.filledAt < b.filledAt ? -1 : a.filledAt > b.filledAt ? 1 : 0));

  const lotsByTicker = new Map<string, TaxLot[]>();

  for (const fill of sorted) {
    const ticker = fill.ticker.trim().toUpperCase();
    const dt = toIsoDate(fill.filledAt);
    const list = lotsByTicker.get(ticker) ?? [];

    if (fill.side === "buy") {
      list.push({
        ticker,
        acquiredAt: dt,
        costBasisPerShare: fill.price,
        remainingQty: fill.qty,
        originalQty: fill.qty,
        source: "EXTERNAL_SYNC",
        orderId: fill.orderId,
      });
      lotsByTicker.set(ticker, list);
    } else if (fill.side === "sell") {
      const depleted = depleteLotsForSale(list, fill.qty, fill.price, method);
      lotsByTicker.set(ticker, depleted.remainingLots);
    }
  }

  const out: TaxLot[] = [];
  for (const list of lotsByTicker.values()) {
    for (const lot of list) {
      if (lot.remainingQty > 1e-8) out.push(lot);
    }
  }
  return out;
}

/**
 * Reconcile a reconstructed or stored tax-lot ledger against live broker positions.
 *
 * - Drops tickers no longer held.
 * - If broker holds MORE shares than tracked lots (e.g., shares bought prior to fill
 *   history window), inserts a synthetic baseline opening lot dated BEFORE the earliest
 *   tracked lot so FIFO accurately treats pre-existing shares as oldest!
 * - If broker holds FEWER shares than tracked lots (e.g., missed external sell), trims
 *   the excess using `method` so open lot qty matches broker position qty cleanly.
 */
export function reconcileTaxLotsWithPositions(
  lots: TaxLot[],
  positions: PortfolioPosition[],
  asOfDate: string,
  method: LotAccountingMethod = "FIFO"
): TaxLot[] {
  const posMap = new Map<string, PortfolioPosition>();
  for (const p of positions) {
    if (p.qty > 1e-8) {
      posMap.set(p.ticker.trim().toUpperCase(), p);
    }
  }

  const byTicker = new Map<string, TaxLot[]>();
  for (const lot of lots) {
    const t = lot.ticker.trim().toUpperCase();
    if (!posMap.has(t) || lot.remainingQty <= 1e-8) continue;
    const arr = byTicker.get(t) ?? [];
    arr.push({ ...lot, ticker: t });
    byTicker.set(t, arr);
  }

  const reconciled: TaxLot[] = [];
  const asOfIso = toIsoDate(asOfDate);

  for (const [ticker, pos] of posMap.entries()) {
    let tLots = byTicker.get(ticker) ?? [];

    // Self-heal legacy/unpriced placeholder $100.00 lots (created when a new-ticker market BUY
    // was logged before the broker returned `filled_avg_price`, including any residual synthetic
    // INITIAL lot created alongside it): replace with authoritative broker `avgEntryPrice` & `qty`
    // while preserving the original non-synthetic `acquiredAt` date for FIFO.
    const hasPoisonedPlaceholder =
      tLots.length > 0 &&
      pos.avgEntryPrice > 0 &&
      Math.abs(pos.avgEntryPrice - 100) / pos.avgEntryPrice > 0.03 &&
      tLots.some(
        (l) =>
          Math.abs(l.costBasisPerShare - 100) < 1e-6 &&
          l.source !== "EXTERNAL_SYNC"
      ) &&
      tLots.every(
        (l) =>
          (Math.abs(l.costBasisPerShare - 100) < 1e-6 && l.source !== "EXTERNAL_SYNC") ||
          l.source === "INITIAL"
      );

    if (hasPoisonedPlaceholder) {
      const nonInitial = tLots.filter((l) => l.source !== "INITIAL");
      const dateSource = nonInitial.length > 0 ? nonInitial : tLots;
      const earliestAcquired = dateSource.reduce(
        (minDt, l) => (l.acquiredAt < minDt ? l.acquiredAt : minDt),
        dateSource[0].acquiredAt
      );
      tLots = [
        {
          ticker,
          acquiredAt: earliestAcquired,
          costBasisPerShare: pos.avgEntryPrice,
          remainingQty: pos.qty,
          originalQty: pos.qty,
          source: dateSource[0].source ?? "REBALANCE",
          orderId: dateSource[0].orderId,
        },
      ];
    }

    const trackedQty = tLots.reduce((acc, l) => acc + l.remainingQty, 0);
    const diff = pos.qty - trackedQty;

    if (diff > 1e-6) {
      // Broker holds additional pre-existing shares not in fill history -> insert older baseline lot
      const trackedCost = tLots.reduce(
        (acc, l) => acc + l.remainingQty * l.costBasisPerShare,
        0
      );
      const totalBrokerCost = pos.qty * pos.avgEntryPrice;
      const residualBasis = (totalBrokerCost - trackedCost) / diff;
      const basis =
        Number.isFinite(residualBasis) && residualBasis > 0
          ? residualBasis
          : pos.avgEntryPrice > 0
            ? pos.avgEntryPrice
            : pos.currentPrice;

      // Place baseline lot chronologically BEFORE any known tracked lot (safe for FIFO!)
      let baselineDate = addDaysIso(asOfIso, -365);
      for (const l of tLots) {
        if (l.acquiredAt <= baselineDate) {
          baselineDate = addDaysIso(l.acquiredAt, -1);
        }
      }

      tLots = [
        {
          ticker,
          acquiredAt: baselineDate,
          costBasisPerShare: basis,
          remainingQty: diff,
          originalQty: diff,
          source: "INITIAL",
        },
        ...tLots,
      ];
    } else if (diff < -1e-6) {
      // Broker holds fewer shares than ledger -> trim excess via method
      const depleted = depleteLotsForSale(
        tLots,
        Math.abs(diff),
        pos.currentPrice,
        method
      );
      tLots = depleted.remainingLots;
    }

    reconciled.push(...sortLotsForMethod(tLots, method));
  }

  return reconciled;
}
