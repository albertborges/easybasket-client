import { describe, expect, it } from "vitest";
import { IbkrClient, type IbkrTransportFn } from "../src";

describe("Interactive Brokers (IBKR) Client Portal Web API Adapter", () => {
  it("authenticates, fetches summary/positions/fills, resolves conid, and handles two-step cashQty order confirmation", async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];

    const transport: IbkrTransportFn = async (req) => {
      calls.push({ method: req.method, url: req.url, body: req.body });

      if (req.url.endsWith("/iserver/auth/status")) {
        return { status: 200, text: JSON.stringify({ authenticated: true, connected: true }) };
      }
      if (req.url.endsWith("/portfolio/U1234567/summary")) {
        return {
          status: 200,
          text: JSON.stringify({
            netliquidation: { amount: 250000.5, currency: "USD" },
            totalcashvalue: { amount: 12450.25, currency: "USD" },
            buyingpower: { amount: 12450.25, currency: "USD" },
          }),
        };
      }
      if (req.url.endsWith("/portfolio/U1234567/positions/0")) {
        return {
          status: 200,
          text: JSON.stringify([
            {
              ticker: "NVDA",
              conid: 4815747,
              position: 100,
              mktPrice: 135,
              mktValue: 13500,
              avgCost: 145,
              unrealizedPnl: -1000,
            },
          ]),
        };
      }
      if (req.url.includes("/iserver/account/trades")) {
        return {
          status: 200,
          text: JSON.stringify([
            {
              execution_id: "exec-1",
              symbol: "AAPL",
              side: "B",
              size: 10,
              price: 225,
              trade_time_r: Date.parse("2026-12-20T15:00:00Z"),
            },
          ]),
        };
      }
      if (req.url.includes("/iserver/secdef/search?symbol=AVGO")) {
        return {
          status: 200,
          text: JSON.stringify([{ symbol: "AVGO", conid: 342505963, description: "NASDAQ" }]),
        };
      }
      if (req.url.endsWith("/iserver/account/U1234567/orders")) {
        // IBKR returns a confirmation prompt first!
        return {
          status: 200,
          text: JSON.stringify([{ id: "reply-99", message: ["Confirm cashQty market order?"] }]),
        };
      }
      if (req.url.endsWith("/iserver/reply/reply-99")) {
        return {
          status: 200,
          text: JSON.stringify([{ order_id: "ibkr-ord-777", order_status: "Submitted" }]),
        };
      }
      return { status: 404, text: "not found" };
    };

    const client = new IbkrClient({
      gatewayUrl: "https://localhost:5000",
      accountId: "U1234567",
      transport,
    });

    const acct = await client.getAccount();
    expect(acct.account_number).toBe("U1234567");
    expect(Number(acct.equity)).toBeCloseTo(250000.5, 2);
    expect(Number(acct.cash)).toBeCloseTo(12450.25, 2);

    const positions = await client.getPositions();
    expect(positions).toHaveLength(1);
    expect(positions[0].symbol).toBe("NVDA");
    expect(Number(positions[0].avg_entry_price)).toBe(145);

    const fills = await client.getRecentFills(35);
    expect(fills).toHaveLength(1);
    expect(fills[0].symbol).toBe("AAPL");
    expect(fills[0].side).toBe("buy");

    const ord = await client.submitNotionalOrder("AVGO", "buy", 1500.25, "eb-test-1");
    expect(ord.id).toBe("ibkr-ord-777");
    expect(ord.status).toBe("Submitted");

    // Verify cashQty payload and reply confirmation were sent
    const orderCall = calls.find((c) => c.url.endsWith("/iserver/account/U1234567/orders"));
    const orderBody = orderCall?.body as { orders: Array<{ cashQty: number; conid: number }> };
    expect(orderBody.orders[0].conid).toBe(342505963);
    expect(orderBody.orders[0].cashQty).toBe(1500.25);
    expect(calls.some((c) => c.url.endsWith("/iserver/reply/reply-99"))).toBe(true);
  });

  it("throws a helpful error when Client Portal Gateway is unauthenticated", async () => {
    const client = new IbkrClient({
      gatewayUrl: "https://localhost:5000",
      accountId: "U1234567",
      transport: async () => ({
        status: 200,
        text: JSON.stringify({ authenticated: false, connected: false }),
      }),
    });

    await expect(client.getAccount()).rejects.toThrow(/not authenticated/i);
  });
});
