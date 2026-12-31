/**
 * Portfolio Drift Analytics, Engine Configuration Resolution & Lot-Level Gain/Loss Helpers.
 */

import { buildShrunkCovariance } from "./covariance";
import { depleteLotsForSale } from "./taxLots";
import {
  ALLOWED_BENCHMARKS,
  defaultCommissionPerOrderForBroker,
  defaultMinOrderNotionalForBroker,
  type Benchmark,
  type BrokerType,
  type ConstituentDriftRow,
  type DriftMetrics,
  type EngineConfig,
  type IndexConstituent,
  type LotAccountingMethod,
  type PortfolioPosition,
  type ResolvedEngineConfig,
  type TaxLot,
} from "./types";
import { toIsoDate, type WashSaleGuard } from "./washSaleGuard";

export function validateBenchmark(benchmark: string): Benchmark {
  const b = (benchmark || "").trim().toUpperCase();
  if (b !== "US500" && b !== "US100") {
    throw new Error(
      `Unsupported benchmark '${benchmark}'. EasyBasket currently only supports: ${ALLOWED_BENCHMARKS.join(", ")}.`
    );
  }
  return b;
}

export function resolveEngineConfig(config: EngineConfig): ResolvedEngineConfig {
  const tlhEnabled = config.tlhEnabled ?? true;
  const brokerType: BrokerType = config.brokerType === "IBKR" ? "IBKR" : "ALPACA";
  const commissionPerOrderUsd =
    config.commissionPerOrderUsd !== undefined
      ? Math.max(0, config.commissionPerOrderUsd)
      : defaultCommissionPerOrderForBroker(brokerType);
  const minOrderNotional =
    config.minOrderNotional !== undefined
      ? Math.max(1, config.minOrderNotional)
      : defaultMinOrderNotionalForBroker(brokerType);
  return {
    benchmark: validateBenchmark(config.benchmark),
    brokerType,
    lotAccountingMethod: config.lotAccountingMethod ?? "FIFO",
    commissionPerOrderUsd,
    driftThresholdPct: config.driftThresholdPct ?? 0.025,
    tlhEnabled,
    avoidTaxableGains: config.avoidTaxableGains ?? tlhEnabled,
    blockSameDayRoundTrips: config.blockSameDayRoundTrips ?? true,
    tlhMinLossPct: config.tlhMinLossPct ?? 0.02,
    tlhMinLossDollars: config.tlhMinLossDollars ?? 10.0,
    tlhTaxRate: config.tlhTaxRate ?? 0.35,
    maxSingleStockHarvestUnderweight: config.maxSingleStockHarvestUnderweight ?? 0.035,
    maxDailyTlhSellPct:
      config.maxDailyTlhSellPct !== undefined && config.maxDailyTlhSellPct !== null
        ? Math.max(0, config.maxDailyTlhSellPct)
        : null,
    minOrderNotional,
    cashReservePct: config.cashReservePct ?? 0.002,
    turnoverPenaltyGamma: config.turnoverPenaltyGamma ?? 0.0005,
    shrinkageDelta: config.shrinkageDelta ?? 0.25,
  };
}

export function roundTo(val: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

/**
 * Ironclad lot-level check: True if ANY open lot (or avgEntryPrice) could realize a loss
 * after a 0.5% intraday slippage cushion. Prevents avg-basis vs FIFO/HIFO wash-sale leaks.
 */
export function hasAnyUnderwaterLot(
  currentPrice: number,
  tLots: TaxLot[],
  avgEntryPrice: number,
  slippageCushion = 0.005
): boolean {
  const threshold = currentPrice * (1.0 - slippageCushion);
  if (avgEntryPrice >= threshold) {
    return true;
  }
  return tLots.some((L) => L.remainingQty > 1e-8 && L.costBasisPerShare >= threshold);
}

/** Compute realized G/L and whether ANY sold lot is at a loss or gain under FIFO or HIFO. */
export function estimateSaleGl(
  sellQty: number,
  currentPrice: number,
  tLots: TaxLot[],
  avgEntryPrice: number,
  method: LotAccountingMethod = "FIFO"
): { totalGl: number; anyLotLoss: boolean; anyLotGain: boolean } {
  if (tLots.length === 0) {
    const gl = (currentPrice - avgEntryPrice) * sellQty;
    return { totalGl: gl, anyLotLoss: gl < -1e-6, anyLotGain: gl > 1e-6 };
  }
  const depleted = depleteLotsForSale(tLots, sellQty, currentPrice, method);
  return {
    totalGl: depleted.realizedGl,
    anyLotLoss: depleted.anyLotLoss,
    anyLotGain: depleted.anyLotGain,
  };
}

export interface ComputeDriftParams {
  positions: Record<string, PortfolioPosition> | PortfolioPosition[];
  cash: number;
  targetWeights: Record<string, number>;
  config: EngineConfig;
  constituents?: IndexConstituent[];
  washSaleGuard?: WashSaleGuard;
  asOfDate?: Date | string;
  returnsMatrix?: number[][];
  betas?: Record<string, number>;
  vols?: Record<string, number>;
}

export function normalizePositionsMap(
  positions: Record<string, PortfolioPosition> | PortfolioPosition[]
): Map<string, PortfolioPosition> {
  const map = new Map<string, PortfolioPosition>();
  const list = Array.isArray(positions) ? positions : Object.values(positions);
  for (const p of list) {
    const t = p.ticker.trim().toUpperCase();
    map.set(t, { ...p, ticker: t });
  }
  return map;
}

export function computePortfolioDrift(params: ComputeDriftParams): DriftMetrics {
  const cfg = resolveEngineConfig(params.config);
  const posMap = normalizePositionsMap(params.positions);
  const metaMap = new Map<string, IndexConstituent>();
  const sectors: Record<string, string> = {};
  for (const c of params.constituents || []) {
    const t = c.ticker.trim().toUpperCase();
    metaMap.set(t, { ...c, ticker: t });
    if (c.sector) sectors[t] = c.sector;
  }

  let posValue = 0;
  for (const p of posMap.values()) {
    posValue += Math.max(p.marketValue, 0);
  }
  const totalEquity = posValue + Math.max(params.cash, 0);

  let twSum = 0;
  for (const w of Object.values(params.targetWeights)) {
    if (w > 0) twSum += w;
  }
  const normTargets = new Map<string, number>();
  if (twSum > 0) {
    for (const [k, w] of Object.entries(params.targetWeights)) {
      if (w > 0) {
        normTargets.set(k.trim().toUpperCase(), w / twSum);
      }
    }
  }

  const allTickers = Array.from(new Set([...normTargets.keys(), ...posMap.keys()])).sort();
  const n = allTickers.length;
  const wActual = new Float64Array(n);
  const wTarget = new Float64Array(n);
  const active = new Float64Array(n);

  const asOfIso = params.asOfDate ? toIsoDate(params.asOfDate) : new Date().toISOString().slice(0, 10);
  const rows: ConstituentDriftRow[] = [];
  let sumAbs = 0;
  let maxDrift = 0;
  let maxDriftTicker: string | null = null;

  for (let i = 0; i < n; i++) {
    const t = allTickers[i];
    const pos = posMap.get(t);
    const meta = metaMap.get(t);
    const mv = pos ? Math.max(pos.marketValue, 0) : 0;
    const wa = totalEquity > 0 ? mv / totalEquity : 0;
    const wt = normTargets.get(t) ?? 0;
    const diff = wa - wt;
    wActual[i] = wa;
    wTarget[i] = wt;
    active[i] = diff;
    sumAbs += Math.abs(diff);

    if (Math.abs(diff) > maxDrift) {
      maxDrift = Math.abs(diff);
      maxDriftTicker = t;
    }

    let wsStatus: ConstituentDriftRow["washSaleStatus"] = "CLEAR";
    let wsExpiresOn: string | undefined;
    if (params.washSaleGuard) {
      const buyDec = params.washSaleGuard.canBuy(t, asOfIso);
      const sellDec = params.washSaleGuard.canSellAtLoss(t, asOfIso);
      if (!buyDec.allowed && !sellDec.allowed) wsStatus = "BOTH_LOCKED";
      else if (!buyDec.allowed) wsStatus = "BUY_LOCKED";
      else if (!sellDec.allowed) wsStatus = "LOSS_SELL_BLOCKED";
      const exps = [buyDec.expiresOn, sellDec.expiresOn].filter((x): x is string => Boolean(x)).sort();
      wsExpiresOn = exps.length ? exps[exps.length - 1] : undefined;
    }

    const unrealizedPl =
      pos?.unrealizedPl !== undefined
        ? pos.unrealizedPl
        : pos
          ? (pos.currentPrice - pos.avgEntryPrice) * pos.qty
          : 0;
    const unrealizedPlPct =
      pos?.unrealizedPlPct !== undefined
        ? pos.unrealizedPlPct
        : pos && pos.avgEntryPrice > 0
          ? (pos.currentPrice - pos.avgEntryPrice) / pos.avgEntryPrice
          : 0;

    rows.push({
      ticker: t,
      companyName: meta?.companyName || t,
      sector: meta?.sector || "Other",
      actualWeight: roundTo(wa, 6),
      targetWeight: roundTo(wt, 6),
      activeWeight: roundTo(diff, 6),
      marketValue: roundTo(mv, 2),
      targetValue: roundTo(wt * totalEquity, 2),
      deltaUsd: roundTo((wt - wa) * totalEquity, 2),
      unrealizedPl: roundTo(unrealizedPl, 2),
      unrealizedPlPct: roundTo(unrealizedPlPct, 6),
      washSaleStatus: wsStatus,
      washSaleExpiresOn: wsExpiresOn,
    });
  }

  const cashW = totalEquity > 0 ? Math.max(params.cash, 0) / totalEquity : 1.0;
  const l1Drift = 0.5 * (sumAbs + Math.max(0, cashW - cfg.cashReservePct));

  const sigma = buildShrunkCovariance(allTickers, {
    returnsMatrix: params.returnsMatrix,
    betas: params.betas,
    vols: params.vols,
    sectors: Object.keys(sectors).length ? sectors : undefined,
    shrinkageDelta: cfg.shrinkageDelta,
  });
  const teVar = n > 0 ? sigma.quadForm(active) : 0;
  const teAnn = Math.sqrt(Math.max(teVar, 0));

  rows.sort((a, b) => Math.abs(b.activeWeight) - Math.abs(a.activeWeight));

  return {
    benchmark: cfg.benchmark,
    totalEquity: roundTo(totalEquity, 2),
    cash: roundTo(params.cash, 2),
    cashWeight: roundTo(cashW, 6),
    l1DriftPct: roundTo(l1Drift, 6),
    maxSingleStockDriftPct: roundTo(maxDrift, 6),
    maxDriftTicker,
    estimatedTrackingErrorPct: roundTo(teAnn, 6),
    driftExceedsThreshold: l1Drift >= cfg.driftThresholdPct,
    constituents: rows,
  };
}
