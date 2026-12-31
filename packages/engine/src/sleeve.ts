/**
 * Virtual Sub-Account ("EasyBasket Sleeve") Ledger & Order-Tagging Utilities.
 *
 * Enables dedicating a fixed dollar budget inside an existing brokerage account
 * (especially Alpaca retail accounts, which are limited to 1 individual live account)
 * while leaving all outside/manual holdings and cash 100% untouched.
 *
 * Architecture:
 *   - Every sleeve order is tagged with `client_order_id = eb_s_<tag>_<event>_<b|s>_<TICKER>`
 *     (<= 40 chars, well within Alpaca's 48-char limit).
 *   - Sleeve holdings come strictly from sleeve tax lots clamped to live broker quantities;
 *     external manual shares are NEVER pulled into the sleeve or trimmed.
 *   - Overlapping tickers (held both in the sleeve AND externally) are flagged so Alpaca FIFO
 *     never accidentally sells older low-basis manual shares during TLH or drift trims.
 */

import { roundTo } from "./drift";
import { depleteLotsForSale, reconstructTaxLotsFromFills, type FillForLotLedger } from "./taxLots";
import type {
  AccountScopeMode,
  LotAccountingMethod,
  PortfolioPosition,
  SleeveConfig,
  SleevePortfolioView,
  TaxLot,
} from "./types";

export interface ClosedBrokerOrderLike {
  id: string;
  client_order_id?: string | null;
  symbol: string;
  side: string;
  status?: string;
  filled_qty?: string | number;
  filled_avg_price?: string | number | null;
  filled_at?: string | null;
  submitted_at?: string | null;
}

/** Derive a deterministic, URL/order-ID safe short sleeve tag (4–12 lowercase alphanumerics). */
export function deriveSleeveTag(accountId: string, customTag?: string | null): string {
  const cleaned = (customTag || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 12);
  if (cleaned.length >= 4) return cleaned;
  const fallback = accountId.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8);
  return fallback.length >= 4 ? fallback : "slv1";
}

/**
 * Format an Alpaca / IBKR `client_order_id` (`<= 44` chars).
 * Virtual sleeves use prefix `eb_s_<tag>_` so sleeve fills are unambiguously identifiable
 * in Alpaca order history even across devices.
 */
export function formatOrderClientId(params: {
  eventId: string;
  side: "buy" | "sell";
  ticker: string;
  sleeveMode?: AccountScopeMode;
  sleeveTag?: string | null;
  accountId?: string;
}): string {
  const evShort = params.eventId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toLowerCase() || "ev";
  const sym = params.ticker.trim().toUpperCase().replace(/[^A-Z0-9.-]/g, "").slice(0, 10);
  if (params.sleeveMode === "VIRTUAL_SLEEVE") {
    const tag = deriveSleeveTag(params.accountId || evShort, params.sleeveTag);
    const sideChar = params.side === "sell" ? "s" : "b";
    return `eb_s_${tag}_${evShort}_${sideChar}_${sym}`.slice(0, 44);
  }
  return `eb-${evShort}-${params.side}-${sym}`.slice(0, 44);
}

/** Extract the sleeve tag from a tagged `client_order_id` (`eb_s_<tag>_...`), or null if untagged. */
export function parseSleeveTagFromClientOrderId(clientOrderId?: string | null): string | null {
  if (!clientOrderId) return null;
  const m = /^eb_s_([a-z0-9]+)_/i.exec(clientOrderId.trim());
  return m ? m[1].toLowerCase() : null;
}

/**
 * Reconstruct sleeve tax lots strictly from filled broker orders matching `sleeveTag`.
 * Untagged manual orders in the same brokerage account are completely ignored.
 */
export function reconstructSleeveLotsFromOrders(
  closedOrders: ClosedBrokerOrderLike[],
  sleeveTag: string,
  method: LotAccountingMethod = "FIFO"
): TaxLot[] {
  const targetTag = sleeveTag.toLowerCase();
  const fills: FillForLotLedger[] = [];
  for (const o of closedOrders) {
    if (parseSleeveTagFromClientOrderId(o.client_order_id) !== targetTag) continue;
    const status = String(o.status || "filled").toLowerCase();
    if (status !== "filled" && status !== "partially_filled") continue;
    const side = String(o.side || "").toLowerCase();
    const qty = Number(o.filled_qty || 0);
    const price = Number(o.filled_avg_price || 0);
    const filledAt = o.filled_at || o.submitted_at || "";
    if ((side === "buy" || side === "sell") && qty > 1e-8 && price > 0 && o.symbol && filledAt) {
      fills.push({
        ticker: o.symbol.trim().toUpperCase(),
        side,
        qty,
        price,
        filledAt,
        orderId: o.id,
      });
    }
  }
  return reconstructTaxLotsFromFills(fills, method);
}

/**
 * Reconcile sleeve tax lots against live broker positions WITHOUT ever pulling external manual
 * shares into the sleeve. Only clamps downward if live broker quantity dropped below sleeve lots
 * (e.g., if the user manually liquidated shares outside EasyBasket).
 */
export function reconcileSleeveLotsWithLivePositions(
  sleeveLots: TaxLot[],
  livePositions: PortfolioPosition[],
  method: LotAccountingMethod = "FIFO"
): TaxLot[] {
  const liveQtyByTicker = new Map<string, number>();
  const livePxByTicker = new Map<string, number>();
  for (const p of livePositions) {
    const t = p.ticker.trim().toUpperCase();
    if (p.qty > 1e-8) {
      liveQtyByTicker.set(t, p.qty);
      livePxByTicker.set(t, p.currentPrice);
    }
  }

  const byTicker = new Map<string, TaxLot[]>();
  for (const lot of sleeveLots) {
    if (lot.remainingQty <= 1e-8) continue;
    const t = lot.ticker.trim().toUpperCase();
    if (!liveQtyByTicker.has(t)) continue;
    const arr = byTicker.get(t) ?? [];
    arr.push({ ...lot, ticker: t });
    byTicker.set(t, arr);
  }

  const result: TaxLot[] = [];
  for (const [ticker, lots] of byTicker.entries()) {
    const liveQty = liveQtyByTicker.get(ticker) ?? 0;
    const livePx = livePxByTicker.get(ticker) ?? 0;
    const trackedQty = lots.reduce((sum, l) => sum + l.remainingQty, 0);
    if (trackedQty > liveQty + 1e-6) {
      const depleted = depleteLotsForSale(lots, trackedQty - liveQty, livePx, method);
      result.push(...depleted.remainingLots);
    } else {
      result.push(...lots);
    }
  }
  return result;
}

/**
 * Build an isolated sleeve view of positions, tax lots, and cash from whole-account broker data.
 * Guarantees:
 *   1. External/manual stocks never appear in `positions` and are never trimmed.
 *   2. Sleeve cash is clamped to `[0, min(sleeveCashBalance, liveBrokerCash)]`.
 *   3. Overlapping tickers (held both in sleeve and externally) are surfaced explicitly.
 */
export function buildSleevePortfolioView(params: {
  accountId: string;
  livePositions: PortfolioPosition[];
  liveCashUsd: number;
  sleeveLots: TaxLot[];
  sleeveConfig: SleeveConfig;
  lotMethod: LotAccountingMethod;
}): SleevePortfolioView {
  const tag = deriveSleeveTag(params.accountId, params.sleeveConfig.sleeveTag);

  if (params.sleeveConfig.mode !== "VIRTUAL_SLEEVE") {
    const equity =
      Math.max(0, params.liveCashUsd) +
      params.livePositions.reduce((s, p) => s + Math.max(0, p.marketValue), 0);
    return {
      mode: "FULL_ACCOUNT",
      sleeveTag: tag,
      positions: params.livePositions,
      taxLots: params.sleeveLots,
      cashUsd: Math.max(0, params.liveCashUsd),
      sleeveEquityUsd: roundTo(equity, 2),
      untouchedExternalValueUsd: 0,
      untouchedExternalTickers: [],
      overlappingExternalTickers: [],
    };
  }

  const liveByTicker = new Map<string, PortfolioPosition>();
  for (const p of params.livePositions) {
    if (p.qty > 1e-8) {
      liveByTicker.set(p.ticker.trim().toUpperCase(), {
        ...p,
        ticker: p.ticker.trim().toUpperCase(),
      });
    }
  }

  const clampedLots = reconcileSleeveLotsWithLivePositions(
    params.sleeveLots,
    Array.from(liveByTicker.values()),
    params.lotMethod
  );

  const sleeveLotsByTicker = new Map<string, TaxLot[]>();
  for (const l of clampedLots) {
    const arr = sleeveLotsByTicker.get(l.ticker) ?? [];
    arr.push(l);
    sleeveLotsByTicker.set(l.ticker, arr);
  }

  const sleevePositions: PortfolioPosition[] = [];
  const untouchedExternalTickers: string[] = [];
  const overlappingExternalTickers: string[] = [];
  let sleeveHoldingsMv = 0;
  let untouchedExternalValueUsd = 0;

  for (const [ticker, livePos] of liveByTicker.entries()) {
    const sLots = sleeveLotsByTicker.get(ticker) ?? [];
    const sleeveQty = sLots.reduce((sum, l) => sum + l.remainingQty, 0);
    const externalQty = Math.max(0, livePos.qty - sleeveQty);

    if (externalQty > 1e-5) {
      untouchedExternalValueUsd += externalQty * livePos.currentPrice;
      untouchedExternalTickers.push(ticker);
      if (sleeveQty > 1e-5) {
        overlappingExternalTickers.push(ticker);
      }
    }

    if (sleeveQty > 1e-6) {
      const totalBasis = sLots.reduce((sum, l) => sum + l.remainingQty * l.costBasisPerShare, 0);
      const avgBasis = totalBasis / sleeveQty;
      const mv = sleeveQty * livePos.currentPrice;
      const pl = mv - totalBasis;
      const plPct = totalBasis > 0 ? pl / totalBasis : 0;
      sleeveHoldingsMv += mv;
      sleevePositions.push({
        ticker,
        qty: roundTo(sleeveQty, 6),
        marketValue: roundTo(mv, 2),
        currentPrice: livePos.currentPrice,
        avgEntryPrice: roundTo(avgBasis, 4),
        unrealizedPl: roundTo(pl, 2),
        unrealizedPlPct: roundTo(plPct, 6),
      });
    }
  }

  const rawBudget = Math.max(0, Number(params.sleeveConfig.cashBudgetUsd ?? 0));
  const rawBalance =
    params.sleeveConfig.cashBalanceUsd !== undefined && params.sleeveConfig.cashBalanceUsd !== null
      ? Math.max(0, Number(params.sleeveConfig.cashBalanceUsd))
      : rawBudget;
  const effectiveCash = roundTo(Math.max(0, Math.min(rawBalance, Math.max(0, params.liveCashUsd))), 2);

  return {
    mode: "VIRTUAL_SLEEVE",
    sleeveTag: tag,
    positions: sleevePositions.sort((a, b) => (a.ticker < b.ticker ? -1 : 1)),
    taxLots: clampedLots,
    cashUsd: effectiveCash,
    sleeveEquityUsd: roundTo(sleeveHoldingsMv + effectiveCash, 2),
    untouchedExternalValueUsd: roundTo(untouchedExternalValueUsd, 2),
    untouchedExternalTickers: untouchedExternalTickers.sort(),
    overlappingExternalTickers: overlappingExternalTickers.sort(),
  };
}

/** Update remaining uninvested sleeve cash after executing sleeve buys and sells. */
export function applySleeveTradesToCashBalance(
  prevCashBalanceUsd: number,
  totalBoughtUsd: number,
  totalSoldUsd: number
): number {
  return Math.max(0, roundTo(prevCashBalanceUsd + totalSoldUsd - totalBoughtUsd, 2));
}

/** Adjust sleeve cash balance proportionally when the user increases or reduces their sleeve budget. */
export function adjustSleeveBudget(
  prevBudgetUsd: number,
  prevCashBalanceUsd: number,
  nextBudgetUsd: number
): { cashBudgetUsd: number; cashBalanceUsd: number } {
  const cleanNext = Math.max(0, roundTo(nextBudgetUsd, 2));
  const delta = cleanNext - Math.max(0, prevBudgetUsd);
  return {
    cashBudgetUsd: cleanNext,
    cashBalanceUsd: Math.max(0, roundTo(prevCashBalanceUsd + delta, 2)),
  };
}
