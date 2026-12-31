import { describe, expect, it } from "vitest";
import {
  auditIrsWashSales,
  runHistoricalSimulation,
  type ExecutedFill,
  type PricePanel,
  type SimAccountSpec,
} from "../src";

function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeNormal(rand: () => number): (mean: number, std: number) => number {
  let spare: number | null = null;
  return (mean: number, std: number) => {
    if (spare !== null) {
      const z = spare;
      spare = null;
      return mean + std * z;
    }
    let u = 0;
    let v = 0;
    while (u <= 1e-12) u = rand();
    while (v <= 1e-12) v = rand();
    const mag = Math.sqrt(-2.0 * Math.log(u));
    spare = mag * Math.sin(2.0 * Math.PI * v);
    return mean + std * (mag * Math.cos(2.0 * Math.PI * v));
  };
}

function businessDates(startIso: string, count: number): string[] {
  const out: string[] = [];
  const [y, m, d] = startIso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  while (out.length < count) {
    const dow = dt.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      out.push(dt.toISOString().slice(0, 10));
    }
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  return out;
}

function buildRealisticMarketPanel(nDays = 380, seed = 2026): {
  panel: PricePanel;
  wUs100: Record<string, number>;
  wUs500: Record<string, number>;
} {
  const rand = makeRng(seed);
  const normal = makeNormal(rand);
  const dates = businessDates("2025-06-02", nDays);

  const tickers = [
    "AAPL", "NVDA", "MSFT", "AMZN", "AVGO", "META", "TSLA", "GOOGL", "GOOG", "COST",
    "NFLX", "AMD", "PLTR", "ADBE", "INTU", "ISRG", "QCOM", "TXN", "PEP", "TMUS",
    "JPM", "LLY", "V", "UNH", "XOM", "MA", "PG", "HD", "JNJ", "BRK.B",
  ];

  const mkt = Array.from({ length: nDays }, () => normal(0.0004, 0.011));
  const tech = Array.from({ length: nDays }, () => normal(0.0002, 0.009));
  for (let i = 145; i < 170; i++) mkt[i] -= 0.006;
  for (let i = 250; i < 270; i++) mkt[i] -= 0.005;
  for (let i = 150; i < 175; i++) tech[i] -= 0.005;

  const us100Tickers = tickers.slice(0, 20);
  const us500Tickers = tickers;

  const raw100 = us100Tickers.map((_, i) => 10.0 - (i * 8.5) / (us100Tickers.length - 1));
  const sum100 = raw100.reduce((a, b) => a + b, 0);
  const wUs100: Record<string, number> = {};
  us100Tickers.forEach((t, i) => {
    wUs100[t] = raw100[i] / sum100;
  });

  const raw500 = us500Tickers.map((_, i) => 8.0 - (i * 6.8) / (us500Tickers.length - 1));
  const sum500 = raw500.reduce((a, b) => a + b, 0);
  const wUs500: Record<string, number> = {};
  us500Tickers.forEach((t, i) => {
    wUs500[t] = raw500[i] / sum500;
  });

  const googIdio = Array.from({ length: nDays }, () => normal(0, 0.014));
  const stockRets: Record<string, number[]> = {};
  const prices: Record<string, Array<number | null>> = {};

  tickers.forEach((t, idx) => {
    const isTech = idx < 18;
    const betaM = isTech ? 1.15 : 0.85;
    const betaT = isTech ? 0.75 : -0.15;
    const rets: number[] = [];
    const pxSeries: number[] = [];
    let px = 100;
    for (let d = 0; d < nDays; d++) {
      const idio =
        t === "GOOG" || t === "GOOGL" ? googIdio[d] + normal(0, 0.0008) : normal(0, 0.018);
      const r = betaM * mkt[d] + betaT * tech[d] + idio;
      rets.push(r);
      px *= 1 + r;
      pxSeries.push(px);
    }
    stockRets[t] = rets;
    prices[t] = pxSeries;
  });

  let us100Px = 400;
  let us500Px = 500;
  prices.US100 = [];
  prices.US500 = [];
  for (let d = 0; d < nDays; d++) {
    let r100 = 0;
    for (const t of us100Tickers) r100 += wUs100[t] * stockRets[t][d];
    us100Px *= 1 + r100;
    prices.US100.push(us100Px);

    let r500 = 0;
    for (const t of us500Tickers) r500 += wUs500[t] * stockRets[t][d];
    us500Px *= 1 + r500;
    prices.US500.push(us500Px);
  }

  return { panel: { dates, prices }, wUs100, wUs500 };
}

describe("Full-Year Dual-Account Historical Backtester (Alpaca FIFO + IBKR HIFO) & IRS Auditor", () => {
  it("runs 250 trading days across Alpaca (US100 FIFO) + IBKR (US500 HIFO) with ZERO IRS wash sales", () => {
    const { panel, wUs100, wUs500 } = buildRealisticMarketPanel(380, 2026);
    const startDate = panel.dates[130];
    const endDate = panel.dates[panel.dates.length - 1];

    const accountSpecs: SimAccountSpec[] = [
      {
        accountId: "acct-alpaca-us100-fifo",
        initialCash: 250_000,
        config: {
          benchmark: "US100",
          lotAccountingMethod: "FIFO", // Alpaca 1099-B clearing mode!
          driftThresholdPct: 0.03,
          tlhEnabled: true,
          tlhMinLossPct: 0.02,
          tlhMinLossDollars: 25,
        },
        targetWeights: wUs100,
      },
      {
        accountId: "acct-ibkr-us500-hifo",
        initialCash: 250_000,
        config: {
          benchmark: "US500",
          lotAccountingMethod: "HIFO", // IBKR Tax Optimizer Highest Cost mode!
          driftThresholdPct: 0.03,
          tlhEnabled: true,
          tlhMinLossPct: 0.02,
          tlhMinLossDollars: 25,
        },
        targetWeights: wUs500,
      },
    ];

    const res = runHistoricalSimulation({
      panel,
      accountSpecs,
      startDate,
      endDate,
      lookbackCovDays: 120,
      washSaleBufferDays: 31,
    });

    expect(res.tradingDays).toBeGreaterThanOrEqual(240);
    // IRONCLAD INVARIANT #1: ZERO IRS Section 1091 wash-sale violations across BOTH accounts & GOOG/GOOGL!
    expect(res.washSaleViolations).toEqual([]);

    for (const [aid, r] of Object.entries(res.accounts)) {
      expect(r.minCashObserved, `${aid} min cash`).toBeGreaterThanOrEqual(-0.01);
      expect(r.maxLotReconciliationErr, `${aid} lot error`).toBe(0);
      expect(r.totalRealizedGainsUsd, `${aid} realized gains (Tax-Locked)`).toBe(0);
      expect(r.totalHarvestedLossUsd, `${aid} harvested losses`).toBeGreaterThan(2_500);
      expect(r.tlhDays, `${aid} TLH days`).toBeGreaterThanOrEqual(8);
      expect(r.benchmarkCorrelation, `${aid} correlation`).toBeGreaterThanOrEqual(0.985);
      expect(r.annualizedTrackingErrorPct, `${aid} tracking error`).toBeLessThanOrEqual(0.04);
    }
  });

  it("mutation test: independent IRS auditor catches a deliberate cross-account dual-class wash sale", () => {
    const badFills: ExecutedFill[] = [
      {
        fillDate: "2026-03-01",
        accountId: "acct-alpaca-us100",
        action: "SELL",
        ticker: "GOOGL",
        qty: 10,
        price: 150,
        notional: 1500,
        realizedGl: -200,
      },
      {
        fillDate: "2026-03-30",
        accountId: "acct-ibkr-us500",
        action: "BUY",
        ticker: "GOOG",
        qty: 10,
        price: 155,
        notional: 1550,
        realizedGl: 0,
      },
    ];
    const violations = auditIrsWashSales(badFills, 30);
    expect(violations).toHaveLength(1);
    expect(violations[0].dayDiff).toBe(29);
  });
});
