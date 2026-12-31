import { describe, expect, it } from "vitest";
import {
  buildMarketCapBasket,
  capAndNormalizeWeights,
  currentQuarterLabel,
  diffConstituents,
  normalizeTickerForAlpaca,
  reweightExistingConstituents,
} from "../src";

describe("Clean-Room Rules-Based Index Sync & Constituent Diffing", () => {
  it("computes quarter labels and normalizes tickers including slashes and dashes", () => {
    expect(currentQuarterLabel(new Date("2026-03-21T00:00:00Z"))).toBe("2026-Q1");
    expect(currentQuarterLabel(new Date("2026-06-22T00:00:00Z"))).toBe("2026-Q2");
    expect(currentQuarterLabel(new Date("2026-12-25T00:00:00Z"))).toBe("2026-Q4");
    expect(normalizeTickerForAlpaca("brk-b")).toBe("BRK.B");
    expect(normalizeTickerForAlpaca("BRK/B")).toBe("BRK.B");
  });

  it("builds clean-room US500 and US100 baskets: deduplicates dual-class, filters financials/ADRs/preferreds", () => {
    const universe = [
      { ticker: "AAPL", companyName: "Apple Inc. Common Stock", sector: "Technology", exchange: "NASDAQ", country: "United States", marketCapUsd: 3_500_000_000_000 },
      { ticker: "GOOG", companyName: "Alphabet Inc. Class C", sector: "Technology", exchange: "NASDAQ", country: "United States", marketCapUsd: 3_550_000_000_000 },
      { ticker: "GOOGL", companyName: "Alphabet Inc. Class A", sector: "Technology", exchange: "NASDAQ", country: "United States", marketCapUsd: 3_600_000_000_000 },
      { ticker: "NVDA", companyName: "NVIDIA Corp.", sector: "Technology", exchange: "NASDAQ", country: "United States", marketCapUsd: 3_300_000_000_000 },
      { ticker: "TSM", companyName: "Taiwan Semiconductor American Depositary Shares", sector: "Technology", exchange: "NYSE", country: "Taiwan", marketCapUsd: 1_800_000_000_000 },
      { ticker: "BRK/A", companyName: "Berkshire Hathaway Inc.", sector: "", exchange: "NYSE", country: "United States", marketCapUsd: 1_297_000_000_000 },
      { ticker: "BRK/B", companyName: "Berkshire Hathaway Inc.", sector: "", exchange: "NYSE", country: "United States", marketCapUsd: 1_296_000_000_000 },
      { ticker: "JPM", companyName: "JPMorgan Chase", sector: "Finance", exchange: "NYSE", country: "United States", marketCapUsd: 827_000_000_000 },
      { ticker: "JPM^D", companyName: "JPMorgan Preferred Stock", sector: "Finance", exchange: "NYSE", country: "United States", marketCapUsd: 500_000_000_000 },
      { ticker: "COIN", companyName: "Coinbase Global Inc.", sector: "Finance", exchange: "NASDAQ", country: "United States", marketCapUsd: 50_000_000_000 },
      { ticker: "MSFT", companyName: "Microsoft Corp.", sector: "Technology", exchange: "NASDAQ", country: "United States", marketCapUsd: 3_100_000_000_000 },
    ];

    // US500: excludes foreign ADR TSM, preferred JPM^D, and deduplicates GOOG/GOOGL -> GOOGL & BRK.A/BRK.B -> BRK.B
    const us500 = buildMarketCapBasket(universe, "US500");
    expect(us500.map((c) => c.ticker)).toEqual(["GOOGL", "AAPL", "NVDA", "MSFT", "BRK.B", "JPM", "COIN"]);
    expect(us500.reduce((s, c) => s + c.targetWeight, 0)).toBeCloseTo(1, 5);

    // US100: NASDAQ non-financial only (excludes COIN, JPM, BRK.B, TSM), deduplicated GOOGL
    const us100 = buildMarketCapBasket(universe, "US100");
    expect(us100.map((c) => c.ticker)).toEqual(["GOOGL", "AAPL", "NVDA", "MSFT"]);
  });

  it("caps and normalizes weights cleanly to sum to 1.0", () => {
    const raw = { AAPL: 0.4, NVDA: 0.35, MSFT: 0.15, AMZN: 0.05, META: 0.05 };
    const w = capAndNormalizeWeights(raw, 0.3);
    const sum = Object.values(w).reduce((a, b) => a + b, 0);
    expect(Math.abs(sum - 1.0)).toBeLessThan(1e-6);
    expect(Math.max(...Object.values(w))).toBeLessThanOrEqual(0.300001);
  });

  it("detects ADDED, REMOVED, and WEIGHT_SHIFT changes accurately", () => {
    const prev = { AAPL: 0.08, CHTR: 0.005, NVDA: 0.07, PEP: 0.015 };
    const curr = { AAPL: 0.081, CRWV: 0.008, NVDA: 0.095, PEP: 0.015 };
    const changes = diffConstituents(prev, curr, 0.005);
    const keys = new Set(changes.map((c) => `${c.changeType}:${c.ticker}`));

    expect(keys.has("ADDED:CRWV")).toBe(true);
    expect(keys.has("REMOVED:CHTR")).toBe(true);
    expect(keys.has("WEIGHT_SHIFT:NVDA")).toBe(true);
    expect(keys.has("WEIGHT_SHIFT:AAPL")).toBe(false);
  });

  it("reweightExistingConstituents floats weights daily without adding or removing quarterly members", () => {
    const existing = [
      { ticker: "AAPL", companyName: "Apple", sector: "Technology", targetWeight: 0.5 },
      { ticker: "NVDA", companyName: "NVIDIA", sector: "Technology", targetWeight: 0.3 },
      { ticker: "SMALL", companyName: "SmallCo", sector: "Technology", targetWeight: 0.2 },
    ];
    // Even though NONMEMBER has a huge market cap, WEIGHTS_ONLY must NOT add it or remove SMALL!
    const liveUniverse = [
      { ticker: "AAPL", companyName: "Apple Inc.", sector: "Technology", exchange: "NASDAQ", country: "United States", marketCapUsd: 100 },
      { ticker: "NVDA", companyName: "NVIDIA Corp.", sector: "Technology", exchange: "NASDAQ", country: "United States", marketCapUsd: 300 },
      { ticker: "SMALL", companyName: "SmallCo Inc.", sector: "Technology", exchange: "NASDAQ", country: "United States", marketCapUsd: 100 },
      { ticker: "NONMEMBER", companyName: "HugeNewCo", sector: "Technology", exchange: "NASDAQ", country: "United States", marketCapUsd: 900 },
    ];

    const res = reweightExistingConstituents(existing, liveUniverse, "US500");
    expect(res.matchRatio).toBe(1);
    expect(res.constituents.map((c) => c.ticker).sort()).toEqual(["AAPL", "NVDA", "SMALL"]);
    const byTicker = Object.fromEntries(res.constituents.map((c) => [c.ticker, c.targetWeight]));
    expect(byTicker.NVDA).toBeCloseTo(0.6, 5);
    expect(byTicker.AAPL).toBeCloseTo(0.2, 5);
    expect(byTicker.SMALL).toBeCloseTo(0.2, 5);

    // Reject degraded feeds (< 80% matched)
    const degraded = reweightExistingConstituents(existing, liveUniverse.slice(0, 1), "US500");
    expect(degraded.constituents).toEqual([]);
    expect(degraded.matchRatio).toBeLessThan(0.8);
  });
});
