/**
 * Authenticated HTTP client for EasyBasket Cloud API & benchmark constituent resolution.
 * Never transmits brokerage API keys except when the user explicitly opts into
 * Cloud Automatic Rebalancing via `accounts:enable-auto-rebalance`.
 */

import {
  BUILTIN_CONSTITUENTS,
  fetchIndexConstituents,
  minRequiredConstituents,
  type Benchmark,
  type IndexConstituent,
} from "@easybasket/engine";
import { getAuthConfig, type AuthSession } from "./cognitoAuth";

let currentSession: AuthSession | null = null;

export function getCurrentSession(): AuthSession | null {
  return currentSession;
}

export function setCurrentSession(session: AuthSession | null): void {
  currentSession = session;
}

export function requireSession(): AuthSession {
  if (!currentSession) {
    throw new Error("You must sign in first.");
  }
  return currentSession;
}

export async function callBackendApi<T>(
  method: string,
  route: string,
  body?: unknown
): Promise<T | null> {
  const cfg = getAuthConfig();
  if (!cfg.apiUrl || !currentSession || currentSession.isLocalDevSession) {
    return null;
  }
  const resp = await fetch(`${cfg.apiUrl}${route}`, {
    method,
    headers: {
      Authorization: `Bearer ${currentSession.idToken}`,
      "Content-Type": "application/json",
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await resp.json()) as Record<string, unknown>;
  if (!resp.ok) {
    throw new Error(String(data.error || `EasyBasket API HTTP ${resp.status}`));
  }
  return data as T;
}

const localLiveBasketCache = new Map<
  Benchmark,
  { constituents: IndexConstituent[]; fetchedAt: number }
>();

export async function fetchIndexConstituentsForBenchmark(
  benchmark: Benchmark
): Promise<{ constituents: IndexConstituent[]; recentChanges: unknown[]; source: string }> {
  const minRequired = minRequiredConstituents(benchmark);
  try {
    const remote = await callBackendApi<{
      constituents: Array<{
        ticker: string;
        company_name: string;
        sector?: string;
        target_weight: number;
      }>;
      recent_changes: unknown[];
    }>("GET", `/indices/${benchmark}`);
    if (remote?.constituents && remote.constituents.length >= minRequired) {
      return {
        constituents: remote.constituents.map((c) => ({
          ticker: c.ticker,
          companyName: c.company_name,
          sector: c.sector || "Other",
          targetWeight: Number(c.target_weight),
        })),
        recentChanges: remote.recent_changes || [],
        source: "AWS_RDS",
      };
    }
    if (remote?.constituents?.length) {
      console.warn(
        `[EasyBasket] Backend RDS returned only ${remote.constituents.length} constituents for ${benchmark} (minimum ${minRequired} required); falling through to live market-cap fetch.`
      );
    }
  } catch {
    // Fall through to live public market-cap feed
  }

  const cached = localLiveBasketCache.get(benchmark);
  if (
    cached &&
    cached.constituents.length >= minRequired &&
    Date.now() - cached.fetchedAt < 6 * 3600 * 1000
  ) {
    return { constituents: cached.constituents, recentChanges: [], source: "LIVE_MARKET_CAP" };
  }
  try {
    const live = await fetchIndexConstituents(benchmark, 15_000);
    if (live.length >= minRequired) {
      localLiveBasketCache.set(benchmark, { constituents: live, fetchedAt: Date.now() });
      return { constituents: live, recentChanges: [], source: "LIVE_MARKET_CAP" };
    }
  } catch {
    // Graceful fallback to offline seed basket
  }

  return {
    constituents: BUILTIN_CONSTITUENTS[benchmark],
    recentChanges: [],
    source: "LOCAL_SEED",
  };
}
