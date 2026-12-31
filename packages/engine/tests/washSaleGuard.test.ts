import { describe, expect, it } from "vitest";
import {
  addDaysIso,
  canonicalGroup,
  MIN_SAFE_BUFFER_DAYS,
  WashSaleGuard,
  type ProposedOrder,
} from "../src";

describe("WashSaleGuard", () => {
  it("rejects unsafe buffer below 31 days", () => {
    expect(() => new WashSaleGuard([], 30)).toThrow(/>= 31/);
    const guard = new WashSaleGuard([], 31);
    expect(guard.bufferDays).toBe(MIN_SAFE_BUFFER_DAYS);
  });

  it("enforces exact 31-day buy lockout boundary", () => {
    const guard = new WashSaleGuard([], 31);
    const saleDate = "2026-03-01";
    guard.addLossSale("NVDA", saleDate, "acct-1", 450);

    // Same day and day 30 are strictly blocked
    expect(guard.canBuy("NVDA", saleDate).allowed).toBe(false);
    expect(guard.canBuy("NVDA", addDaysIso(saleDate, 30)).allowed).toBe(false);

    // Day 31 (April 1) is the first strictly safe day
    expect(guard.canBuy("NVDA", addDaysIso(saleDate, 31)).allowed).toBe(true);
  });

  it("blocks cross-account and dual-class buys (GOOGL->GOOG, BRK.B->BRK.A, SPY->VOO)", () => {
    const guard = new WashSaleGuard([], 31);
    guard.addLossSale("GOOGL", "2026-06-10", "acct-A", 120);

    expect(canonicalGroup("GOOG")).toBe(canonicalGroup("GOOGL"));
    const dec = guard.canBuy("GOOG", "2026-06-25");
    expect(dec.allowed).toBe(false);
    expect(dec.reason).toContain("acct-A");
    expect(dec.expiresOn).toBe("2026-07-11");

    guard.addLossSale("BRK.B", "2026-06-10", "acct-A", 90);
    expect(guard.canBuy("BRK.A", "2026-06-20").allowed).toBe(false);

    guard.addLossSale("SPY", "2026-06-10", "acct-A", 50);
    expect(guard.canBuy("VOO", "2026-06-20").allowed).toBe(false);

    guard.addLossSale("QQQ", "2026-06-10", "acct-A", 50);
    expect(guard.canBuy("QQQM", "2026-06-20").allowed).toBe(false);
  });

  it("enforces bidirectional sell-at-loss lookback guard across accounts", () => {
    const guard = new WashSaleGuard([], 31);
    guard.addPurchase("AMZN", "2026-01-20", "acct-A");

    expect(guard.canSellAtLoss("AMZN", "2026-02-19").allowed).toBe(false); // Day 30 -> blocked
    expect(guard.canSellAtLoss("AMZN", "2026-02-20").allowed).toBe(true);  // Day 31 -> clear
  });

  it("ingests live Alpaca FILL activities to catch external trades", () => {
    const guard = new WashSaleGuard([], 31);
    const asOf = "2026-05-15";
    const externalFills = [
      { symbol: "AAPL", side: "buy", transaction_time: "2026-05-05T14:35:00Z" },
      { symbol: "MSFT", side: "sell", transaction_time: "2026-05-10T15:00:00Z" },
      { symbol: "COST", side: "buy", transaction_time: "2026-03-01T15:00:00Z" },
    ];
    const count = guard.ingestAlpacaFills(externalFills, "acct-ext", asOf);
    expect(count).toBe(2);
    expect(guard.canSellAtLoss("AAPL", asOf).allowed).toBe(false);
    expect(guard.canBuy("MSFT", asOf).allowed).toBe(false);
    expect(guard.canSellAtLoss("COST", asOf).allowed).toBe(true);
  });

  it("validates batches atomically: blocks same-day collisions & allows gain sales", () => {
    const guard = new WashSaleGuard([], 31);
    guard.addPurchase("TSLA", "2026-04-10", "acct-A");
    const asOf = "2026-04-20";

    const orders: ProposedOrder[] = [
      {
        accountId: "acct-A",
        ticker: "GOOGL",
        action: "SELL",
        notionalUsd: 500,
        estimatedQty: 3,
        refPrice: 166.67,
        isLossSale: true,
        estimatedRealizedGlUsd: -60,
        reason: "TLH",
      },
      {
        accountId: "acct-A",
        ticker: "GOOG",
        action: "BUY",
        notionalUsd: 500,
        estimatedQty: 3,
        refPrice: 166.67,
        isLossSale: false,
        estimatedRealizedGlUsd: 0,
        reason: "Replace",
      },
      {
        accountId: "acct-A",
        ticker: "TSLA",
        action: "SELL",
        notionalUsd: 300,
        estimatedQty: 1.5,
        refPrice: 200,
        isLossSale: true,
        estimatedRealizedGlUsd: -30,
        reason: "TLH",
      },
      {
        accountId: "acct-A",
        ticker: "TSLA",
        action: "SELL",
        notionalUsd: 100,
        estimatedQty: 0.5,
        refPrice: 200,
        isLossSale: false,
        estimatedRealizedGlUsd: 15,
        reason: "Gain trim",
      },
      {
        accountId: "acct-A",
        ticker: "NVDA",
        action: "BUY",
        notionalUsd: 500,
        estimatedQty: 4,
        refPrice: 125,
        isLossSale: false,
        estimatedRealizedGlUsd: 0,
        reason: "Replace",
      },
    ];

    const { approved, rejected } = guard.validateOrderBatch(orders, asOf);
    expect(approved.map((o) => `${o.ticker}:${o.action}:${o.isLossSale}`)).toEqual([
      "GOOGL:SELL:true",
      "TSLA:SELL:false",
      "NVDA:BUY:false",
    ]);
    expect(rejected.map((r) => r.order.ticker)).toEqual(["GOOG", "TSLA"]);
  });
});
