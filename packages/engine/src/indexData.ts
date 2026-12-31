/**
 * Clean-Room Rules-Based Index Constituents & Market-Cap Basket Builder.
 *
 * Baskets (independent rules-based market-cap baskets, NOT affiliated with S&P or Nasdaq):
 *   - US500: Top 500 US-domiciled NYSE + Nasdaq equities ranked by live market capitalization.
 *   - US100: Top 100 non-financial Nasdaq-listed equities ranked by live market capitalization
 *            with a 9.5% single-stock weight cap.
 */

import { validateBenchmark } from "./drift";
import {
  INDEX_SYNC_USER_AGENT,
  PUBLIC_EXCHANGE_SCREENER_BASE,
  PUBLIC_TRADINGVIEW_SCANNER_URL,
  fetchMarketCapUniverseWithMeta,
  fetchPublicExchangeScreener,
  fetchTradingViewMarketCapUniverse,
  minRequiredConstituents,
  type IndexFetchResult,
  type IndexFetchSource,
  type MarketCapCandidate,
  type MarketCapUniverseResult,
} from "./marketCapFeeds";
import {
  BUILTIN_CONSTITUENTS,
  DEFAULT_SEED_WEIGHTS,
  capAndNormalizeWeights,
  currentQuarterLabel,
  normalizeConstituents,
  normalizeTickerForAlpaca,
} from "./seedBaskets";
import type { Benchmark, IndexChangeItem, IndexConstituent } from "./types";
import { canonicalGroup } from "./washSaleGuard";

export {
  BUILTIN_CONSTITUENTS,
  DEFAULT_SEED_WEIGHTS,
  INDEX_SYNC_USER_AGENT,
  PUBLIC_EXCHANGE_SCREENER_BASE,
  PUBLIC_TRADINGVIEW_SCANNER_URL,
  capAndNormalizeWeights,
  currentQuarterLabel,
  fetchMarketCapUniverseWithMeta,
  minRequiredConstituents,
  normalizeConstituents,
  normalizeTickerForAlpaca,
  type IndexFetchResult,
  type IndexFetchSource,
  type MarketCapCandidate,
  type MarketCapUniverseResult,
};

const PREFERRED_DUAL_CLASS: Record<string, string> = {
  "GROUP:ALPHABET": "GOOGL",
  "GROUP:BERKSHIRE": "BRK.B",
  "GROUP:FOX": "FOXA",
  "GROUP:NEWS_CORP": "NWSA",
  "GROUP:BROWN_FORMAN": "BF.B",
  "GROUP:UNDER_ARMOUR": "UAA",
  "GROUP:LIBERTY_GLOBAL": "LBTYK",
};

const EXCLUDED_SECURITY_NAME_RE =
  /\b(warrant|warrants|right|rights|unit|units|preferred|debenture|subordinated notes|senior notes|etf|exchange traded)\b/i;

const ADR_NAME_RE = /\b(american depositary|adr|ads)\b/i;

/**
 * Clean-room rules-based market-cap basket constructor (zero proprietary index dependency).
 * Deduplicates dual-class equities (e.g. GOOG/GOOGL, BRK.A/BRK.B) and strips preferreds/ETFs/ADRs.
 */
export function buildMarketCapBasket(
  universe: MarketCapCandidate[],
  benchmark: Benchmark
): IndexConstituent[] {
  const b = validateBenchmark(benchmark);
  const limit = b === "US500" ? 500 : 100;
  const maxSingleWeight = b === "US100" ? 0.095 : undefined;

  const byGroup = new Map<string, MarketCapCandidate>();

  for (const c of universe) {
    if (!c.ticker || !Number.isFinite(c.marketCapUsd) || c.marketCapUsd <= 0) continue;
    if (c.ticker.includes("^")) continue;
    const t = normalizeTickerForAlpaca(c.ticker);
    if (!/^[A-Z]{1,5}(\.[A-Z])?$/.test(t)) continue;

    const name = (c.companyName || "").trim();
    if (EXCLUDED_SECURITY_NAME_RE.test(name)) continue;

    if (b === "US500") {
      if (c.country && c.country.trim().toLowerCase() !== "united states") continue;
      if (c.subtype && c.subtype.trim().toLowerCase() === "foreign-issuer") continue;
      if (ADR_NAME_RE.test(name)) continue;
    } else {
      const sec = (c.sector || "").trim().toLowerCase();
      if (!sec || sec.includes("financ") || sec.includes("real estate")) continue;
      if (c.subtype && c.subtype.trim().toLowerCase() === "reit") continue;
      if (c.exchange && !c.exchange.toUpperCase().includes("NASDAQ")) continue;
    }

    const grp = canonicalGroup(t);
    const preferred = PREFERRED_DUAL_CLASS[grp];
    const existing = byGroup.get(grp);

    if (!existing) {
      byGroup.set(grp, { ...c, ticker: t });
    } else if (preferred && t === preferred) {
      byGroup.set(grp, { ...c, ticker: t });
    } else if ((!preferred || existing.ticker !== preferred) && c.marketCapUsd > existing.marketCapUsd) {
      byGroup.set(grp, { ...c, ticker: t });
    }
  }

  const ranked = Array.from(byGroup.values())
    .sort((a, bItem) => bItem.marketCapUsd - a.marketCapUsd)
    .slice(0, limit);

  if (ranked.length === 0) return [];

  const rawWeights: Record<string, number> = {};
  for (const item of ranked) {
    rawWeights[item.ticker] = item.marketCapUsd;
  }
  const normW = capAndNormalizeWeights(rawWeights, maxSingleWeight);

  return ranked.map((item) => ({
    ticker: item.ticker,
    companyName: item.companyName || item.ticker,
    sector: item.sector || "Other",
    targetWeight: Math.round(normW[item.ticker] * 1e7) / 1e7,
    marketCapUsd: Math.round(item.marketCapUsd),
  }));
}

/** Detect ADDED, REMOVED, and significant WEIGHT_SHIFT events between snapshots. */
export function diffConstituents(
  previous: Record<string, number>,
  updated: Record<string, number>,
  weightShiftThreshold = 0.0025
): IndexChangeItem[] {
  const changes: IndexChangeItem[] = [];
  const prevKeys = new Set(Object.keys(previous));
  const newKeys = new Set(Object.keys(updated));

  for (const t of Array.from(newKeys).filter((k) => !prevKeys.has(k)).sort()) {
    changes.push({
      changeType: "ADDED",
      ticker: t,
      previousWeight: null,
      newWeight: Math.round(updated[t] * 1e7) / 1e7,
    });
  }

  for (const t of Array.from(prevKeys).filter((k) => !newKeys.has(k)).sort()) {
    changes.push({
      changeType: "REMOVED",
      ticker: t,
      previousWeight: Math.round(previous[t] * 1e7) / 1e7,
      newWeight: null,
    });
  }

  for (const t of Array.from(prevKeys).filter((k) => newKeys.has(k)).sort()) {
    if (Math.abs(updated[t] - previous[t]) >= weightShiftThreshold) {
      changes.push({
        changeType: "WEIGHT_SHIFT",
        ticker: t,
        previousWeight: Math.round(previous[t] * 1e7) / 1e7,
        newWeight: Math.round(updated[t] * 1e7) / 1e7,
      });
    }
  }
  return changes;
}

/**
 * Daily floating-weight refresh: keeps the exact quarterly membership (0 additions, 0 removals)
 * while recomputing target weights from today's live market caps (with 9.5% cap for US100).
 */
export function reweightExistingConstituents(
  existing: IndexConstituent[],
  universe: MarketCapCandidate[],
  benchmark: string
): { constituents: IndexConstituent[]; matchedCount: number; matchRatio: number } {
  const b = validateBenchmark(benchmark);
  const maxSingleWeight = b === "US100" ? 0.095 : undefined;
  if (existing.length === 0 || universe.length === 0) {
    return { constituents: [], matchedCount: 0, matchRatio: 0 };
  }

  const byTicker = new Map<string, MarketCapCandidate>();
  const byGroup = new Map<string, MarketCapCandidate>();
  for (const c of universe) {
    if (!c.ticker || !Number.isFinite(c.marketCapUsd) || c.marketCapUsd <= 0) continue;
    const t = normalizeTickerForAlpaca(c.ticker);
    const prevT = byTicker.get(t);
    if (!prevT || c.marketCapUsd > prevT.marketCapUsd) {
      byTicker.set(t, { ...c, ticker: t });
    }
    const grp = canonicalGroup(t);
    const prevG = byGroup.get(grp);
    if (!prevG || c.marketCapUsd > prevG.marketCapUsd) {
      byGroup.set(grp, { ...c, ticker: t });
    }
  }

  let matchedCount = 0;
  let matchedMcapSum = 0;
  let matchedPriorWeightSum = 0;
  const matchedEntries: Array<{
    existing: IndexConstituent;
    live: MarketCapCandidate | null;
    priorWeight: number;
  }> = [];

  for (const item of existing) {
    const t = normalizeTickerForAlpaca(item.ticker);
    const live = byTicker.get(t) ?? byGroup.get(canonicalGroup(t)) ?? null;
    const priorWeight = Math.max(Number(item.targetWeight) || 0, 1e-6);
    if (live) {
      matchedCount += 1;
      matchedMcapSum += live.marketCapUsd;
      matchedPriorWeightSum += priorWeight;
    }
    matchedEntries.push({ existing: { ...item, ticker: t }, live, priorWeight });
  }

  const matchRatio = matchedCount / existing.length;
  if (matchRatio < 0.8 || matchedMcapSum <= 0 || matchedPriorWeightSum <= 0) {
    return { constituents: [], matchedCount, matchRatio };
  }

  const impliedTotalMcap = matchedMcapSum / matchedPriorWeightSum;
  const rawCaps: Record<string, number> = {};
  const metaByTicker = new Map<
    string,
    { companyName: string; sector: string; marketCapUsd: number | null }
  >();

  for (const entry of matchedEntries) {
    const t = entry.existing.ticker;
    const mcap = entry.live
      ? entry.live.marketCapUsd
      : Math.max(entry.priorWeight * impliedTotalMcap, 1);
    rawCaps[t] = mcap;
    metaByTicker.set(t, {
      companyName: entry.live?.companyName || entry.existing.companyName || t,
      sector: entry.live?.sector || entry.existing.sector || "Other",
      marketCapUsd: entry.live ? Math.round(entry.live.marketCapUsd) : entry.existing.marketCapUsd ?? null,
    });
  }

  const normW = capAndNormalizeWeights(rawCaps, maxSingleWeight);
  const reweighted: IndexConstituent[] = matchedEntries
    .map((entry) => {
      const t = entry.existing.ticker;
      const meta = metaByTicker.get(t)!;
      return {
        ticker: t,
        companyName: meta.companyName,
        sector: meta.sector,
        targetWeight: Math.round((normW[t] || 0) * 1e7) / 1e7,
        marketCapUsd: meta.marketCapUsd,
      };
    })
    .sort((a, bItem) => bItem.targetWeight - a.targetWeight);

  return { constituents: reweighted, matchedCount, matchRatio };
}

export async function refreshExistingIndexWeightsWithMeta(
  existing: IndexConstituent[],
  benchmark: string,
  options?: { timeoutMs?: number }
): Promise<IndexFetchResult> {
  const b = validateBenchmark(benchmark);
  const timeoutMs = options?.timeoutMs ?? 20_000;
  const { universe, source, errors } = await fetchMarketCapUniverseWithMeta(b, timeoutMs);

  if (source === "NONE" || universe.length === 0) {
    return {
      benchmark: b,
      constituents: [],
      source: "OFFLINE_SEED",
      isFallback: true,
      errors: errors.length ? errors : [`No live market-cap universe available for ${b}`],
    };
  }

  const { constituents, matchedCount, matchRatio } = reweightExistingConstituents(
    existing,
    universe,
    b
  );
  if (constituents.length < existing.length || matchRatio < 0.8) {
    return {
      benchmark: b,
      constituents: [],
      source: "OFFLINE_SEED",
      isFallback: true,
      errors: [
        ...errors,
        `${source}: only matched ${matchedCount}/${existing.length} (${(matchRatio * 100).toFixed(1)}%) existing ${b} constituents`,
      ],
    };
  }

  return { benchmark: b, constituents, source, isFallback: false, errors };
}

export async function fetchIndexConstituentsWithMeta(
  benchmark: string,
  options?: { timeoutMs?: number; allowOfflineFallback?: boolean }
): Promise<IndexFetchResult> {
  const b = validateBenchmark(benchmark);
  const timeoutMs = options?.timeoutMs ?? 20_000;
  const allowOfflineFallback = options?.allowOfflineFallback ?? true;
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
        const built = buildMarketCapBasket(list, b);
        if (built.length >= minRequired) {
          return { benchmark: b, constituents: built, source: "CUSTOM_FEED", isFallback: false, errors };
        }
        errors.push(`CUSTOM_FEED: returned ${built.length} (< ${minRequired} required)`);
      }
    } catch (err) {
      errors.push(`CUSTOM_FEED: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const exchanges: Array<"NASDAQ" | "NYSE"> = b === "US500" ? ["NASDAQ", "NYSE"] : ["NASDAQ"];
  try {
    const universe = await fetchTradingViewMarketCapUniverse(exchanges, timeoutMs);
    const built = buildMarketCapBasket(universe, b);
    if (built.length >= minRequired) {
      return { benchmark: b, constituents: built, source: "TRADINGVIEW_SCANNER", isFallback: false, errors };
    }
    errors.push(`TRADINGVIEW_SCANNER: returned ${built.length} (< ${minRequired} required)`);
  } catch (err) {
    errors.push(`TRADINGVIEW_SCANNER: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const batches = await Promise.all(
      exchanges.map((ex) => fetchPublicExchangeScreener(ex, timeoutMs))
    );
    const built = buildMarketCapBasket(batches.flat(), b);
    if (built.length >= minRequired) {
      return { benchmark: b, constituents: built, source: "NASDAQ_SCREENER", isFallback: false, errors };
    }
    errors.push(`NASDAQ_SCREENER: returned ${built.length} (< ${minRequired} required)`);
  } catch (err) {
    errors.push(`NASDAQ_SCREENER: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!allowOfflineFallback) {
    throw new Error(`All live market-cap sources failed for ${b}: ${errors.join(" | ") || "unknown error"}`);
  }

  const seed = DEFAULT_SEED_WEIGHTS[b];
  const norm = capAndNormalizeWeights(Object.fromEntries(seed.map((r) => [r.ticker, r.targetWeight])));
  return {
    benchmark: b,
    constituents: seed.map((r) => ({
      ticker: r.ticker,
      companyName: r.companyName,
      sector: r.sector,
      targetWeight: Math.round(norm[r.ticker] * 1e7) / 1e7,
      marketCapUsd: null,
    })),
    source: "OFFLINE_SEED",
    isFallback: true,
    errors,
  };
}

export async function fetchIndexConstituents(
  benchmark: string,
  timeoutMs = 20_000
): Promise<IndexConstituent[]> {
  const res = await fetchIndexConstituentsWithMeta(benchmark, {
    timeoutMs,
    allowOfflineFallback: true,
  });
  return res.constituents;
}
