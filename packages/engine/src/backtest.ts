/**
 * Full-Year Historical Direct-Indexing Backtester & Independent IRS Section 1091 Auditor.
 * Supports both FIFO (Alpaca) and HIFO (IBKR) exact tax-lot depletion!
 */

import { planRebalanceAndTlh } from "./qpEngine";
import { depleteLotsForSale } from "./taxLots";
import type {
  Benchmark,
  EngineConfig,
  LotAccountingMethod,
  PortfolioPosition,
  TaxLot,
} from "./types";
import {
  canonicalGroup,
  diffDaysIso,
  MIN_SAFE_BUFFER_DAYS,
  toIsoDate,
  WashSaleGuard,
} from "./washSaleGuard";

export interface ExecutedFill {
  fillDate: string; // YYYY-MM-DD
  accountId: string;
  action: "BUY" | "SELL";
  ticker: string;
  qty: number;
  price: number;
  notional: number;
  /** Negative for loss sale, positive for gain sale, 0 for buy */
  realizedGl: number;
}

export interface WashSaleViolation {
  sellFill: ExecutedFill;
  offendingBuy: ExecutedFill;
  dayDiff: number;
  reason: string;
}

export interface PricePanel {
  /** Strictly ascending YYYY-MM-DD trading dates */
  dates: string[];
  /** Columnar prices: symbol -> array aligned with `dates` (null/NaN when missing) */
  prices: Record<string, Array<number | null>>;
}

export interface SimAccountSpec {
  accountId: string;
  initialCash: number;
  config: EngineConfig;
  targetWeights: Record<string, number>;
  /** Optional column name in PricePanel to compute benchmark correlation/TE against (defaults to config.benchmark) */
  benchmarkPriceColumn?: string;
}

export interface SimAccountResult {
  accountId: string;
  benchmark: Benchmark;
  lotAccountingMethod: LotAccountingMethod;
  initialEquity: number;
  finalEquity: number;
  totalReturnPct: number;
  benchmarkReturnPct: number;
  annualizedTrackingErrorPct: number;
  benchmarkCorrelation: number;
  totalHarvestedLossUsd: number;
  totalRealizedGainsUsd: number;
  totalTrades: number;
  tlhDays: number;
  rebalanceDays: number;
  minCashObserved: number;
  maxLotReconciliationErr: number;
}

export interface MultiAccountBacktestResult {
  startDate: string;
  endDate: string;
  tradingDays: number;
  accounts: Record<string, SimAccountResult>;
  allFills: ExecutedFill[];
  washSaleViolations: WashSaleViolation[];
}

/**
 * INDEPENDENT IRS Section 1091 Wash-Sale Auditor across ALL accounts.
 * Checks EVERY loss sale against EVERY buy in the same substantially-identical
 * security group across ALL accounts within [sellDate - 30d, sellDate + 30d].
 */
export function auditIrsWashSales(
  fills: ExecutedFill[],
  windowDays = 30
): WashSaleViolation[] {
  const buysByGroup = new Map<string, ExecutedFill[]>();
  for (const f of fills) {
    if (f.action === "BUY") {
      const grp = canonicalGroup(f.ticker);
      const list = buysByGroup.get(grp) ?? [];
      list.push(f);
      buysByGroup.set(grp, list);
    }
  }

  const violations: WashSaleViolation[] = [];
  for (const sell of fills) {
    if (sell.action !== "SELL" || sell.realizedGl >= -1e-6) continue;
    const grp = canonicalGroup(sell.ticker);
    const buys = buysByGroup.get(grp) ?? [];
    for (const buy of buys) {
      const diff = diffDaysIso(sell.fillDate, buy.fillDate);
      if (diff >= -windowDays && diff <= windowDays) {
        const direction = diff < 0 ? "BEFORE" : diff === 0 ? "SAME_DAY" : "AFTER";
        violations.push({
          sellFill: sell,
          offendingBuy: buy,
          dayDiff: diff,
          reason: `IRS Sec 1091 VIOLATION: Loss sale of ${sell.ticker} ($${sell.realizedGl.toFixed(2)}) in ${sell.accountId} on ${sell.fillDate} collided with BUY of ${buy.ticker} in ${buy.accountId} on ${buy.fillDate} (${Math.abs(diff)}d ${direction}).`,
        });
      }
    }
  }
  return violations;
}

function roundTo(val: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

function sampleStd(values: number[]): number {
  const n = values.length;
  if (n < 2) return 0;
  let mean = 0;
  for (const v of values) mean += v;
  mean /= n;
  let ss = 0;
  for (const v of values) {
    const d = v - mean;
    ss += d * d;
  }
  return Math.sqrt(ss / (n - 1));
}

function pearsonCorr(x: number[], y: number[]): number {
  const n = Math.min(x.length, y.length);
  if (n < 2) return 0;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += x[i];
    my += y[i];
  }
  mx /= n;
  my /= n;
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - mx;
    const dy = y[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const den = Math.sqrt(dx2 * dy2);
  return den > 0 ? num / den : 0;
}

export interface RunSimulationParams {
  panel: PricePanel;
  accountSpecs: SimAccountSpec[];
  startDate: string;
  endDate: string;
  lookbackCovDays?: number;
  washSaleBufferDays?: number;
}

/** Run a realistic day-by-day multi-account simulation with exact FIFO or HIFO tax lots. */
export function runHistoricalSimulation(
  params: RunSimulationParams
): MultiAccountBacktestResult {
  const { panel, accountSpecs } = params;
  const startIso = toIsoDate(params.startDate);
  const endIso = toIsoDate(params.endDate);
  const lookbackCovDays = params.lookbackCovDays ?? 120;
  const washSaleBufferDays = Math.max(
    MIN_SAFE_BUFFER_DAYS,
    params.washSaleBufferDays ?? MIN_SAFE_BUFFER_DAYS
  );

  const nDates = panel.dates.length;
  const dailyRets: Record<string, Float64Array> = {};
  for (const [sym, series] of Object.entries(panel.prices)) {
    const arr = new Float64Array(nDates);
    for (let t = 1; t < nDates; t++) {
      const prev = series[t - 1];
      const curr = series[t];
      if (prev !== null && curr !== null && Number.isFinite(prev) && Number.isFinite(curr) && prev > 0) {
        arr[t] = curr / prev - 1;
      } else {
        arr[t] = 0;
      }
    }
    dailyRets[sym.toUpperCase()] = arr;
  }

  const upperPrices: Record<string, Array<number | null>> = {};
  for (const [sym, series] of Object.entries(panel.prices)) {
    upperPrices[sym.toUpperCase()] = series;
  }

  const simIndices: number[] = [];
  for (let i = 0; i < nDates; i++) {
    const d = panel.dates[i];
    if (d >= startIso && d <= endIso) {
      simIndices.push(i);
    }
  }
  if (simIndices.length < 2) {
    throw new Error("Need at least 2 trading days in [startDate, endDate].");
  }

  const userGuard = new WashSaleGuard([], washSaleBufferDays);

  const cash: Record<string, number> = {};
  const lots: Record<string, Record<string, TaxLot[]>> = {};
  const dailyEquity: Record<string, Array<{ dateIdx: number; equity: number }>> = {};
  const minCash: Record<string, number> = {};
  const maxLotErr: Record<string, number> = {};
  const harvestedLosses: Record<string, number> = {};
  const realizedGains: Record<string, number> = {};
  const tradeCounts: Record<string, number> = {};
  const tlhDays: Record<string, number> = {};
  const rebalDays: Record<string, number> = {};
  const allFills: ExecutedFill[] = [];

  for (const spec of accountSpecs) {
    const aid = spec.accountId;
    cash[aid] = Number(spec.initialCash);
    lots[aid] = {};
    dailyEquity[aid] = [];
    minCash[aid] = Number(spec.initialCash);
    maxLotErr[aid] = 0;
    harvestedLosses[aid] = 0;
    realizedGains[aid] = 0;
    tradeCounts[aid] = 0;
    tlhDays[aid] = 0;
    rebalDays[aid] = 0;
  }

  for (let dayIdx = 0; dayIdx < simIndices.length; dayIdx++) {
    const loc = simIndices[dayIdx];
    const d = panel.dates[loc];

    for (const spec of accountSpecs) {
      const aid = spec.accountId;
      const lotMethod: LotAccountingMethod = spec.config.lotAccountingMethod ?? "FIFO";

      const validTargets: Record<string, number> = {};
      for (const [rawT, w] of Object.entries(spec.targetWeights)) {
        const t = rawT.toUpperCase();
        const px = upperPrices[t]?.[loc];
        if (px !== null && px !== undefined && Number.isFinite(px) && px > 0 && w > 0) {
          validTargets[t] = w;
        }
      }

      const positions: Record<string, PortfolioPosition> = {};
      const flatLots: TaxLot[] = [];
      for (const [t, tLots] of Object.entries(lots[aid])) {
        const openL = tLots.filter((L) => L.remainingQty > 1e-8);
        lots[aid][t] = openL;
        if (openL.length === 0) continue;

        const rawPx = upperPrices[t]?.[loc];
        const px =
          rawPx !== null && rawPx !== undefined && Number.isFinite(rawPx) && rawPx > 0
            ? rawPx
            : openL[0].costBasisPerShare;
        let totQty = 0;
        let totCost = 0;
        for (const L of openL) {
          totQty += L.remainingQty;
          totCost += L.remainingQty * L.costBasisPerShare;
        }
        const avgEntry = totQty > 0 ? totCost / totQty : px;
        positions[t] = {
          ticker: t,
          qty: totQty,
          marketValue: totQty * px,
          currentPrice: px,
          avgEntryPrice: avgEntry,
        };
        flatLots.push(...openL);
      }

      let posVal = 0;
      for (const p of Object.values(positions)) posVal += p.marketValue;
      const equity = cash[aid] + posVal;
      dailyEquity[aid].push({ dateIdx: loc, equity });

      const allT = Array.from(new Set([...Object.keys(validTargets), ...Object.keys(positions)])).sort();
      let retMat: number[][] | undefined;
      if (loc >= 40 && allT.every((t) => dailyRets[t] !== undefined)) {
        const winStart = Math.max(1, loc - lookbackCovDays);
        const rowsCount = loc - winStart;
        if (rowsCount >= 30) {
          retMat = new Array<number[]>(rowsCount);
          for (let r = 0; r < rowsCount; r++) {
            const tIdx = winStart + r;
            const row = new Array<number>(allT.length);
            for (let c = 0; c < allT.length; c++) {
              row[c] = dailyRets[allT[c]][tIdx];
            }
            retMat[r] = row;
          }
        }
      }

      const plan = planRebalanceAndTlh({
        accountId: aid,
        positions,
        cash: cash[aid],
        targetWeights: validTargets,
        taxLots: flatLots,
        washSaleGuard: userGuard,
        config: spec.config,
        asOfDate: d,
        forceRebalance: dayIdx === 0,
        returnsMatrix: retMat,
      });

      if (!plan.shouldExecute) continue;

      const sells = plan.orders.filter((o) => o.action === "SELL");
      const buys = plan.orders.filter((o) => o.action === "BUY");
      let dayHadTlh = false;

      // Execute SELLS first using the account's EXACT broker lot depletion method (FIFO or HIFO!)
      for (const o of sells) {
        const t = o.ticker.toUpperCase();
        const px = upperPrices[t]?.[loc];
        if (!px || !Number.isFinite(px) || px <= 0) continue;

        const tLots = lots[aid][t] ?? [];
        const availQty = tLots.reduce((acc, L) => acc + L.remainingQty, 0);
        const reqQty = Math.min(o.notionalUsd / px, availQty);
        if (reqQty * px < 0.5) continue;

        const depleted = depleteLotsForSale(tLots, reqQty, px, lotMethod);
        lots[aid][t] = depleted.remainingLots;

        const proceeds = depleted.soldQty * px;
        cash[aid] += proceeds;
        tradeCounts[aid] += 1;

        if (depleted.realizedGl < 0) {
          harvestedLosses[aid] += Math.abs(depleted.realizedGl);
          dayHadTlh = true;
          userGuard.addLossSale(t, d, aid, Math.abs(depleted.realizedGl));
        } else {
          realizedGains[aid] += depleted.realizedGl;
        }

        allFills.push({
          fillDate: d,
          accountId: aid,
          action: "SELL",
          ticker: t,
          qty: depleted.soldQty,
          price: px,
          notional: proceeds,
          realizedGl: depleted.realizedGl,
        });
      }

      const plannedBuyTotal = buys.reduce((acc, o) => acc + o.notionalUsd, 0);
      const availBuyCash = Math.max(0, cash[aid]);
      const buyScale =
        plannedBuyTotal > 0 ? Math.min(1, availBuyCash / plannedBuyTotal) : 0;

      for (const o of buys) {
        const t = o.ticker.toUpperCase();
        const px = upperPrices[t]?.[loc];
        if (!px || !Number.isFinite(px) || px <= 0) continue;
        const notional = o.notionalUsd * buyScale;
        if (notional < 1.0) continue;
        const qty = notional / px;
        cash[aid] -= notional;
        const arr = lots[aid][t] ?? [];
        arr.push({
          ticker: t,
          acquiredAt: d,
          costBasisPerShare: px,
          remainingQty: qty,
        });
        lots[aid][t] = arr;
        userGuard.addPurchase(t, d, aid);
        tradeCounts[aid] += 1;
        allFills.push({
          fillDate: d,
          accountId: aid,
          action: "BUY",
          ticker: t,
          qty,
          price: px,
          notional,
          realizedGl: 0,
        });
      }

      if (dayHadTlh) tlhDays[aid] += 1;
      else rebalDays[aid] += 1;

      minCash[aid] = Math.min(minCash[aid], cash[aid]);
      for (const tLots of Object.values(lots[aid])) {
        for (const L of tLots) {
          if (L.remainingQty < -1e-9) {
            maxLotErr[aid] = Math.max(maxLotErr[aid], Math.abs(L.remainingQty));
          }
        }
      }
    }
  }

  const acctResults: Record<string, SimAccountResult> = {};
  for (const spec of accountSpecs) {
    const aid = spec.accountId;
    const bench = spec.config.benchmark;
    const benchCol = (spec.benchmarkPriceColumn || bench).toUpperCase();
    const series = dailyEquity[aid];
    const pRets: number[] = [];
    const bRets: number[] = [];
    const benchSeries = dailyRets[benchCol];

    for (let i = 1; i < series.length; i++) {
      const prevEq = series[i - 1].equity;
      const currEq = series[i].equity;
      if (prevEq > 0 && benchSeries) {
        pRets.push(currEq / prevEq - 1);
        bRets.push(benchSeries[series[i].dateIdx]);
      }
    }

    const activeRets = pRets.map((r, i) => r - bRets[i]);
    const teAnn = pRets.length > 5 ? sampleStd(activeRets) * Math.sqrt(252) : 0;
    const corr = pRets.length > 5 ? pearsonCorr(pRets, bRets) : 0;
    const benchCum = bRets.reduce((prod, r) => prod * (1 + r), 1) - 1;
    const finalEq = series[series.length - 1].equity;
    const portCum = finalEq / spec.initialCash - 1;

    acctResults[aid] = {
      accountId: aid,
      benchmark: bench,
      lotAccountingMethod: spec.config.lotAccountingMethod ?? "FIFO",
      initialEquity: spec.initialCash,
      finalEquity: roundTo(finalEq, 2),
      totalReturnPct: roundTo(portCum, 6),
      benchmarkReturnPct: roundTo(benchCum, 6),
      annualizedTrackingErrorPct: roundTo(teAnn, 6),
      benchmarkCorrelation: roundTo(corr, 6),
      totalHarvestedLossUsd: roundTo(harvestedLosses[aid], 2),
      totalRealizedGainsUsd: roundTo(realizedGains[aid], 2),
      totalTrades: tradeCounts[aid],
      tlhDays: tlhDays[aid],
      rebalanceDays: rebalDays[aid],
      minCashObserved: roundTo(minCash[aid], 4),
      maxLotReconciliationErr: maxLotErr[aid],
    };
  }

  const violations = auditIrsWashSales(allFills, 30);

  return {
    startDate: panel.dates[simIndices[0]],
    endDate: panel.dates[simIndices[simIndices.length - 1]],
    tradingDays: simIndices.length,
    accounts: acctResults,
    allFills,
    washSaleViolations: violations,
  };
}
