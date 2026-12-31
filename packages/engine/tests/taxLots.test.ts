import { describe, expect, it } from "vitest";
import {
  computeHarvestableLots,
  depleteLotsForSale,
  reconcileTaxLotsWithPositions,
  reconstructTaxLotsFromFills,
  type TaxLot,
} from "../src";

describe("Broker-Aligned Tax-Lot Ledger (FIFO for Alpaca vs HIFO for IBKR)", () => {
  it("FIFO blocks TLH when an older appreciated lot sits ahead of a newer underwater lot (prevents surprise Alpaca gain!)", () => {
    const lots: TaxLot[] = [
      // Bought earlier at $100 (now $130 -> +30% GAIN!)
      { ticker: "NVDA", acquiredAt: "2025-02-01", costBasisPerShare: 100, remainingQty: 10 },
      // Bought later at $150 (now $130 -> -13.3% LOSS!)
      { ticker: "NVDA", acquiredAt: "2026-08-01", costBasisPerShare: 150, remainingQty: 10 },
    ];

    // Under HIFO (IBKR), selling targets the $150 lot cleanly -> harvests -$200!
    const hifo = computeHarvestableLots(lots, 130, 0.02, "HIFO");
    expect(hifo.harvestableQty).toBe(10);
    expect(hifo.harvestableLossUsd).toBeCloseTo(200, 4);
    expect(hifo.blockedByOlderFifoGainLot).toBe(false);

    // Under FIFO (Alpaca), selling would hit the $100 lot FIRST and trigger a +$300 GAIN -> MUST block!
    const fifo = computeHarvestableLots(lots, 130, 0.02, "FIFO");
    expect(fifo.harvestableQty).toBe(0);
    expect(fifo.harvestableLossUsd).toBe(0);
    expect(fifo.blockedByOlderFifoGainLot).toBe(true);
  });

  it("FIFO harvests contiguous oldest underwater lots accurately", () => {
    const lots: TaxLot[] = [
      { ticker: "AAPL", acquiredAt: "2025-11-01", costBasisPerShare: 240, remainingQty: 5 },
      { ticker: "AAPL", acquiredAt: "2025-12-01", costBasisPerShare: 230, remainingQty: 5 },
      { ticker: "AAPL", acquiredAt: "2026-02-01", costBasisPerShare: 190, remainingQty: 10 }, // At a gain!
    ];
    // At $210: Lot 1 (-12.5%) & Lot 2 (-8.7%) are oldest and underwater -> harvest 10 shares!
    const fifo = computeHarvestableLots(lots, 210, 0.02, "FIFO");
    expect(fifo.harvestableQty).toBe(10);
    expect(fifo.harvestableLossUsd).toBeCloseTo((240 - 210) * 5 + (230 - 210) * 5, 4);
    expect(fifo.eligibleLotCount).toBe(2);
  });

  it("reconstructs exact open lots from chronological Alpaca/IBKR fills under FIFO vs HIFO", () => {
    const fills = [
      { ticker: "MSFT", side: "buy" as const, qty: 10, price: 300, filledAt: "2026-01-10T15:00:00Z" },
      { ticker: "MSFT", side: "buy" as const, qty: 10, price: 400, filledAt: "2026-02-10T15:00:00Z" },
      { ticker: "MSFT", side: "sell" as const, qty: 10, price: 350, filledAt: "2026-03-10T15:00:00Z" },
    ];

    const fifoLots = reconstructTaxLotsFromFills(fills, "FIFO");
    expect(fifoLots).toHaveLength(1);
    expect(fifoLots[0].costBasisPerShare).toBe(400); // $300 lot sold first under FIFO

    const hifoLots = reconstructTaxLotsFromFills(fills, "HIFO");
    expect(hifoLots).toHaveLength(1);
    expect(hifoLots[0].costBasisPerShare).toBe(300); // $400 lot sold first under HIFO
  });

  it("reconciles pre-existing broker shares BEFORE tracked fills so FIFO ordering stays intact", () => {
    const trackedLots: TaxLot[] = [
      { ticker: "NVDA", acquiredAt: "2026-10-01", costBasisPerShare: 150, remainingQty: 10 },
    ];
    // Live broker shows 30 shares at avg $116.6667 (20 pre-existing @ $100 + 10 recent @ $150)
    const reconciled = reconcileTaxLotsWithPositions(
      trackedLots,
      [{ ticker: "NVDA", qty: 30, marketValue: 3900, currentPrice: 130, avgEntryPrice: 3500 / 30 }],
      "2026-12-01",
      "FIFO"
    );

    expect(reconciled).toHaveLength(2);
    // Oldest lot MUST be the synthetic pre-existing baseline lot at ~$100
    expect(reconciled[0].acquiredAt < "2026-10-01").toBe(true);
    expect(reconciled[0].remainingQty).toBeCloseTo(20, 6);
    expect(reconciled[0].costBasisPerShare).toBeCloseTo(100, 2);
    expect(reconciled[1].acquiredAt).toBe("2026-10-01");
    expect(reconciled[1].remainingQty).toBeCloseTo(10, 6);
  });

  it("depletes partial lots cleanly with zero negative drift", () => {
    const lots: TaxLot[] = [
      { ticker: "AVGO", acquiredAt: "2026-01-01", costBasisPerShare: 200, remainingQty: 4 },
      { ticker: "AVGO", acquiredAt: "2026-02-01", costBasisPerShare: 180, remainingQty: 6 },
    ];
    const res = depleteLotsForSale(lots, 5, 190, "FIFO");
    expect(res.soldQty).toBeCloseTo(5, 6);
    expect(res.realizedGl).toBeCloseTo((190 - 200) * 4 + (190 - 180) * 1, 4);
    expect(res.anyLotLoss).toBe(true);
    expect(res.remainingLots).toHaveLength(1);
    expect(res.remainingLots[0].remainingQty).toBeCloseTo(5, 6);
  });

  it("self-heals legacy $100 placeholder cost-basis lots (and paired synthetic INITIAL residual lots) using live broker avgEntryPrice", () => {
    const staleLots: TaxLot[] = [
      { ticker: "PLTR", acquiredAt: "2025-12-30", costBasisPerShare: 445.0, remainingQty: 3.75, source: "INITIAL" },
      { ticker: "PLTR", acquiredAt: "2026-12-30", costBasisPerShare: 100, remainingQty: 8.0, source: "REBALANCE" },
    ];
    const healed = reconcileTaxLotsWithPositions(
      staleLots,
      [{ ticker: "PLTR", qty: 11.75, marketValue: 2115, currentPrice: 180, avgEntryPrice: 181.5 }],
      "2026-12-31",
      "FIFO"
    );
    expect(healed).toHaveLength(1);
    expect(healed[0].acquiredAt).toBe("2026-12-30");
    expect(healed[0].costBasisPerShare).toBeCloseTo(181.5, 4);
    expect(healed[0].remainingQty).toBeCloseTo(11.75, 6);
  });
});
