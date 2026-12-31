/**
 * Ironclad Cross-Account IRS Wash-Sale Protection Guard for EasyBasket.
 *
 * IRS Section 1091 disallows a tax loss if the taxpayer acquires a "substantially
 * identical" security within 30 calendar days BEFORE or 30 calendar days AFTER
 * the loss sale (a 61-day window centered on the sale date) across ALL taxable
 * (and IRA) accounts owned by the same taxpayer.
 *
 * EasyBasket enforces an ultra-conservative, strictly deterministic guard:
 *   1. Minimum lockout buffer of 31 calendar days (hard floor >= 31).
 *   2. Cross-account scope across ALL connected Alpaca accounts for a user.
 *   3. Dual-class & substantially-identical ETF canonical group mapping
 *      (e.g. GOOG <-> GOOGL, FOX <-> FOXA, BRK.A <-> BRK.B, SPY <-> VOO <-> IVV).
 *   4. Bidirectional checks:
 *      - Buy lockout: blocks ANY buy in an identical group if ANY loss sale
 *        occurred in that group within the prior `bufferDays`.
 *      - Sell lookback guard: blocks ANY loss sale in an identical group if ANY
 *        purchase occurred in that group within the prior `bufferDays` across
 *        any account (including live Alpaca FILL activities made outside EasyBasket).
 *   5. Same-batch atomic check: forbids buying and loss-selling the same identical
 *      group inside the same execution batch.
 */

import type {
  ActiveLockSummaryRow,
  GuardDecision,
  ProposedOrder,
  RejectedOrder,
  WashSaleLock,
  WashSaleLockSource,
} from "./types";

export const MIN_SAFE_BUFFER_DAYS = 31;

/** Substantially identical securities (dual-class shares & identical-index ETFs) */
export const IDENTICAL_SECURITY_GROUPS: Record<string, string> = {
  // Alphabet Class A / Class C
  GOOG: "GROUP:ALPHABET",
  GOOGL: "GROUP:ALPHABET",
  // Fox Corp Class A / Class B
  FOX: "GROUP:FOX",
  FOXA: "GROUP:FOX",
  // News Corp Class A / Class B
  NWS: "GROUP:NEWS_CORP",
  NWSA: "GROUP:NEWS_CORP",
  // Berkshire Hathaway Class A / Class B
  "BRK.A": "GROUP:BERKSHIRE",
  "BRK.B": "GROUP:BERKSHIRE",
  "BRK-A": "GROUP:BERKSHIRE",
  "BRK-B": "GROUP:BERKSHIRE",
  // Liberty Global / Under Armour / Brown-Forman dual classes
  LBTYA: "GROUP:LIBERTY_GLOBAL",
  LBTYK: "GROUP:LIBERTY_GLOBAL",
  UA: "GROUP:UNDER_ARMOUR",
  UAA: "GROUP:UNDER_ARMOUR",
  "BF.A": "GROUP:BROWN_FORMAN",
  "BF.B": "GROUP:BROWN_FORMAN",
  "BF-A": "GROUP:BROWN_FORMAN",
  "BF-B": "GROUP:BROWN_FORMAN",
  // Identical S&P 500 & Nasdaq-100 ETFs
  SPY: "GROUP:SP500_ETF",
  VOO: "GROUP:SP500_ETF",
  IVV: "GROUP:SP500_ETF",
  SPLG: "GROUP:SP500_ETF",
  QQQ: "GROUP:NDX100_ETF",
  QQQM: "GROUP:NDX100_ETF",
};

const MS_PER_DAY = 86_400_000;

export function canonicalGroup(ticker: string): string {
  const t = (ticker || "").trim().toUpperCase();
  return IDENTICAL_SECURITY_GROUPS[t] ?? t;
}

/** Normalize a Date or ISO string strictly to YYYY-MM-DD in UTC. */
export function toIsoDate(val: Date | string): string {
  if (val instanceof Date) {
    return val.toISOString().slice(0, 10);
  }
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return s;
  }
  const parsed = new Date(s);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid date value: "${val}"`);
  }
  return parsed.toISOString().slice(0, 10);
}

/** Pure UTC calendar-day addition (immune to local DST shifts). */
export function addDaysIso(isoDate: string, days: number): string {
  const d = toIsoDate(isoDate);
  const [y, m, day] = d.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day + days));
  return dt.toISOString().slice(0, 10);
}

/** Exact integer calendar-day difference: (b - a) in days. */
export function diffDaysIso(a: string, b: string): number {
  const [ay, am, ad] = toIsoDate(a).split("-").map(Number);
  const [by, bm, bd] = toIsoDate(b).split("-").map(Number);
  const utcA = Date.UTC(ay, am - 1, ad);
  const utcB = Date.UTC(by, bm - 1, bd);
  return Math.round((utcB - utcA) / MS_PER_DAY);
}

/** Lock is active strictly for triggerDate <= asOf < expiresOn. */
export function isLockActive(lock: WashSaleLock, asOf: Date | string): boolean {
  const d = toIsoDate(asOf);
  return lock.triggerDate <= d && d < lock.expiresOn;
}

export function lockDaysRemaining(lock: WashSaleLock, asOf: Date | string): number {
  const d = toIsoDate(asOf);
  if (!isLockActive(lock, d)) return 0;
  return diffDaysIso(d, lock.expiresOn);
}

export interface RawFillInput {
  symbol?: string;
  side?: string;
  transaction_time?: string;
  filled_at?: string;
  date?: string;
  realized_gain_loss_usd?: number | string | null;
}

export class WashSaleGuard {
  public readonly bufferDays: number;
  private readonly _locks: WashSaleLock[];

  constructor(locks: Iterable<WashSaleLock> = [], bufferDays: number = MIN_SAFE_BUFFER_DAYS) {
    if (bufferDays < MIN_SAFE_BUFFER_DAYS) {
      throw new Error(
        `Wash-sale bufferDays must be >= ${MIN_SAFE_BUFFER_DAYS} calendar days (got ${bufferDays}).`
      );
    }
    this.bufferDays = Math.floor(bufferDays);
    this._locks = Array.from(locks).map((l) => ({
      ...l,
      ticker: l.ticker.trim().toUpperCase(),
      identicalGroup: l.identicalGroup || canonicalGroup(l.ticker),
      triggerDate: toIsoDate(l.triggerDate),
      expiresOn: toIsoDate(l.expiresOn),
      realizedLossUsd: Math.abs(Number(l.realizedLossUsd || 0)),
    }));
  }

  public get locks(): WashSaleLock[] {
    return [...this._locks];
  }

  public addLossSale(
    ticker: string,
    saleDate: Date | string,
    sourceAccountId: string,
    realizedLossUsd = 0,
    source: WashSaleLockSource = "DB"
  ): WashSaleLock {
    const d = toIsoDate(saleDate);
    const t = ticker.trim().toUpperCase();
    const lock: WashSaleLock = {
      ticker: t,
      identicalGroup: canonicalGroup(t),
      lockType: "LOSS_SALE_BUY_LOCK",
      triggerDate: d,
      expiresOn: addDaysIso(d, this.bufferDays),
      sourceAccountId,
      realizedLossUsd: Math.abs(Number(realizedLossUsd || 0)),
      source,
    };
    this._locks.push(lock);
    return lock;
  }

  public addPurchase(
    ticker: string,
    buyDate: Date | string,
    sourceAccountId: string,
    source: WashSaleLockSource = "DB"
  ): WashSaleLock {
    const d = toIsoDate(buyDate);
    const t = ticker.trim().toUpperCase();
    const lock: WashSaleLock = {
      ticker: t,
      identicalGroup: canonicalGroup(t),
      lockType: "RECENT_BUY_SELL_GUARD",
      triggerDate: d,
      expiresOn: addDaysIso(d, this.bufferDays),
      sourceAccountId,
      realizedLossUsd: 0,
      source,
    };
    this._locks.push(lock);
    return lock;
  }

  /**
   * Ingest raw Alpaca FILL activities to catch manual/external trades made outside EasyBasket.
   * - Any BUY fill within the lookback window creates a RECENT_BUY_SELL_GUARD.
   * - Any SELL fill within the lookback window conservatively creates a LOSS_SALE_BUY_LOCK
   *   if realized P&L is unknown or negative (fail-safe).
   */
  public ingestAlpacaFills(
    fills: Iterable<RawFillInput>,
    accountId: string,
    asOf: Date | string
  ): number {
    let added = 0;
    const dAsOf = toIsoDate(asOf);
    const cutoff = addDaysIso(dAsOf, -(this.bufferDays + 2));

    for (const fill of fills) {
      const symbol = (fill.symbol || "").trim().toUpperCase();
      const side = (fill.side || "").trim().toLowerCase();
      const ts = fill.transaction_time || fill.filled_at || fill.date;
      if (!symbol || !side || !ts) continue;

      let d: string;
      try {
        d = toIsoDate(ts);
      } catch {
        continue;
      }
      if (d < cutoff || d > dAsOf) continue;

      if (side === "buy") {
        this.addPurchase(symbol, d, accountId, "ALPACA_FILL");
        added += 1;
      } else if (side === "sell" || side === "sell_short") {
        const rawGl = fill.realized_gain_loss_usd;
        const parsedGl = rawGl === undefined || rawGl === null ? null : Number(rawGl);
        if (parsedGl === null || Number.isNaN(parsedGl) || parsedGl < 0) {
          this.addLossSale(
            symbol,
            d,
            accountId,
            parsedGl !== null && !Number.isNaN(parsedGl) ? Math.abs(parsedGl) : 0,
            "ALPACA_FILL"
          );
          added += 1;
        }
      }
    }
    return added;
  }

  public canBuy(ticker: string, asOf: Date | string): GuardDecision {
    const d = toIsoDate(asOf);
    const t = ticker.trim().toUpperCase();
    const grp = canonicalGroup(t);
    const blocking = this._locks.filter(
      (lk) =>
        lk.lockType === "LOSS_SALE_BUY_LOCK" &&
        lk.identicalGroup === grp &&
        isLockActive(lk, d)
    );
    if (blocking.length > 0) {
      const latestExp = blocking.reduce(
        (max, lk) => (lk.expiresOn > max ? lk.expiresOn : max),
        blocking[0].expiresOn
      );
      const accts = Array.from(new Set(blocking.map((lk) => lk.sourceAccountId))).sort();
      const tickers = Array.from(new Set(blocking.map((lk) => lk.ticker))).sort();
      return {
        allowed: false,
        reason: `WASH-SALE BUY BLOCK: ${t} (group ${grp}) had loss sale(s) in [${tickers.join(", ")}] on account(s) [${accts.join(", ")}]; locked until ${latestExp}.`,
        expiresOn: latestExp,
        blockingLocks: blocking,
      };
    }
    return { allowed: true, reason: "Clear for purchase", blockingLocks: [] };
  }

  public canSellAtLoss(ticker: string, asOf: Date | string): GuardDecision {
    const d = toIsoDate(asOf);
    const t = ticker.trim().toUpperCase();
    const grp = canonicalGroup(t);
    const blocking = this._locks.filter(
      (lk) =>
        lk.lockType === "RECENT_BUY_SELL_GUARD" &&
        lk.identicalGroup === grp &&
        isLockActive(lk, d)
    );
    if (blocking.length > 0) {
      const latestExp = blocking.reduce(
        (max, lk) => (lk.expiresOn > max ? lk.expiresOn : max),
        blocking[0].expiresOn
      );
      const accts = Array.from(new Set(blocking.map((lk) => lk.sourceAccountId))).sort();
      const tickers = Array.from(new Set(blocking.map((lk) => lk.ticker))).sort();
      return {
        allowed: false,
        reason: `WASH-SALE SELL-AT-LOSS BLOCK: ${t} (group ${grp}) had purchase(s) in [${tickers.join(", ")}] on account(s) [${accts.join(", ")}] within past ${this.bufferDays}d; loss harvesting locked until ${latestExp}.`,
        expiresOn: latestExp,
        blockingLocks: blocking,
      };
    }
    return { allowed: true, reason: "Clear for tax-loss sale", blockingLocks: [] };
  }

  /**
   * Atomic pre-execution validation of an entire proposed order batch.
   * Also forbids same-day BUY + loss-SELL collisions in the same identical group.
   */
  public validateOrderBatch(
    orders: Iterable<ProposedOrder>,
    asOf: Date | string
  ): { approved: ProposedOrder[]; rejected: RejectedOrder[] } {
    const d = toIsoDate(asOf);
    const orderList = Array.from(orders);

    const lossSellGroups = new Set<string>();
    for (const o of orderList) {
      if (o.action === "SELL" && o.isLossSale) {
        lossSellGroups.add(canonicalGroup(o.ticker));
      }
    }

    const approved: ProposedOrder[] = [];
    const rejected: RejectedOrder[] = [];

    for (const o of orderList) {
      const grp = canonicalGroup(o.ticker);
      if (o.action === "BUY") {
        if (lossSellGroups.has(grp)) {
          rejected.push({
            order: o,
            reason: `SAME-DAY WASH-SALE COLLISION: cannot BUY ${o.ticker.toUpperCase()} in same batch as loss-sale in group ${grp}.`,
          });
          continue;
        }
        const dec = this.canBuy(o.ticker, d);
        if (!dec.allowed) {
          rejected.push({ order: o, reason: dec.reason });
          continue;
        }
        approved.push(o);
      } else if (o.action === "SELL") {
        if (o.isLossSale) {
          const dec = this.canSellAtLoss(o.ticker, d);
          if (!dec.allowed) {
            rejected.push({ order: o, reason: dec.reason });
            continue;
          }
        }
        approved.push(o);
      } else {
        rejected.push({ order: o, reason: `Unknown order action: ${String(o.action)}` });
      }
    }

    return { approved, rejected };
  }

  /** Deduplicated active locks sorted by soonest expiration for UI / API display. */
  public activeLocksSummary(asOf: Date | string): ActiveLockSummaryRow[] {
    const d = toIsoDate(asOf);
    const grouped = new Map<string, WashSaleLock>();
    for (const lk of this._locks) {
      if (!isLockActive(lk, d)) continue;
      const key = `${lk.identicalGroup}::${lk.lockType}`;
      const existing = grouped.get(key);
      if (!existing || lk.expiresOn > existing.expiresOn) {
        grouped.set(key, lk);
      }
    }

    return Array.from(grouped.values())
      .sort((a, b) => {
        if (a.expiresOn !== b.expiresOn) return a.expiresOn < b.expiresOn ? -1 : 1;
        return a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0;
      })
      .map((lk) => ({
        ticker: lk.ticker,
        identicalGroup: lk.identicalGroup,
        lockType: lk.lockType,
        triggerDate: lk.triggerDate,
        expiresOn: lk.expiresOn,
        daysRemaining: lockDaysRemaining(lk, d),
        sourceAccountId: lk.sourceAccountId,
        realizedLossUsd: roundTo(lk.realizedLossUsd, 2),
        source: lk.source,
      }));
  }
}

function roundTo(val: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}
