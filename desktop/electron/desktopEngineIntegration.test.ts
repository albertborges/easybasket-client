import { describe, expect, it } from "vitest";
import {
  BUILTIN_CONSTITUENTS,
  WashSaleGuard,
  computePortfolioDrift,
  planRebalanceAndTlh,
} from "@easybasket/engine";

describe("Desktop Integration with Shared @easybasket/engine (US500/US100 + FIFO/HIFO)", () => {
  it("computes drift with per-stock wash-sale statuses for US100 UI rendering", () => {
    const guard = new WashSaleGuard([], 31);
    guard.addLossSale("GOOGL", "2026-04-01", "acct-1", 200);
    guard.addPurchase("NVDA", "2026-04-10", "acct-2");

    const targets = Object.fromEntries(
      BUILTIN_CONSTITUENTS.US100.map((c) => [c.ticker, c.targetWeight])
    );

    const drift = computePortfolioDrift({
      positions: [
        {
          ticker: "GOOG",
          qty: 10,
          marketValue: 1800,
          currentPrice: 180,
          avgEntryPrice: 170,
          unrealizedPl: 100,
          unrealizedPlPct: 0.0588,
        },
        {
          ticker: "NVDA",
          qty: 20,
          marketValue: 2200,
          currentPrice: 110,
          avgEntryPrice: 120,
          unrealizedPl: -200,
          unrealizedPlPct: -0.0833,
        },
      ],
      cash: 6000,
      targetWeights: targets,
      constituents: BUILTIN_CONSTITUENTS.US100,
      washSaleGuard: guard,
      asOfDate: "2026-04-15",
      config: { benchmark: "US100", lotAccountingMethod: "FIFO", driftThresholdPct: 0.025, tlhEnabled: true },
    });

    const googRow = drift.constituents.find((r) => r.ticker === "GOOG");
    const nvdaRow = drift.constituents.find((r) => r.ticker === "NVDA");

    expect(googRow?.washSaleStatus).toBe("BUY_LOCKED");
    expect(nvdaRow?.washSaleStatus).toBe("LOSS_SELL_BLOCKED");
    expect(drift.driftExceedsThreshold).toBe(true);
  });

  it("plans desktop local rebalance & TLH while enforcing wash-sale locks & FIFO lot safety", () => {
    const guard = new WashSaleGuard([], 31);
    guard.addPurchase("NVDA", "2026-04-10", "acct-other");

    const targets = { NVDA: 0.25, AAPL: 0.25, MSFT: 0.25, AVGO: 0.25 };
    const plan = planRebalanceAndTlh({
      accountId: "acct-local",
      positions: [
        { ticker: "NVDA", qty: 100, marketValue: 20000, currentPrice: 200, avgEntryPrice: 250 },
        { ticker: "AAPL", qty: 100, marketValue: 25000, currentPrice: 250, avgEntryPrice: 230 },
        { ticker: "MSFT", qty: 100, marketValue: 27000, currentPrice: 270, avgEntryPrice: 250 },
        { ticker: "AVGO", qty: 100, marketValue: 28000, currentPrice: 280, avgEntryPrice: 260 },
      ],
      cash: 0,
      targetWeights: targets,
      washSaleGuard: guard,
      asOfDate: "2026-04-15",
      config: { benchmark: "US100", lotAccountingMethod: "FIFO", driftThresholdPct: 0.1, tlhEnabled: true },
    });

    expect(plan.orders.some((o) => o.ticker === "NVDA" && o.action === "SELL")).toBe(false);
    expect(plan.rejectedWashSaleOrders.some((r) => r.order.ticker === "NVDA")).toBe(true);
  });
});
