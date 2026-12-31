import { describe, expect, it } from "vitest";
import {
  computePortfolioDrift,
  extractSameDayActivity,
  planRebalanceAndTlh,
  toUsMarketDate,
  validateBenchmark,
  WashSaleGuard,
  type PortfolioPosition,
  type TaxLot,
} from "../src";

describe("QP Direct-Indexing & TLH Engine (US500 & US100 + FIFO/HIFO)", () => {
  it("strictly allows only US500 and US100 clean-room baskets", () => {
    expect(validateBenchmark("us500")).toBe("US500");
    expect(validateBenchmark("US100")).toBe("US100");
    for (const bad of ["SPY", "QQQ", "IWM", "VTI", "DIA", ""]) {
      expect(() => validateBenchmark(bad)).toThrow(/Unsupported benchmark/);
    }
  });

  it("respects the 2% unrealized loss floor for TLH", () => {
    const targets = { AAPL: 0.25, MSFT: 0.25, NVDA: 0.25, AVGO: 0.25 };
    const positions: Record<string, PortfolioPosition> = {
      AAPL: { ticker: "AAPL", qty: 100, marketValue: 24800, currentPrice: 248, avgEntryPrice: 250 },
      MSFT: { ticker: "MSFT", qty: 100, marketValue: 25000, currentPrice: 250, avgEntryPrice: 240 },
      NVDA: { ticker: "NVDA", qty: 100, marketValue: 23000, currentPrice: 230, avgEntryPrice: 250 },
      AVGO: { ticker: "AVGO", qty: 100, marketValue: 27000, currentPrice: 270, avgEntryPrice: 260 },
    };
    const lots: TaxLot[] = [
      { ticker: "AAPL", acquiredAt: "2026-01-01", costBasisPerShare: 250, remainingQty: 100 },
      { ticker: "NVDA", acquiredAt: "2026-01-01", costBasisPerShare: 250, remainingQty: 100 },
    ];

    const plan = planRebalanceAndTlh({
      accountId: "acct-1",
      positions,
      cash: 200,
      targetWeights: targets,
      taxLots: lots,
      washSaleGuard: new WashSaleGuard([], 31),
      config: {
        benchmark: "US100",
        lotAccountingMethod: "FIFO",
        driftThresholdPct: 0.1,
        tlhEnabled: true,
        tlhMinLossPct: 0.02,
      },
      asOfDate: "2026-04-15",
    });

    const sells = new Map(plan.orders.filter((o) => o.action === "SELL").map((o) => [o.ticker, o]));
    const buys = new Map(plan.orders.filter((o) => o.action === "BUY").map((o) => [o.ticker, o]));

    expect(plan.shouldExecute).toBe(true);
    expect(sells.has("NVDA")).toBe(true);
    expect(sells.has("AAPL")).toBe(false);
    expect(buys.has("NVDA")).toBe(false);
    expect(Math.abs(plan.totalBoughtUsd - plan.totalSoldUsd)).toBeLessThanOrEqual(5);
    expect(plan.estimatedHarvestedLossUsd).toBeGreaterThan(0);
    expect(plan.rejectedWashSaleOrders).toHaveLength(0);
  });

  it("FIFO mode skips TLH when oldest lot is at a gain while HIFO mode harvests the newer underwater lot", () => {
    const targets = { NVDA: 0.25, AAPL: 0.25, MSFT: 0.25, AVGO: 0.25 };
    const positions: Record<string, PortfolioPosition> = {
      NVDA: { ticker: "NVDA", qty: 100, marketValue: 13000, currentPrice: 130, avgEntryPrice: 125 },
      AAPL: { ticker: "AAPL", qty: 100, marketValue: 29000, currentPrice: 290, avgEntryPrice: 280 },
      MSFT: { ticker: "MSFT", qty: 100, marketValue: 29000, currentPrice: 290, avgEntryPrice: 280 },
      AVGO: { ticker: "AVGO", qty: 100, marketValue: 29000, currentPrice: 290, avgEntryPrice: 280 },
    };
    const lots: TaxLot[] = [
      // Oldest lot bought at $100 -> at a GAIN ($130 > $100)
      { ticker: "NVDA", acquiredAt: "2025-01-01", costBasisPerShare: 100, remainingQty: 50 },
      // Newer lot bought at $150 -> underwater (-13.3%)
      { ticker: "NVDA", acquiredAt: "2026-02-01", costBasisPerShare: 150, remainingQty: 50 },
    ];

    const fifoPlan = planRebalanceAndTlh({
      accountId: "acct-alpaca",
      positions,
      cash: 0,
      targetWeights: targets,
      taxLots: lots,
      washSaleGuard: new WashSaleGuard([], 31),
      config: { benchmark: "US100", lotAccountingMethod: "FIFO", driftThresholdPct: 0.3, tlhEnabled: true },
      asOfDate: "2026-04-15",
    });
    expect(fifoPlan.orders.some((o) => o.ticker === "NVDA" && o.action === "SELL")).toBe(false);

    const hifoPlan = planRebalanceAndTlh({
      accountId: "acct-ibkr",
      positions,
      cash: 0,
      targetWeights: targets,
      taxLots: lots,
      washSaleGuard: new WashSaleGuard([], 31),
      config: { benchmark: "US100", lotAccountingMethod: "HIFO", driftThresholdPct: 0.3, tlhEnabled: true },
      asOfDate: "2026-04-15",
    });
    expect(hifoPlan.orders.some((o) => o.ticker === "NVDA" && o.action === "SELL")).toBe(true);
    expect(hifoPlan.estimatedHarvestedLossUsd).toBeGreaterThan(0);
  });

  it("tranches mega-cap loss positions at 3.5% equity cap to protect tracking error", () => {
    const targets = { NVDA: 0.2, AAPL: 0.2, MSFT: 0.2, AMZN: 0.2, AVGO: 0.2 };
    const positions: Record<string, PortfolioPosition> = {
      NVDA: { ticker: "NVDA", qty: 100, marketValue: 18000, currentPrice: 180, avgEntryPrice: 200 },
      AAPL: { ticker: "AAPL", qty: 100, marketValue: 20500, currentPrice: 205, avgEntryPrice: 200 },
      MSFT: { ticker: "MSFT", qty: 100, marketValue: 20500, currentPrice: 205, avgEntryPrice: 200 },
      AMZN: { ticker: "AMZN", qty: 100, marketValue: 20500, currentPrice: 205, avgEntryPrice: 200 },
      AVGO: { ticker: "AVGO", qty: 100, marketValue: 20500, currentPrice: 205, avgEntryPrice: 200 },
    };
    const plan = planRebalanceAndTlh({
      accountId: "acct-1",
      positions,
      cash: 0,
      targetWeights: targets,
      taxLots: [{ ticker: "NVDA", acquiredAt: "2026-01-01", costBasisPerShare: 200, remainingQty: 100 }],
      washSaleGuard: new WashSaleGuard([], 31),
      config: {
        benchmark: "US100",
        lotAccountingMethod: "HIFO",
        driftThresholdPct: 0.2,
        tlhEnabled: true,
        maxSingleStockHarvestUnderweight: 0.035,
      },
      asOfDate: "2026-04-15",
    });

    const nvdaSell = plan.orders.find((o) => o.ticker === "NVDA" && o.action === "SELL");
    expect(nvdaSell).toBeDefined();
    expect(nvdaSell!.notionalUsd).toBeLessThanOrEqual(3505);
    expect(nvdaSell!.notionalUsd).toBeGreaterThanOrEqual(3400);
  });

  it("blocks dual-class GOOG and cross-account locked META when harvesting GOOGL", () => {
    const targets = { GOOGL: 0.2, GOOG: 0.2, META: 0.2, MSFT: 0.2, AVGO: 0.2 };
    const positions: Record<string, PortfolioPosition> = {
      GOOGL: { ticker: "GOOGL", qty: 100, marketValue: 16000, currentPrice: 160, avgEntryPrice: 200 },
      GOOG: { ticker: "GOOG", qty: 100, marketValue: 22000, currentPrice: 220, avgEntryPrice: 200 },
      META: { ticker: "META", qty: 100, marketValue: 10000, currentPrice: 100, avgEntryPrice: 90 },
      MSFT: { ticker: "MSFT", qty: 100, marketValue: 32000, currentPrice: 320, avgEntryPrice: 300 },
      AVGO: { ticker: "AVGO", qty: 100, marketValue: 10000, currentPrice: 100, avgEntryPrice: 90 },
    };
    const guard = new WashSaleGuard([], 31);
    guard.addLossSale("META", "2026-04-01", "acct-other", 200);

    const plan = planRebalanceAndTlh({
      accountId: "acct-1",
      positions,
      cash: 10000,
      targetWeights: targets,
      taxLots: [{ ticker: "GOOGL", acquiredAt: "2026-01-01", costBasisPerShare: 200, remainingQty: 100 }],
      washSaleGuard: guard,
      config: { benchmark: "US100", lotAccountingMethod: "FIFO", driftThresholdPct: 0.3, tlhEnabled: true },
      asOfDate: "2026-04-15",
    });

    const buyTickers = new Set(plan.orders.filter((o) => o.action === "BUY").map((o) => o.ticker));
    expect(buyTickers.has("GOOG")).toBe(false);
    expect(buyTickers.has("GOOGL")).toBe(false);
    expect(buyTickers.has("META")).toBe(false);
    expect(buyTickers.has("AVGO")).toBe(true);
  });

  it("blocks drift trim when ANY open lot is underwater during recent-buy guard", () => {
    const targets = { TXN: 0.25, AAPL: 0.25, MSFT: 0.25, NVDA: 0.25 };
    const positions: Record<string, PortfolioPosition> = {
      TXN: { ticker: "TXN", qty: 250, marketValue: 50000, currentPrice: 200, avgEntryPrice: 180 },
      AAPL: { ticker: "AAPL", qty: 100, marketValue: 16000, currentPrice: 160, avgEntryPrice: 150 },
      MSFT: { ticker: "MSFT", qty: 100, marketValue: 17000, currentPrice: 170, avgEntryPrice: 160 },
      NVDA: { ticker: "NVDA", qty: 100, marketValue: 17000, currentPrice: 170, avgEntryPrice: 160 },
    };
    const lots: TaxLot[] = [
      { ticker: "TXN", acquiredAt: "2025-01-01", costBasisPerShare: 170, remainingQty: 200 },
      { ticker: "TXN", acquiredAt: "2026-04-10", costBasisPerShare: 205, remainingQty: 50 },
    ];
    const guard = new WashSaleGuard([], 31);
    guard.addPurchase("TXN", "2026-04-10", "acct-1");

    const plan = planRebalanceAndTlh({
      accountId: "acct-1",
      positions,
      cash: 0,
      targetWeights: targets,
      taxLots: lots,
      washSaleGuard: guard,
      config: { benchmark: "US100", lotAccountingMethod: "HIFO", driftThresholdPct: 0.05, tlhEnabled: false },
      asOfDate: "2026-04-15",
      forceRebalance: true,
    });

    expect(plan.orders.filter((o) => o.ticker === "TXN" && o.action === "SELL")).toHaveLength(0);
    expect(plan.rejectedWashSaleOrders.some((r) => r.order.ticker === "TXN")).toBe(true);
  });

  it("deploys cash on drift rebalance and strictly reduces L1 drift & tracking error", () => {
    const targets = { AAPL: 0.4, MSFT: 0.3, NVDA: 0.3 };
    const positions: Record<string, PortfolioPosition> = {
      AAPL: { ticker: "AAPL", qty: 100, marketValue: 50000, currentPrice: 500, avgEntryPrice: 450 },
      MSFT: { ticker: "MSFT", qty: 50, marketValue: 15000, currentPrice: 300, avgEntryPrice: 290 },
      NVDA: { ticker: "NVDA", qty: 50, marketValue: 15000, currentPrice: 300, avgEntryPrice: 290 },
    };
    const cfg = { benchmark: "US500" as const, driftThresholdPct: 0.05, tlhEnabled: false };
    const drift = computePortfolioDrift({ positions, cash: 20000, targetWeights: targets, config: cfg });
    expect(drift.driftExceedsThreshold).toBe(true);

    const plan = planRebalanceAndTlh({
      accountId: "acct-1",
      positions,
      cash: 20000,
      targetWeights: targets,
      taxLots: [],
      washSaleGuard: new WashSaleGuard([], 31),
      config: cfg,
      asOfDate: "2026-05-01",
    });
    expect(plan.shouldExecute).toBe(true);
    expect(plan.postDriftPct).toBeLessThan(plan.preDriftPct);
    expect(plan.postTrackingErrorPct).toBeLessThan(plan.preTrackingErrorPct);
    expect(plan.estimatedHarvestedLossUsd).toBe(0);
  });

  it("Tax-Locked mode (default ON with TLH) never trims appreciated winners at a taxable gain, while allowing trims when disabled", () => {
    const targets = { NVDA: 0.25, AAPL: 0.25, MSFT: 0.25, AVGO: 0.25 };
    const positions: Record<string, PortfolioPosition> = {
      // NVDA doubled and is massively overweight (55% vs 25% target) at a huge gain!
      NVDA: { ticker: "NVDA", qty: 550, marketValue: 55000, currentPrice: 100, avgEntryPrice: 50 },
      AAPL: { ticker: "AAPL", qty: 150, marketValue: 15000, currentPrice: 100, avgEntryPrice: 100 },
      MSFT: { ticker: "MSFT", qty: 150, marketValue: 15000, currentPrice: 100, avgEntryPrice: 100 },
      AVGO: { ticker: "AVGO", qty: 150, marketValue: 15000, currentPrice: 100, avgEntryPrice: 100 },
    };
    const lots: TaxLot[] = [
      { ticker: "NVDA", acquiredAt: "2024-07-01", costBasisPerShare: 50, remainingQty: 550 },
    ];

    // 1. Default with tlhEnabled: true -> avoidTaxableGains defaults to true -> ZERO gain sales!
    const taxLockedPlan = planRebalanceAndTlh({
      accountId: "acct-tax-locked",
      positions,
      cash: 5000, // cash SHOULD still be deployed into underweight stocks!
      targetWeights: targets,
      taxLots: lots,
      washSaleGuard: new WashSaleGuard([], 31),
      config: { benchmark: "US100", lotAccountingMethod: "FIFO", driftThresholdPct: 0.03, tlhEnabled: true },
      asOfDate: "2026-06-01",
      forceRebalance: true,
    });

    expect(taxLockedPlan.orders.filter((o) => o.action === "SELL")).toHaveLength(0);
    expect(taxLockedPlan.skippedGainTrims).toHaveLength(1);
    expect(taxLockedPlan.skippedGainTrims[0].ticker).toBe("NVDA");
    expect(taxLockedPlan.skippedGainTrims[0].estimatedGainUsd).toBeGreaterThan(10_000);
    // Cash is STILL deployed into underweight stocks!
    expect(taxLockedPlan.totalBoughtUsd).toBeGreaterThan(4_500);

    // 2. Explicit avoidTaxableGains: false -> allows trimming NVDA back to target
    const unconstrainedPlan = planRebalanceAndTlh({
      accountId: "acct-unconstrained",
      positions,
      cash: 5000,
      targetWeights: targets,
      taxLots: lots,
      washSaleGuard: new WashSaleGuard([], 31),
      config: {
        benchmark: "US100",
        lotAccountingMethod: "FIFO",
        driftThresholdPct: 0.03,
        tlhEnabled: true,
        avoidTaxableGains: false,
      },
      asOfDate: "2026-06-01",
      forceRebalance: true,
    });

    const nvdaSell = unconstrainedPlan.orders.find((o) => o.ticker === "NVDA" && o.action === "SELL");
    expect(nvdaSell).toBeDefined();
    expect(unconstrainedPlan.skippedGainTrims).toHaveLength(0);
  });

  it("trims small-weight overweight holdings on manual forceRebalance and never claims within-threshold when drift is high", () => {
    // Mirrors a 24-stock -> 100-stock transition where each overweight holding is only +2% above target (< old 5% floor)
    const targets: Record<string, number> = {
      AAPL: 0.09,
      MSFT: 0.09,
      NVDA: 0.09,
      AMZN: 0.09,
      NEW1: 0.32,
      NEW2: 0.32,
    };
    const positions: Record<string, PortfolioPosition> = {
      AAPL: { ticker: "AAPL", qty: 250, marketValue: 25000, currentPrice: 100, avgEntryPrice: 99 },
      MSFT: { ticker: "MSFT", qty: 250, marketValue: 25000, currentPrice: 100, avgEntryPrice: 99 },
      NVDA: { ticker: "NVDA", qty: 250, marketValue: 25000, currentPrice: 100, avgEntryPrice: 99 },
      AMZN: { ticker: "AMZN", qty: 250, marketValue: 25000, currentPrice: 100, avgEntryPrice: 99 },
    };
    const lots: TaxLot[] = [
      { ticker: "AAPL", acquiredAt: "2026-12-30", costBasisPerShare: 99, remainingQty: 250 },
      { ticker: "MSFT", acquiredAt: "2026-12-30", costBasisPerShare: 99, remainingQty: 250 },
      { ticker: "NVDA", acquiredAt: "2026-12-30", costBasisPerShare: 99, remainingQty: 250 },
      { ticker: "AMZN", acquiredAt: "2026-12-30", costBasisPerShare: 99, remainingQty: 250 },
    ];

    // Case A: Tax-Locked ON -> holds all 4 winners and explains clearly (NEVER says "within drift threshold")
    const lockedPlan = planRebalanceAndTlh({
      accountId: "acct-manual",
      positions,
      cash: 0,
      targetWeights: targets,
      taxLots: lots,
      washSaleGuard: new WashSaleGuard([], 31),
      config: { benchmark: "US100", lotAccountingMethod: "FIFO", driftThresholdPct: 0.025, tlhEnabled: true, avoidTaxableGains: true },
      asOfDate: "2026-12-30",
      forceRebalance: true,
    });
    expect(lockedPlan.shouldExecute).toBe(false);
    expect(lockedPlan.skippedGainTrims).toHaveLength(4);
    expect(lockedPlan.summaryReason).not.toMatch(/within drift threshold/i);
    expect(lockedPlan.summaryReason).toMatch(/Tax-Locked/i);

    // Case B: Tax-Locked OFF -> trims overweight stocks to buy NEW1 and NEW2!
    const unlockedPlan = planRebalanceAndTlh({
      accountId: "acct-manual",
      positions,
      cash: 0,
      targetWeights: targets,
      taxLots: lots,
      washSaleGuard: new WashSaleGuard([], 31),
      config: { benchmark: "US100", lotAccountingMethod: "FIFO", driftThresholdPct: 0.025, tlhEnabled: true, avoidTaxableGains: false },
      asOfDate: "2026-12-30",
      forceRebalance: true,
    });
    expect(unlockedPlan.shouldExecute).toBe(true);
    expect(unlockedPlan.orders.filter((o) => o.action === "BUY").map((o) => o.ticker).sort()).toEqual(["NEW1", "NEW2"]);
    expect(unlockedPlan.postDriftPct).toBeLessThan(unlockedPlan.preDriftPct);
  });

  it("Same-Day Round-Trip / PDT Guard blocks selling tickers bought today and buying tickers sold today", () => {
    // Verify US Eastern market date handles late-evening UTC correctly (2026-12-31T01:00Z = 2026-12-30 8:00 PM EST)
    expect(toUsMarketDate("2026-12-31T01:00:00Z")).toBe("2026-12-30");
    const activity = extractSameDayActivity(
      [
        { id: "1", symbol: "AAPL", side: "buy", qty: "10", price: "200", transaction_time: "2026-12-30T15:30:00Z" },
        { id: "2", symbol: "MSFT", side: "sell", qty: "5", price: "300", transaction_time: "2026-12-30T16:00:00Z" },
        { id: "3", symbol: "NVDA", side: "buy", qty: "10", price: "150", transaction_time: "2026-12-29T15:30:00Z" },
      ],
      "2026-12-30"
    );
    expect(Array.from(activity.boughtToday)).toEqual(["AAPL"]);
    expect(Array.from(activity.soldToday)).toEqual(["MSFT"]);

    const targets = { AAPL: 0.25, MSFT: 0.25, NVDA: 0.25, AVGO: 0.25 };
    const positions: Record<string, PortfolioPosition> = {
      AAPL: { ticker: "AAPL", qty: 500, marketValue: 50000, currentPrice: 100, avgEntryPrice: 95 },
      MSFT: { ticker: "MSFT", qty: 50, marketValue: 5000, currentPrice: 100, avgEntryPrice: 95 },
      NVDA: { ticker: "NVDA", qty: 350, marketValue: 35000, currentPrice: 100, avgEntryPrice: 95 },
      AVGO: { ticker: "AVGO", qty: 50, marketValue: 5000, currentPrice: 100, avgEntryPrice: 95 },
    };

    const plan = planRebalanceAndTlh({
      accountId: "acct-pdt",
      positions,
      cash: 5000,
      targetWeights: targets,
      taxLots: [],
      washSaleGuard: new WashSaleGuard([], 31),
      sameDayBoughtTickers: activity.boughtToday,
      sameDaySoldTickers: activity.soldToday,
      config: {
        benchmark: "US100",
        lotAccountingMethod: "FIFO",
        driftThresholdPct: 0.025,
        tlhEnabled: false,
        avoidTaxableGains: false,
        blockSameDayRoundTrips: true,
      },
      asOfDate: "2026-12-30",
      forceRebalance: true,
    });

    // AAPL (bought today) MUST NOT be sold; NVDA (bought yesterday) CAN be trimmed!
    expect(plan.orders.some((o) => o.ticker === "AAPL" && o.action === "SELL")).toBe(false);
    expect(plan.orders.some((o) => o.ticker === "NVDA" && o.action === "SELL")).toBe(true);
    // MSFT (sold today) MUST NOT be bought back; AVGO receives the buy allocation!
    expect(plan.orders.some((o) => o.ticker === "MSFT" && o.action === "BUY")).toBe(false);
    expect(plan.orders.some((o) => o.ticker === "AVGO" && o.action === "BUY")).toBe(true);
    // Both blocked round trips are surfaced explicitly
    expect(plan.blockedSameDayRoundTrips.some((b) => b.order.ticker === "AAPL" && b.order.action === "SELL")).toBe(true);
    expect(plan.blockedSameDayRoundTrips.some((b) => b.order.ticker === "MSFT" && b.order.action === "BUY")).toBe(true);
  });

  it("caps daily automated TLH sells at maxDailyTlhSellPct (8%) prioritizing largest tax-loss harvests first", () => {
    const targets: Record<string, number> = {
      L1: 0.1, L2: 0.1, L3: 0.1, L4: 0.1, L5: 0.1,
      W1: 0.25, W2: 0.25,
    };
    // 5 underwater stocks worth $10k each (= 50% of $100k equity) — L1 has deepest loss (-30%), L2 (-20%), L3 (-15%), L4 (-10%), L5 (-5%)
    const positions: Record<string, PortfolioPosition> = {
      L1: { ticker: "L1", qty: 100, marketValue: 10000, currentPrice: 70, avgEntryPrice: 100 },
      L2: { ticker: "L2", qty: 100, marketValue: 10000, currentPrice: 80, avgEntryPrice: 100 },
      L3: { ticker: "L3", qty: 100, marketValue: 10000, currentPrice: 85, avgEntryPrice: 100 },
      L4: { ticker: "L4", qty: 100, marketValue: 10000, currentPrice: 90, avgEntryPrice: 100 },
      L5: { ticker: "L5", qty: 100, marketValue: 10000, currentPrice: 95, avgEntryPrice: 100 },
      W1: { ticker: "W1", qty: 250, marketValue: 25000, currentPrice: 100, avgEntryPrice: 90 },
      W2: { ticker: "W2", qty: 250, marketValue: 25000, currentPrice: 100, avgEntryPrice: 90 },
    };
    const lots: TaxLot[] = ["L1", "L2", "L3", "L4", "L5"].map((t) => ({
      ticker: t,
      acquiredAt: "2026-01-01",
      costBasisPerShare: 100,
      remainingQty: 100,
    }));

    const plan = planRebalanceAndTlh({
      accountId: "acct-tlh-cap",
      positions,
      cash: 0,
      targetWeights: targets,
      taxLots: lots,
      washSaleGuard: new WashSaleGuard([], 31),
      config: {
        benchmark: "US100",
        lotAccountingMethod: "FIFO",
        driftThresholdPct: 0.2,
        tlhEnabled: true,
        avoidTaxableGains: true,
        maxDailyTlhSellPct: 0.08, // 8% of $100k = $8,000 max daily TLH sells
      },
      asOfDate: "2026-06-01",
    });

    expect(plan.shouldExecute).toBe(true);
    expect(plan.totalSoldUsd).toBeLessThanOrEqual(8005);
    expect(plan.totalSoldUsd).toBeGreaterThan(7500);
    // Highest-loss stocks L1 and L2 must be prioritized ahead of smaller-loss L5!
    const soldTickers = new Set(plan.orders.filter((o) => o.action === "SELL").map((o) => o.ticker));
    expect(soldTickers.has("L1")).toBe(true);
    expect(soldTickers.has("L2")).toBe(true);
    expect(soldTickers.has("L5")).toBe(false);
    expect(plan.summaryReason).toMatch(/capped at 8%\/day/i);
  });

  it("enforces IBKR Pro Tiered $250 commission-aware order floor and consolidates replacement buys", () => {
    // $30k portfolio across 10 equal-weight stocks; L1 has $900 underwater lot (-10%, $100 loss -> $35 tax savings).
    // 3.5% TE cap on $30k = $1,050, so the full $900 harvests.
    // Without consolidation, $900 spread over 9 stocks = $100 each (9 * $0.35 = $3.15 buy commission!).
    // With IBKR Pro commission-aware floor ($250 min order), proceeds consolidate into <= 3 orders >= $250 each.
    const tickers = ["L1", "B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B9"];
    const targets: Record<string, number> = {};
    const positions: Record<string, PortfolioPosition> = {};
    for (const t of tickers) {
      targets[t] = 0.1;
      positions[t] =
        t === "L1"
          ? { ticker: t, qty: 30, marketValue: 2900, currentPrice: 90, avgEntryPrice: 93.33 }
          : { ticker: t, qty: 30, marketValue: 3000, currentPrice: 100, avgEntryPrice: 95 };
    }
    const lots: TaxLot[] = [
      { ticker: "L1", acquiredAt: "2025-01-01", costBasisPerShare: 80, remainingQty: 20 },
      { ticker: "L1", acquiredAt: "2026-01-01", costBasisPerShare: 100, remainingQty: 10 },
    ];

    const plan = planRebalanceAndTlh({
      accountId: "acct-ibkr",
      positions,
      cash: 0,
      targetWeights: targets,
      taxLots: lots,
      washSaleGuard: new WashSaleGuard([], 31),
      config: {
        benchmark: "US100",
        brokerType: "IBKR",
        lotAccountingMethod: "HIFO",
        driftThresholdPct: 0.1,
        tlhEnabled: true,
        avoidTaxableGains: true,
      },
      asOfDate: "2026-06-01",
    });

    expect(plan.shouldExecute).toBe(true);
    const buys = plan.orders.filter((o) => o.action === "BUY");
    expect(buys.length).toBeGreaterThanOrEqual(1);
    expect(buys.length).toBeLessThanOrEqual(3); // floor($900 / $250) = 3 max orders!
    for (const o of plan.orders) {
      expect(o.notionalUsd).toBeGreaterThanOrEqual(250);
    }
    expect(plan.totalBoughtUsd).toBeGreaterThan(850); // Full proceeds reinvested, not stranded in cash
    expect(plan.estimatedCommissionUsd).toBeGreaterThan(0);
    expect(plan.estimatedCommissionUsd).toBeLessThanOrEqual(1.45); // <= 4 orders * $0.35
  });

  it("skips tiny TLH harvests on IBKR Pro when tax savings fail 10x round-trip commission gate (while Alpaca harvests)", () => {
    // $400 position down -3.5% -> $14.50 loss (~$5.08 tax savings @ 35%).
    // Alpaca ($0 comm): harvests cleanly (above $10 loss floor).
    // IBKR Pro Tiered ($0.70 min round-trip comm): requires >= $20 loss ($7 tax savings = 10x $0.70), so skips!
    const targets = { L1: 0.04, W1: 0.48, W2: 0.48 };
    const positions: Record<string, PortfolioPosition> = {
      L1: { ticker: "L1", qty: 4.145, marketValue: 400, currentPrice: 96.5, avgEntryPrice: 100 },
      W1: { ticker: "W1", qty: 48, marketValue: 4800, currentPrice: 100, avgEntryPrice: 90 },
      W2: { ticker: "W2", qty: 48, marketValue: 4800, currentPrice: 100, avgEntryPrice: 90 },
    };
    const lots: TaxLot[] = [
      { ticker: "L1", acquiredAt: "2026-01-01", costBasisPerShare: 100, remainingQty: 4.145 },
    ];

    const alpacaPlan = planRebalanceAndTlh({
      accountId: "acct-alpaca",
      positions,
      cash: 0,
      targetWeights: targets,
      taxLots: lots,
      washSaleGuard: new WashSaleGuard([], 31),
      config: {
        benchmark: "US100",
        brokerType: "ALPACA",
        lotAccountingMethod: "FIFO",
        driftThresholdPct: 0.1,
        tlhEnabled: true,
        avoidTaxableGains: true,
      },
      asOfDate: "2026-06-01",
    });

    const ibkrPlan = planRebalanceAndTlh({
      accountId: "acct-ibkr",
      positions,
      cash: 0,
      targetWeights: targets,
      taxLots: lots,
      washSaleGuard: new WashSaleGuard([], 31),
      config: {
        benchmark: "US100",
        brokerType: "IBKR",
        lotAccountingMethod: "HIFO",
        driftThresholdPct: 0.1,
        tlhEnabled: true,
        avoidTaxableGains: true,
      },
      asOfDate: "2026-06-01",
    });

    expect(alpacaPlan.shouldExecute).toBe(true);
    expect(alpacaPlan.estimatedCommissionUsd).toBe(0);
    expect(ibkrPlan.shouldExecute).toBe(false);
    expect(ibkrPlan.orders.length).toBe(0);
  });
});
