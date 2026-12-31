import { describe, expect, it } from "vitest";
import {
  WashSaleGuard,
  adjustSleeveBudget,
  applySleeveTradesToCashBalance,
  buildSleevePortfolioView,
  deriveSleeveTag,
  formatOrderClientId,
  parseSleeveTagFromClientOrderId,
  planRebalanceAndTlh,
  reconstructSleeveLotsFromOrders,
  type PortfolioPosition,
  type TaxLot,
} from "../src";

describe("Alpaca Virtual Sub-Account (Dedicated EasyBasket Sleeve)", () => {
  it("tags and parses sleeve client_order_id within Alpaca 48-char limit and ignores untagged manual orders", () => {
    const tag = deriveSleeveTag("4f33f428-3aa0-4135-81e3-d1e4e084a2a5");
    expect(tag).toBe("4f33f428");

    const cid = formatOrderClientId({
      eventId: "99aabbcc-1122-3344",
      side: "buy",
      ticker: "BRK.B",
      sleeveMode: "VIRTUAL_SLEEVE",
      sleeveTag: tag,
    });
    expect(cid.length).toBeLessThanOrEqual(44);
    expect(parseSleeveTagFromClientOrderId(cid)).toBe("4f33f428");
    expect(parseSleeveTagFromClientOrderId("eb-99aabbcc-buy-AAPL")).toBeNull();

    const lots = reconstructSleeveLotsFromOrders(
      [
        {
          id: "ord-manual",
          client_order_id: "manual-user-order-1",
          symbol: "TSLA",
          side: "buy",
          status: "filled",
          filled_qty: "50",
          filled_avg_price: "250",
          filled_at: "2026-01-10T15:00:00Z",
        },
        {
          id: "ord-sleeve-1",
          client_order_id: cid,
          symbol: "MSFT",
          side: "buy",
          status: "filled",
          filled_qty: "10",
          filled_avg_price: "400",
          filled_at: "2026-02-01T15:00:00Z",
        },
      ],
      tag,
      "FIFO"
    );

    expect(lots).toHaveLength(1);
    expect(lots[0].ticker).toBe("MSFT");
    expect(lots[0].remainingQty).toBe(10);
  });

  it("isolates sleeve equity and cash while leaving manual external holdings completely untouched", () => {
    // Live Alpaca account: $100k TSLA (manual) + $20k AAPL (40 manual + 10 sleeve @ $400) + $80k cash.
    // EasyBasket Sleeve: $25k budget ($21k remaining cash + 10 sleeve shares of AAPL = $4k).
    const livePositions: PortfolioPosition[] = [
      { ticker: "TSLA", qty: 400, marketValue: 100000, currentPrice: 250, avgEntryPrice: 180 },
      { ticker: "AAPL", qty: 50, marketValue: 20000, currentPrice: 400, avgEntryPrice: 150 },
    ];
    const sleeveLots: TaxLot[] = [
      { ticker: "AAPL", acquiredAt: "2026-06-01", costBasisPerShare: 410, remainingQty: 10 },
    ];

    const view = buildSleevePortfolioView({
      accountId: "acct-sleeve-1",
      livePositions,
      liveCashUsd: 80000,
      sleeveLots,
      sleeveConfig: {
        mode: "VIRTUAL_SLEEVE",
        cashBudgetUsd: 25000,
        cashBalanceUsd: 21000,
      },
      lotMethod: "FIFO",
    });

    // External TSLA is excluded from sleeve positions; AAPL is scoped strictly to 10 sleeve shares ($4,000)
    expect(view.positions.map((p) => p.ticker)).toEqual(["AAPL"]);
    expect(view.positions[0].qty).toBe(10);
    expect(view.positions[0].marketValue).toBe(4000);
    // Cash is strictly $21,000 (never touches the remaining $59,000 of outside cash!)
    expect(view.cashUsd).toBe(21000);
    expect(view.sleeveEquityUsd).toBe(25000);
    // Untouched external holdings = $100k TSLA + 40 external AAPL ($16k) = $116k
    expect(view.untouchedExternalValueUsd).toBe(116000);
    expect(view.untouchedExternalTickers).toEqual(["AAPL", "TSLA"]);
    expect(view.overlappingExternalTickers).toEqual(["AAPL"]);

    // Verify planner deploys ONLY the $21k sleeve cash and never touches TSLA!
    const plan = planRebalanceAndTlh({
      accountId: "acct-sleeve-1",
      positions: view.positions,
      cash: view.cashUsd,
      targetWeights: { AAPL: 0.25, MSFT: 0.25, NVDA: 0.25, AMZN: 0.25 },
      taxLots: view.taxLots,
      washSaleGuard: new WashSaleGuard([], 31),
      externalOverlapTickers: view.overlappingExternalTickers,
      config: {
        benchmark: "US100",
        brokerType: "ALPACA",
        lotAccountingMethod: "FIFO",
        driftThresholdPct: 0.025,
        tlhEnabled: true,
        avoidTaxableGains: true,
      },
      asOfDate: "2026-06-15",
      forceRebalance: true,
    });

    expect(plan.shouldExecute).toBe(true);
    expect(plan.orders.some((o) => o.ticker === "TSLA")).toBe(false);
    expect(plan.totalBoughtUsd).toBeLessThanOrEqual(21000);
    expect(plan.totalBoughtUsd).toBeGreaterThan(20500);
  });

  it("protects overlapping external AAPL lots from Alpaca FIFO TLH while harvesting non-overlapping sleeve losers", () => {
    // Both AAPL and MSFT dropped -10% in the sleeve (25% target weight each = $2,500),
    // but AAPL also has older manual shares in Alpaca!
    const livePositions: PortfolioPosition[] = [
      { ticker: "AAPL", qty: 100, marketValue: 9000, currentPrice: 90, avgEntryPrice: 50 }, // 75 manual + 25 sleeve ($2,250)
      { ticker: "MSFT", qty: 25, marketValue: 2250, currentPrice: 90, avgEntryPrice: 100 }, // 25 sleeve only ($2,250)
      { ticker: "NVDA", qty: 50, marketValue: 5000, currentPrice: 100, avgEntryPrice: 95 }, // 50 sleeve only ($5,000)
    ];
    const sleeveLots: TaxLot[] = [
      { ticker: "AAPL", acquiredAt: "2026-06-01", costBasisPerShare: 100, remainingQty: 25 },
      { ticker: "MSFT", acquiredAt: "2026-06-01", costBasisPerShare: 100, remainingQty: 25 },
      { ticker: "NVDA", acquiredAt: "2026-06-01", costBasisPerShare: 95, remainingQty: 50 },
    ];

    const view = buildSleevePortfolioView({
      accountId: "acct-overlap",
      livePositions,
      liveCashUsd: 50000,
      sleeveLots,
      sleeveConfig: { mode: "VIRTUAL_SLEEVE", cashBudgetUsd: 10000, cashBalanceUsd: 0 },
      lotMethod: "FIFO",
    });

    expect(view.overlappingExternalTickers).toEqual(["AAPL"]);

    const plan = planRebalanceAndTlh({
      accountId: "acct-overlap",
      positions: view.positions,
      cash: view.cashUsd,
      targetWeights: { AAPL: 0.25, MSFT: 0.25, NVDA: 0.25, AMZN: 0.25 },
      taxLots: view.taxLots,
      washSaleGuard: new WashSaleGuard([], 31),
      externalOverlapTickers: view.overlappingExternalTickers,
      config: {
        benchmark: "US100",
        brokerType: "ALPACA",
        lotAccountingMethod: "FIFO",
        driftThresholdPct: 0.5,
        tlhEnabled: true,
        avoidTaxableGains: true,
      },
      asOfDate: "2026-06-20",
    });

    // AAPL MUST NOT be TLH-sold (would deplete older manual $50 lots via Alpaca FIFO!)
    expect(plan.orders.some((o) => o.ticker === "AAPL" && o.action === "SELL")).toBe(false);
    // MSFT (sleeve-only) harvests cleanly!
    expect(plan.orders.some((o) => o.ticker === "MSFT" && o.action === "SELL")).toBe(true);
  });

  it("tracks sleeve cash balance across buys, sells, and budget top-ups cleanly", () => {
    const afterBuy = applySleeveTradesToCashBalance(25000, 24950, 0);
    expect(afterBuy).toBe(50);

    const afterTlhSwap = applySleeveTradesToCashBalance(afterBuy, 2000, 2000);
    expect(afterTlhSwap).toBe(50);

    const toppedUp = adjustSleeveBudget(25000, afterTlhSwap, 30000);
    expect(toppedUp).toEqual({ cashBudgetUsd: 30000, cashBalanceUsd: 5050 });
  });
});
