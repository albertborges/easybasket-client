/**
 * Live Public US Equity Market-Cap Data Feeds (Clean-Room, Zero Proprietary Index Scraping).
 *
 * Resolution chain:
 *   1. Custom JSON feed (`EASYBASKET_MARKET_CAP_FEED_URL`) if configured.
 *   2. Cloud-friendly TradingView public US equity market-cap scanner.
 *   3. Public NYSE + Nasdaq exchange market-cap screener backup.
 */

import { validateBenchmark } from "./drift";
import type { Benchmark, IndexConstituent } from "./types";

export const INDEX_SYNC_USER_AGENT = "EasyBasketIndexSync/1.0 (+https://easybasket.io)";

export const PUBLIC_TRADINGVIEW_SCANNER_URL =
  "https://scanner.tradingview.com/america/scan";

export const PUBLIC_EXCHANGE_SCREENER_BASE =
  "https://api.nasdaq.com/api/screener/stocks";

export type IndexFetchSource =
  | "CUSTOM_FEED"
  | "TRADINGVIEW_SCANNER"
  | "NASDAQ_SCREENER"
  | "OFFLINE_SEED";

export interface IndexFetchResult {
  benchmark: Benchmark;
  constituents: IndexConstituent[];
  source: IndexFetchSource;
  isFallback: boolean;
  errors: string[];
}

export interface MarketCapCandidate {
  ticker: string;
  companyName: string;
  sector?: string;
  exchange?: string;
  country?: string;
  subtype?: string;
  marketCapUsd: number;
}

export interface MarketCapUniverseResult {
  universe: MarketCapCandidate[];
  source: Exclude<IndexFetchSource, "OFFLINE_SEED"> | "NONE";
  errors: string[];
}

export function minRequiredConstituents(benchmark: string): number {
  const b = validateBenchmark(benchmark);
  return b === "US500" ? 200 : 50;
}

export function normalizeSectorName(raw: string | undefined): string {
  const s = (raw || "").trim();
  if (!s) return "";
  const lower = s.toLowerCase();
  if (lower.includes("technology")) return "Technology";
  if (lower.includes("health")) return "Healthcare";
  if (lower === "finance" || lower.includes("financ")) return "Financial Services";
  if (lower.includes("real estate")) return "Real Estate";
  if (lower.includes("energy minerals") || lower === "energy") return "Energy";
  if (lower.includes("communications") || lower.includes("communication")) return "Communication Services";
  if (lower.includes("consumer non-durables") || lower.includes("consumer defensive")) return "Consumer Staples";
  if (
    lower.includes("consumer durables") ||
    lower.includes("retail trade") ||
    lower.includes("consumer services") ||
    lower.includes("consumer cyclical")
  ) {
    return "Consumer Discretionary";
  }
  if (
    lower.includes("producer manufacturing") ||
    lower.includes("transportation") ||
    lower.includes("industrial") ||
    lower.includes("commercial services") ||
    lower.includes("distribution services")
  ) {
    return "Industrials";
  }
  if (lower.includes("process industries") || lower.includes("non-energy minerals") || lower.includes("material")) {
    return "Materials";
  }
  if (lower.includes("utilit")) return "Utilities";
  return s;
}

interface RawScreenerRow {
  symbol?: string;
  name?: string;
  marketCap?: string | number;
  country?: string;
  sector?: string;
}

export async function fetchTradingViewMarketCapUniverse(
  exchanges: Array<"NASDAQ" | "NYSE">,
  timeoutMs: number
): Promise<MarketCapCandidate[]> {
  const resp = await fetch(PUBLIC_TRADINGVIEW_SCANNER_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": INDEX_SYNC_USER_AGENT,
      Accept: "application/json",
    },
    body: JSON.stringify({
      filter: [
        { left: "type", operation: "equal", right: "stock" },
        { left: "subtype", operation: "in_range", right: ["common", "foreign-issuer", "reit"] },
        { left: "exchange", operation: "in_range", right: exchanges },
        { left: "market_cap_basic", operation: "nempty" },
      ],
      options: { lang: "en" },
      markets: ["america"],
      symbols: { query: { types: [] }, tickers: [] },
      columns: ["name", "description", "market_cap_basic", "exchange", "sector", "country", "subtype"],
      sort: { sortBy: "market_cap_basic", sortOrder: "desc" },
      range: [0, 2000],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) {
    throw new Error(`TradingView scanner HTTP ${resp.status}`);
  }
  const payload = (await resp.json()) as {
    data?: Array<{ d?: Array<string | number | null> }>;
  };
  const rows = payload?.data || [];
  const out: MarketCapCandidate[] = [];
  for (const row of rows) {
    const d = row.d;
    if (!d || d.length < 7) continue;
    const ticker = String(d[0] || "").trim();
    const companyName = String(d[1] || ticker).trim();
    const mcap = Number(d[2]);
    const exchange = String(d[3] || "").trim().toUpperCase();
    const sector = normalizeSectorName(String(d[4] || ""));
    const country = String(d[5] || "").trim();
    const subtype = String(d[6] || "").trim().toLowerCase();
    if (!ticker || !Number.isFinite(mcap) || mcap <= 0) continue;
    out.push({
      ticker,
      companyName,
      sector,
      exchange,
      country,
      subtype,
      marketCapUsd: mcap,
    });
  }
  return out;
}

export async function fetchPublicExchangeScreener(
  exchange: "NASDAQ" | "NYSE",
  timeoutMs: number
): Promise<MarketCapCandidate[]> {
  const url = `${PUBLIC_EXCHANGE_SCREENER_BASE}?tableonly=true&limit=5000&exchange=${exchange}&download=true`;
  const resp = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; EasyBasketIndexSync/1.0)",
      Accept: "application/json, text/plain, */*",
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) {
    throw new Error(`Exchange screener HTTP ${resp.status} for ${exchange}`);
  }
  const payload = (await resp.json()) as { data?: { rows?: RawScreenerRow[] } };
  const rows = payload?.data?.rows || [];
  const out: MarketCapCandidate[] = [];

  for (const r of rows) {
    const mcap = Number(String(r.marketCap ?? "").replace(/[^0-9.]/g, ""));
    if (!r.symbol || !Number.isFinite(mcap) || mcap <= 0) continue;
    out.push({
      ticker: r.symbol,
      companyName: r.name || r.symbol,
      sector: normalizeSectorName(r.sector || ""),
      exchange,
      country: r.country || "",
      marketCapUsd: mcap,
    });
  }
  return out;
}

export async function fetchMarketCapUniverseWithMeta(
  benchmark: string,
  timeoutMs = 20_000
): Promise<MarketCapUniverseResult> {
  const b = validateBenchmark(benchmark);
  const minRequired = minRequiredConstituents(b);
  const errors: string[] = [];
  const feedUrl = process.env.EASYBASKET_MARKET_CAP_FEED_URL?.trim();

  if (feedUrl) {
    try {
      const resp = await fetch(feedUrl, {
        headers: { "User-Agent": INDEX_SYNC_USER_AGENT, Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!resp.ok) {
        errors.push(`CUSTOM_FEED: HTTP ${resp.status}`);
      } else {
        const payload = (await resp.json()) as
          | MarketCapCandidate[]
          | { equities?: MarketCapCandidate[] };
        const list = Array.isArray(payload) ? payload : payload.equities || [];
        if (list.length >= minRequired) {
          return { universe: list, source: "CUSTOM_FEED", errors };
        }
        errors.push(`CUSTOM_FEED: returned ${list.length} raw candidates (< ${minRequired} required)`);
      }
    } catch (err) {
      errors.push(`CUSTOM_FEED: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const exchanges: Array<"NASDAQ" | "NYSE"> = b === "US500" ? ["NASDAQ", "NYSE"] : ["NASDAQ"];

  try {
    const universe = await fetchTradingViewMarketCapUniverse(exchanges, timeoutMs);
    if (universe.length >= minRequired) {
      return { universe, source: "TRADINGVIEW_SCANNER", errors };
    }
    errors.push(`TRADINGVIEW_SCANNER: returned ${universe.length} raw candidates (< ${minRequired} required)`);
  } catch (err) {
    errors.push(`TRADINGVIEW_SCANNER: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const batches = await Promise.all(
      exchanges.map((ex) => fetchPublicExchangeScreener(ex, timeoutMs))
    );
    const universe = batches.flat();
    if (universe.length >= minRequired) {
      return { universe, source: "NASDAQ_SCREENER", errors };
    }
    errors.push(`NASDAQ_SCREENER: returned ${universe.length} raw candidates (< ${minRequired} required)`);
  } catch (err) {
    errors.push(`NASDAQ_SCREENER: ${err instanceof Error ? err.message : String(err)}`);
  }

  return { universe: [], source: "NONE", errors };
}
