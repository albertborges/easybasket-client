/**
 * Interactive Brokers (IBKR) Client Portal Web API Adapter for EasyBasket.
 *
 * Authentication model for Retail Individual IBKR Accounts:
 *   IBKR does NOT offer static API keys (like Alpaca) or headless OAuth to retail
 *   individuals. Instead, retail users run IBKR's official local Client Portal Gateway
 *   (`https://localhost:5000`) and authenticate via browser + 2FA. Because EasyBasket
 *   is a local-first Electron desktop app, it connects directly to `localhost:5000/v1/api`
 *   (with localhost-scoped TLS handling for IBKR's self-signed gateway certificate) and
 *   keeps the session alive via `/v1/api/tickle`.
 *
 * Tax-Lot & Fractional Share Notes:
 *   - Supports notional/fractional orders via IBKR CPAPI `cashQty` (requires enabling
 *     "Global (Trade in Fractions)" in IBKR Client Portal Trading Permissions).
 *   - Pairs natively with IBKR's Tax Optimizer global default set to "Highest Cost" (HIFO).
 */

import * as http from "http";
import * as https from "https";
import type {
  AlpacaAccountInfo,
  AlpacaClientLike,
  AlpacaClock,
  AlpacaFillActivity,
  AlpacaOrderResponse,
  AlpacaPositionRaw,
} from "./alpacaClient";

export const DEFAULT_IBKR_GATEWAY_URL = "https://localhost:5000";

export class IbkrError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 500) {
    super(message);
    this.name = "IbkrError";
    this.statusCode = statusCode;
  }
}

export interface IbkrAuthStatus {
  authenticated: boolean;
  connected: boolean;
  competing?: boolean;
  message?: string;
}

export interface IbkrAccountDescriptor {
  id: string;
  accountId: string;
  accountTitle?: string;
  displayName?: string;
  type?: string;
  currency?: string;
}

export type IbkrTransportFn = (req: {
  method: string;
  url: string;
  body?: unknown;
  timeoutMs: number;
  allowSelfSignedLocalhost: boolean;
}) => Promise<{ status: number; text: string }>;

function isLocalhostHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "::1";
}

async function defaultNodeTransport(req: {
  method: string;
  url: string;
  body?: unknown;
  timeoutMs: number;
  allowSelfSignedLocalhost: boolean;
}): Promise<{ status: number; text: string }> {
  const parsed = new URL(req.url);
  const isHttps = parsed.protocol === "https:";
  const payload = req.body !== undefined ? JSON.stringify(req.body) : undefined;

  return new Promise((resolve, reject) => {
    const mod = isHttps ? https : http;
    const options: https.RequestOptions = {
      method: req.method,
      hostname: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : isHttps ? 443 : 80,
      path: `${parsed.pathname}${parsed.search}`,
      timeout: req.timeoutMs,
      headers: {
        Accept: "application/json",
        "User-Agent": "EasyBasketDesktop/1.0",
        ...(payload
          ? {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(payload),
            }
          : {}),
      },
      // Strictly allow self-signed TLS certs ONLY for localhost Client Portal Gateway
      ...(isHttps && req.allowSelfSignedLocalhost && isLocalhostHost(parsed.hostname)
        ? { rejectUnauthorized: false }
        : {}),
    };

    const httpReq = mod.request(options, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        resolve({
          status: res.statusCode || 500,
          text: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });

    httpReq.on("timeout", () => {
      httpReq.destroy(new Error(`IBKR gateway request timed out after ${req.timeoutMs}ms`));
    });
    httpReq.on("error", reject);

    if (payload) {
      httpReq.write(payload);
    }
    httpReq.end();
  });
}

function isUsEquityMarketRoughlyOpen(now: Date = new Date()): boolean {
  // Lightweight ET regular market-hours check (Mon-Fri 09:30-16:00 America/New_York)
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const weekday = parts.find((p) => p.type === "weekday")?.value || "";
  if (weekday === "Sat" || weekday === "Sun") return false;
  const hour = Number(parts.find((p) => p.type === "hour")?.value || 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value || 0);
  const mins = hour * 60 + minute;
  return mins >= 9 * 60 + 30 && mins < 16 * 60;
}

export class IbkrClient implements AlpacaClientLike {
  public readonly gatewayUrl: string;
  public readonly accountId: string;
  private readonly timeoutMs: number;
  private readonly transport: IbkrTransportFn;
  private readonly conidCache = new Map<string, number>();

  constructor(options: {
    gatewayUrl?: string;
    accountId: string;
    timeoutMs?: number;
    transport?: IbkrTransportFn;
  }) {
    this.gatewayUrl = (options.gatewayUrl || DEFAULT_IBKR_GATEWAY_URL).replace(/\/+$/, "");
    this.accountId = options.accountId.trim();
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.transport = options.transport ?? defaultNodeTransport;
  }

  private async req<T>(
    method: string,
    apiPath: string,
    body?: unknown
  ): Promise<T> {
    const url = `${this.gatewayUrl}/v1/api${apiPath}`;
    const res = await this.transport({
      method,
      url,
      body,
      timeoutMs: this.timeoutMs,
      allowSelfSignedLocalhost: true,
    });
    if (res.status === 401) {
      throw new IbkrError(
        `IBKR Client Portal session is not authenticated. Open ${this.gatewayUrl} and sign in with 2FA first.`,
        401
      );
    }
    if (res.status >= 400) {
      throw new IbkrError(
        `IBKR Gateway HTTP ${res.status}: ${res.text.slice(0, 300)}`,
        res.status
      );
    }
    if (!res.text) return {} as T;
    return JSON.parse(res.text) as T;
  }

  public async checkAuthStatus(): Promise<IbkrAuthStatus> {
    return this.req<IbkrAuthStatus>("GET", "/iserver/auth/status");
  }

  public async tickle(): Promise<Record<string, unknown>> {
    return this.req<Record<string, unknown>>("POST", "/tickle");
  }

  public async listAccounts(): Promise<IbkrAccountDescriptor[]> {
    const rows = await this.req<IbkrAccountDescriptor[]>("GET", "/portfolio/accounts");
    return Array.isArray(rows) ? rows : [];
  }

  public async getAccount(): Promise<AlpacaAccountInfo> {
    const status = await this.checkAuthStatus();
    if (!status.authenticated) {
      throw new IbkrError(
        `IBKR Client Portal Gateway at ${this.gatewayUrl} is not authenticated. Sign in with 2FA and retry.`,
        401
      );
    }

    let acctId = this.accountId;
    if (!acctId) {
      const accts = await this.listAccounts();
      if (!accts.length) {
        throw new IbkrError("No IBKR portfolio accounts returned by Client Portal Gateway.", 404);
      }
      acctId = accts[0].accountId || accts[0].id;
    }

    const summary = await this.req<
      Record<string, { amount?: number; value?: string; currency?: string }>
    >("GET", `/portfolio/${encodeURIComponent(acctId)}/summary`);

    const pickNum = (...keys: string[]): number => {
      for (const k of keys) {
        const entry = summary[k];
        if (entry?.amount !== undefined && Number.isFinite(Number(entry.amount))) {
          return Number(entry.amount);
        }
        if (entry?.value !== undefined && Number.isFinite(Number(entry.value))) {
          return Number(entry.value);
        }
      }
      return 0;
    };

    const equity = pickNum("netliquidation", "equitywithloanvalue");
    const cash = pickNum("totalcashvalue", "settledcash");
    const buyingPower = pickNum("buyingpower", "availablefunds") || cash;

    return {
      id: acctId,
      account_number: acctId,
      status: status.authenticated ? "ACTIVE" : "UNAUTHENTICATED",
      currency: summary.netliquidation?.currency || "USD",
      cash: cash.toFixed(2),
      equity: equity.toFixed(2),
      last_equity: equity.toFixed(2),
      buying_power: buyingPower.toFixed(2),
      portfolio_value: equity.toFixed(2),
    };
  }

  public async getClock(): Promise<AlpacaClock> {
    return {
      timestamp: new Date().toISOString(),
      is_open: isUsEquityMarketRoughlyOpen(),
      next_open: "",
      next_close: "",
    };
  }

  public async getPositions(): Promise<AlpacaPositionRaw[]> {
    const acctId = this.accountId || (await this.getAccount()).account_number;
    const all: AlpacaPositionRaw[] = [];

    for (let page = 0; page < 10; page++) {
      const rows = await this.req<Array<Record<string, unknown>>>(
        "GET",
        `/portfolio/${encodeURIComponent(acctId)}/positions/${page}`
      );
      if (!Array.isArray(rows) || rows.length === 0) break;

      for (const r of rows) {
        const sym = String(r.ticker || r.contractDesc || "").trim().toUpperCase();
        const qty = Number(r.position || 0);
        if (!sym || qty <= 0) continue;
        const mktPrice = Number(r.mktPrice || 0);
        const mktValue = Number(r.mktValue || qty * mktPrice);
        const avgCost = Number(r.avgCost || r.avgPrice || mktPrice);
        const unrealizedPl = Number(
          r.unrealizedPnl !== undefined ? r.unrealizedPnl : (mktPrice - avgCost) * qty
        );
        const costTotal = avgCost * qty;
        const unrealizedPlPct = costTotal > 0 ? unrealizedPl / costTotal : 0;

        if (r.conid) {
          this.conidCache.set(sym, Number(r.conid));
        }

        all.push({
          symbol: sym,
          qty: String(qty),
          market_value: String(mktValue),
          current_price: String(mktPrice),
          avg_entry_price: String(avgCost),
          unrealized_pl: String(unrealizedPl),
          unrealized_plpc: String(unrealizedPlPct),
        });
      }
      if (rows.length < 100) break;
    }

    return all;
  }

  /** Fetch recent executions from IBKR Client Portal for wash-sale & lot ledger ingestion. */
  public async getRecentFills(days = 35): Promise<AlpacaFillActivity[]> {
    const rows = await this.req<Array<Record<string, unknown>>>(
      "GET",
      `/iserver/account/trades?days=${Math.min(35, Math.max(1, Math.floor(days)))}`
    );
    if (!Array.isArray(rows)) return [];

    const out: AlpacaFillActivity[] = [];
    for (const r of rows) {
      const sym = String(r.symbol || r.contract_description_1 || "").trim().toUpperCase();
      const rawSide = String(r.side || "").trim().toUpperCase();
      const side = rawSide === "B" || rawSide === "BUY" ? "buy" : rawSide === "S" || rawSide === "SELL" ? "sell" : "";
      if (!sym || !side) continue;

      const ts = r.trade_time_r
        ? new Date(Number(r.trade_time_r)).toISOString()
        : r.trade_time
          ? String(r.trade_time)
          : new Date().toISOString();

      out.push({
        id: String(r.execution_id || r.order_id || `${sym}-${ts}`),
        symbol: sym,
        side,
        qty: r.size !== undefined ? String(r.size) : undefined,
        price: r.price !== undefined ? String(r.price) : undefined,
        transaction_time: ts,
      });
    }
    return out;
  }

  /** Resolve a US equity ticker symbol to its IBKR contract ID (conid). */
  public async resolveConid(symbol: string): Promise<number> {
    const sym = symbol.trim().toUpperCase();
    const cached = this.conidCache.get(sym);
    if (cached) return cached;

    const results = await this.req<Array<Record<string, unknown>>>(
      "GET",
      `/iserver/secdef/search?symbol=${encodeURIComponent(sym)}&secType=STK`
    );
    if (!Array.isArray(results) || results.length === 0) {
      throw new IbkrError(`Could not resolve IBKR conid for symbol '${sym}'.`, 404);
    }

    // Prefer exact symbol match on a US exchange
    const exact =
      results.find(
        (item) =>
          String(item.symbol || "").toUpperCase() === sym &&
          String(item.description || "").toUpperCase().match(/NASDAQ|NYSE|ARCA|AMEX|BATS/)
      ) ||
      results.find((item) => String(item.symbol || "").toUpperCase() === sym) ||
      results[0];

    const conid = Number(exact.conid);
    if (!Number.isFinite(conid) || conid <= 0) {
      throw new IbkrError(`Invalid IBKR conid returned for symbol '${sym}'.`, 500);
    }
    this.conidCache.set(sym, conid);
    return conid;
  }

  /**
   * Submit a fractional/notional DAY market order via IBKR Client Portal Web API (`cashQty`).
   * Automatically handles IBKR's multi-step order confirmation prompts (`/iserver/reply/{id}`).
   */
  public async submitNotionalOrder(
    symbol: string,
    side: "buy" | "sell",
    notionalUsd: number,
    clientOrderId?: string
  ): Promise<AlpacaOrderResponse> {
    const sym = symbol.trim().toUpperCase();
    const acctId = this.accountId || (await this.getAccount()).account_number;
    const conid = await this.resolveConid(sym);

    const roundedCashQty = Math.round(notionalUsd * 100) / 100;
    let resp = await this.req<Array<Record<string, unknown>>>(
      "POST",
      `/iserver/account/${encodeURIComponent(acctId)}/orders`,
      {
        orders: [
          {
            acctId,
            conid,
            secType: `${conid}:STK`,
            cOID: clientOrderId,
            orderType: "MKT",
            side: side.toUpperCase(),
            tif: "DAY",
            cashQty: roundedCashQty,
          },
        ],
      }
    );

    // IBKR Client Portal returns confirmation question objects `{ id, message }` before submitting
    for (let step = 0; step < 4; step++) {
      const first = Array.isArray(resp) ? resp[0] : undefined;
      if (!first) break;
      if (first.order_id) {
        return {
          id: String(first.order_id),
          client_order_id: clientOrderId,
          symbol: sym,
          side: side.toLowerCase(),
          notional: roundedCashQty.toFixed(2),
          status: String(first.order_status || "Submitted"),
        };
      }
      if (first.id && Array.isArray(first.message)) {
        resp = await this.req<Array<Record<string, unknown>>>(
          "POST",
          `/iserver/reply/${encodeURIComponent(String(first.id))}`,
          { confirmed: true }
        );
      } else {
        break;
      }
    }

    const finalItem = Array.isArray(resp) ? resp[0] : undefined;
    if (!finalItem?.order_id) {
      throw new IbkrError(
        `IBKR order for ${sym} did not return an order_id: ${JSON.stringify(resp).slice(0, 250)}`,
        500
      );
    }

    return {
      id: String(finalItem.order_id),
      client_order_id: clientOrderId,
      symbol: sym,
      side: side.toLowerCase(),
      notional: roundedCashQty.toFixed(2),
      status: String(finalItem.order_status || "Submitted"),
    };
  }
}
