/**
 * Offline Seed Baskets & Weight Normalization Utilities.
 * Used strictly as an offline fallback when live market-cap feeds are unreachable.
 */

import type { Benchmark, IndexConstituent } from "./types";

export const DEFAULT_SEED_WEIGHTS: Record<Benchmark, IndexConstituent[]> = {
  US100: [
    { ticker: "AAPL", companyName: "Apple Inc.", sector: "Technology", targetWeight: 0.088 },
    { ticker: "NVDA", companyName: "NVIDIA Corp.", sector: "Technology", targetWeight: 0.084 },
    { ticker: "MSFT", companyName: "Microsoft Corp.", sector: "Technology", targetWeight: 0.081 },
    { ticker: "AMZN", companyName: "Amazon.com Inc.", sector: "Consumer Discretionary", targetWeight: 0.056 },
    { ticker: "AVGO", companyName: "Broadcom Inc.", sector: "Technology", targetWeight: 0.049 },
    { ticker: "META", companyName: "Meta Platforms Inc.", sector: "Communication Services", targetWeight: 0.044 },
    { ticker: "TSLA", companyName: "Tesla Inc.", sector: "Consumer Discretionary", targetWeight: 0.039 },
    { ticker: "GOOGL", companyName: "Alphabet Inc. Class A", sector: "Communication Services", targetWeight: 0.056 },
    { ticker: "COST", companyName: "Costco Wholesale Corp.", sector: "Consumer Staples", targetWeight: 0.026 },
    { ticker: "NFLX", companyName: "Netflix Inc.", sector: "Communication Services", targetWeight: 0.025 },
    { ticker: "WMT", companyName: "Walmart Inc.", sector: "Consumer Staples", targetWeight: 0.024 },
    { ticker: "AMD", companyName: "Advanced Micro Devices Inc.", sector: "Technology", targetWeight: 0.022 },
    { ticker: "PLTR", companyName: "Palantir Technologies Inc.", sector: "Technology", targetWeight: 0.019 },
    { ticker: "TMUS", companyName: "T-Mobile US Inc.", sector: "Communication Services", targetWeight: 0.018 },
    { ticker: "CSCO", companyName: "Cisco Systems Inc.", sector: "Technology", targetWeight: 0.017 },
    { ticker: "LIN", companyName: "Linde plc", sector: "Materials", targetWeight: 0.016 },
    { ticker: "PEP", companyName: "PepsiCo Inc.", sector: "Consumer Staples", targetWeight: 0.015 },
    { ticker: "INTU", companyName: "Intuit Inc.", sector: "Technology", targetWeight: 0.0145 },
    { ticker: "ISRG", companyName: "Intuitive Surgical Inc.", sector: "Healthcare", targetWeight: 0.014 },
    { ticker: "TXN", companyName: "Texas Instruments Inc.", sector: "Technology", targetWeight: 0.0135 },
    { ticker: "BKNG", companyName: "Booking Holdings Inc.", sector: "Consumer Discretionary", targetWeight: 0.013 },
    { ticker: "QCOM", companyName: "QUALCOMM Inc.", sector: "Technology", targetWeight: 0.0125 },
    { ticker: "AMGN", companyName: "Amgen Inc.", sector: "Healthcare", targetWeight: 0.012 },
    { ticker: "ADBE", companyName: "Adobe Inc.", sector: "Technology", targetWeight: 0.0115 },
  ],
  US500: [
    { ticker: "AAPL", companyName: "Apple Inc.", sector: "Technology", targetWeight: 0.071 },
    { ticker: "NVDA", companyName: "NVIDIA Corp.", sector: "Technology", targetWeight: 0.068 },
    { ticker: "MSFT", companyName: "Microsoft Corp.", sector: "Technology", targetWeight: 0.064 },
    { ticker: "AMZN", companyName: "Amazon.com Inc.", sector: "Consumer Discretionary", targetWeight: 0.041 },
    { ticker: "META", companyName: "Meta Platforms Inc.", sector: "Communication Services", targetWeight: 0.028 },
    { ticker: "GOOGL", companyName: "Alphabet Inc. Class A", sector: "Communication Services", targetWeight: 0.042 },
    { ticker: "AVGO", companyName: "Broadcom Inc.", sector: "Technology", targetWeight: 0.022 },
    { ticker: "BRK.B", companyName: "Berkshire Hathaway Inc.", sector: "Financial Services", targetWeight: 0.0185 },
    { ticker: "TSLA", companyName: "Tesla Inc.", sector: "Consumer Discretionary", targetWeight: 0.018 },
    { ticker: "JPM", companyName: "JPMorgan Chase & Co.", sector: "Financial Services", targetWeight: 0.0155 },
    { ticker: "LLY", companyName: "Eli Lilly and Co.", sector: "Healthcare", targetWeight: 0.0145 },
    { ticker: "V", companyName: "Visa Inc.", sector: "Financial Services", targetWeight: 0.0125 },
    { ticker: "UNH", companyName: "UnitedHealth Group Inc.", sector: "Healthcare", targetWeight: 0.012 },
    { ticker: "XOM", companyName: "Exxon Mobil Corp.", sector: "Energy", targetWeight: 0.0115 },
    { ticker: "MA", companyName: "Mastercard Inc.", sector: "Financial Services", targetWeight: 0.0105 },
    { ticker: "WMT", companyName: "Walmart Inc.", sector: "Consumer Staples", targetWeight: 0.01 },
    { ticker: "COST", companyName: "Costco Wholesale Corp.", sector: "Consumer Staples", targetWeight: 0.0095 },
    { ticker: "PG", companyName: "Procter & Gamble Co.", sector: "Consumer Staples", targetWeight: 0.0085 },
    { ticker: "HD", companyName: "Home Depot Inc.", sector: "Consumer Discretionary", targetWeight: 0.0082 },
    { ticker: "JNJ", companyName: "Johnson & Johnson", sector: "Healthcare", targetWeight: 0.008 },
    { ticker: "ORCL", companyName: "Oracle Corp.", sector: "Technology", targetWeight: 0.0078 },
    { ticker: "ABBV", companyName: "AbbVie Inc.", sector: "Healthcare", targetWeight: 0.0075 },
    { ticker: "BAC", companyName: "Bank of America Corp.", sector: "Financial Services", targetWeight: 0.0072 },
    { ticker: "NFLX", companyName: "Netflix Inc.", sector: "Communication Services", targetWeight: 0.007 },
  ],
};

export function normalizeConstituents(items: IndexConstituent[]): IndexConstituent[] {
  const sum = items.reduce((acc, c) => acc + Math.max(0, c.targetWeight), 0);
  if (sum <= 0) return [];
  return items.map((c) => ({
    ...c,
    ticker: c.ticker.trim().toUpperCase(),
    targetWeight: Math.max(0, c.targetWeight) / sum,
  }));
}

/** Normalized offline fallback constituent baskets for Electron & seed API responses. */
export const BUILTIN_CONSTITUENTS: Record<Benchmark, IndexConstituent[]> = {
  US100: normalizeConstituents(DEFAULT_SEED_WEIGHTS.US100),
  US500: normalizeConstituents(DEFAULT_SEED_WEIGHTS.US500),
};

export function currentQuarterLabel(now: Date = new Date()): string {
  const q = Math.floor(now.getUTCMonth() / 3) + 1;
  return `${now.getUTCFullYear()}-Q${q}`;
}

/** Normalize share-class delimiters (BRK-B / BRK/B -> BRK.B) for broker APIs. */
export function normalizeTickerForAlpaca(ticker: string): string {
  return ticker.trim().toUpperCase().replace(/[/-]/g, ".");
}

/** Normalize weights to sum to 1.0, optionally applying modified cap weighting. */
export function capAndNormalizeWeights(
  rawWeights: Record<string, number>,
  maxSingleWeight?: number
): Record<string, number> {
  const clean: Record<string, number> = {};
  let total = 0;
  for (const [k, v] of Object.entries(rawWeights)) {
    const val = Number(v);
    if (Number.isFinite(val) && val > 0) {
      clean[k] = val;
      total += val;
    }
  }
  if (total <= 0) return {};

  const w: Record<string, number> = {};
  for (const [k, v] of Object.entries(clean)) {
    w[k] = v / total;
  }

  if (maxSingleWeight && maxSingleWeight > 0) {
    for (let iter = 0; iter < 8; iter++) {
      let excess = 0;
      const uncapped: string[] = [];
      let uncappedSum = 0;
      for (const [k, v] of Object.entries(w)) {
        if (v > maxSingleWeight) {
          excess += v - maxSingleWeight;
        } else if (v < maxSingleWeight) {
          uncapped.push(k);
          uncappedSum += v;
        }
      }
      if (excess <= 1e-8 || uncapped.length === 0 || uncappedSum <= 0) break;

      for (const k of Object.keys(w)) {
        if (w[k] > maxSingleWeight) {
          w[k] = maxSingleWeight;
        } else {
          w[k] += excess * (w[k] / uncappedSum);
        }
      }
    }
    const finalSum = Object.values(w).reduce((a, b) => a + b, 0);
    if (finalSum > 0) {
      for (const k of Object.keys(w)) {
        w[k] /= finalSum;
      }
    }
  }
  return w;
}
