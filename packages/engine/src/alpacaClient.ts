/**
 * Unified Alpaca REST v2 Trading & Market Data client for EasyBasket.
 * Zero external dependencies — uses native `fetch` in Node.js 22 and Electron 33.
 */

export const PAPER_BASE_URL = "https://paper-api.alpaca.markets";
export const LIVE_BASE_URL = "https://api.alpaca.markets";
export const DATA_BASE_URL = "https://data.alpaca.markets";

export class AlpacaError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 500) {
    super(message);
    this.name = "AlpacaError";
    this.statusCode = statusCode;
  }
}

export interface AlpacaAccountInfo {
  id?: string;
  account_number: string;
  status: string;
  currency?: string;
  cash: string;
  equity: string;
  last_equity?: string;
  buying_power?: string;
  portfolio_value?: string;
  daytrade_count?: number;
  pattern_day_trader?: boolean;
}

export interface AlpacaPositionRaw {
  symbol: string;
  qty: string;
  market_value: string;
  current_price: string;
  avg_entry_price: string;
  unrealized_pl?: string;
  unrealized_plpc?: string;
}

export interface AlpacaClock {
  timestamp?: string;
  is_open: boolean;
  next_open?: string;
  next_close?: string;
}

export interface AlpacaFillActivity {
  id: string;
  symbol: string;
  side: string;
  qty?: string;
  price?: string;
  transaction_time: string;
  realized_gain_loss_usd?: number | string | null;
}

export interface AlpacaOrderResponse {
  id: string;
  client_order_id?: string;
  symbol: string;
  side: string;
  notional?: string;
  filled_qty?: string;
  filled_avg_price?: string;
  status?: string;
}

/**
 * Convert a timestamp or Date to its US Eastern (NYSE/Nasdaq) calendar date `YYYY-MM-DD`.
 * FINRA Pattern Day Trader (Rule 4210) and T+1 settlement windows follow US Eastern trading days.
 */
export function toUsMarketDate(input: Date | string = new Date()): string {
  if (typeof input === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) {
    return input.trim();
  }
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) {
    return new Date().toISOString().slice(0, 10);
  }
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

/**
 * Extract tickers bought and sold earlier on the same US Eastern trading day for an account
 * so the Same-Day Round-Trip / PDT Guard prevents intraday buy→sell and sell→buy round trips.
 */
export function extractSameDayActivity(
  fills: AlpacaFillActivity[],
  asOfMarketDate: string
): { boughtToday: Set<string>; soldToday: Set<string> } {
  const boughtToday = new Set<string>();
  const soldToday = new Set<string>();
  const targetDay = toUsMarketDate(asOfMarketDate);
  for (const f of fills || []) {
    if (!f.symbol || !f.transaction_time) continue;
    const fillDay = toUsMarketDate(f.transaction_time);
    if (fillDay !== targetDay) continue;
    const ticker = String(f.symbol).trim().toUpperCase();
    const side = String(f.side || "").trim().toLowerCase();
    if (side === "buy") {
      boughtToday.add(ticker);
    } else if (side === "sell" || side === "sell_short") {
      soldToday.add(ticker);
    }
  }
  return { boughtToday, soldToday };
}

export interface AlpacaClientLike {
  getAccount(): Promise<AlpacaAccountInfo>;
  getClock(): Promise<AlpacaClock>;
  getPositions(): Promise<AlpacaPositionRaw[]>;
  getRecentFills(days?: number): Promise<AlpacaFillActivity[]>;
  submitNotionalOrder(
    symbol: string,
    side: "buy" | "sell",
    notionalUsd: number,
    clientOrderId?: string
  ): Promise<AlpacaOrderResponse>;
  submitQtyOrder?(
    symbol: string,
    side: "buy" | "sell",
    qty: number,
    clientOrderId?: string
  ): Promise<AlpacaOrderResponse>;
}

export class AlpacaClient implements AlpacaClientLike {
  public readonly baseUrl: string;
  public readonly dataUrl = DATA_BASE_URL;
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number;

  constructor(
    apiKey: string,
    apiSecret: string,
    isPaper = true,
    timeoutMs = 15_000
  ) {
    this.baseUrl = isPaper ? PAPER_BASE_URL : LIVE_BASE_URL;
    this.timeoutMs = timeoutMs;
    this.headers = {
      "APCA-API-KEY-ID": apiKey.trim(),
      "APCA-API-SECRET-KEY": apiSecret.trim(),
      Accept: "application/json",
      "Content-Type": "application/json",
    };
  }

  private async req<T>(
    method: string,
    url: string,
    body?: Record<string, unknown>
  ): Promise<T> {
    const resp = await fetch(url, {
      method,
      headers: this.headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    const text = await resp.text();
    if (!resp.ok) {
      throw new AlpacaError(
        `Alpaca API HTTP ${resp.status}: ${text.slice(0, 300)}`,
        resp.status
      );
    }
    if (!text) {
      return {} as T;
    }
    return JSON.parse(text) as T;
  }

  public getAccount(): Promise<AlpacaAccountInfo> {
    return this.req<AlpacaAccountInfo>("GET", `${this.baseUrl}/v2/account`);
  }

  public getClock(): Promise<AlpacaClock> {
    return this.req<AlpacaClock>("GET", `${this.baseUrl}/v2/clock`);
  }

  public getPositions(): Promise<AlpacaPositionRaw[]> {
    return this.req<AlpacaPositionRaw[]>("GET", `${this.baseUrl}/v2/positions`);
  }

  /** Fetch recent FILL activities (paginated) so wash-sale guard catches external trades. */
  public async getRecentFills(days = 35): Promise<AlpacaFillActivity[]> {
    return this.fetchFillsWindow(days, 10);
  }

  /** Fetch extended historical FILL activities (up to 365+ days) to reconstruct an Alpaca FIFO tax-lot ledger. */
  public async getFillHistory(days = 365): Promise<AlpacaFillActivity[]> {
    return this.fetchFillsWindow(days, 25);
  }

  /** Fetch closed orders (including `client_order_id` tags) to reconcile Virtual Sleeve holdings. */
  public async getClosedOrders(days = 365): Promise<
    Array<{
      id: string;
      client_order_id?: string | null;
      symbol: string;
      side: string;
      status: string;
      filled_qty: string;
      filled_avg_price?: string | null;
      filled_at?: string | null;
      submitted_at?: string | null;
    }>
  > {
    const after = new Date(Date.now() - days * 86_400_000).toISOString();
    const qs = new URLSearchParams({
      status: "closed",
      after,
      direction: "asc",
      limit: "500",
    });
    const rows = await this.req<
      Array<{
        id: string;
        client_order_id?: string | null;
        symbol: string;
        side: string;
        status: string;
        filled_qty: string;
        filled_avg_price?: string | null;
        filled_at?: string | null;
        submitted_at?: string | null;
      }>
    >("GET", `${this.baseUrl}/v2/orders?${qs.toString()}`);
    return Array.isArray(rows) ? rows : [];
  }

  private async fetchFillsWindow(days: number, maxPages: number): Promise<AlpacaFillActivity[]> {
    const after = new Date(Date.now() - days * 86_400_000).toISOString();
    const allFills: AlpacaFillActivity[] = [];
    let pageToken: string | undefined;

    for (let page = 0; page < maxPages; page++) {
      const qs = new URLSearchParams({
        activity_types: "FILL",
        after,
        direction: "desc",
        page_size: "100",
      });
      if (pageToken) {
        qs.set("page_token", pageToken);
      }
      const batch = await this.req<AlpacaFillActivity[]>(
        "GET",
        `${this.baseUrl}/v2/account/activities?${qs.toString()}`
      );
      if (!Array.isArray(batch) || batch.length === 0) break;
      allFills.push(...batch);
      if (batch.length < 100) break;
      pageToken = batch[batch.length - 1]?.id;
      if (!pageToken) break;
    }
    return allFills;
  }

  /** Submit a fractional-share market DAY order by notional dollar amount. */
  public submitNotionalOrder(
    symbol: string,
    side: "buy" | "sell",
    notionalUsd: number,
    clientOrderId?: string
  ): Promise<AlpacaOrderResponse> {
    const payload: Record<string, unknown> = {
      symbol: symbol.trim().toUpperCase(),
      side: side.trim().toLowerCase(),
      type: "market",
      time_in_force: "day",
      notional: (Math.round(notionalUsd * 100) / 100).toFixed(2),
    };
    if (clientOrderId) {
      payload.client_order_id = clientOrderId;
    }
    return this.req<AlpacaOrderResponse>("POST", `${this.baseUrl}/v2/orders`, payload);
  }

  /**
   * Submit a market DAY order by exact share quantity (prevents intraday price-tick oversell
   * rejections when closing ~100% of a position).
   */
  public submitQtyOrder(
    symbol: string,
    side: "buy" | "sell",
    qty: number,
    clientOrderId?: string
  ): Promise<AlpacaOrderResponse> {
    const cleanQty = Number(qty.toFixed(9)).toString();
    const payload: Record<string, unknown> = {
      symbol: symbol.trim().toUpperCase(),
      side: side.trim().toLowerCase(),
      type: "market",
      time_in_force: "day",
      qty: cleanQty,
    };
    if (clientOrderId) {
      payload.client_order_id = clientOrderId;
    }
    return this.req<AlpacaOrderResponse>("POST", `${this.baseUrl}/v2/orders`, payload);
  }
}
