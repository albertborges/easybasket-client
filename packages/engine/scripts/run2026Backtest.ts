#!/usr/bin/env npx tsx
/**
 * Replay EasyBasket's unified TypeScript QP Rebalancer & TLH Engine over REAL 2026 market data.
 * Compares BOTH Alpaca FIFO and IBKR HIFO lot-accounting modes side-by-side!
 */

import * as fs from "fs";
import {
  capAndNormalizeWeights,
  runHistoricalSimulation,
  type LotAccountingMethod,
  type PricePanel,
  type SimAccountSpec,
} from "../src";

function parseArgs(argv: string[]): { pricesPath: string; metaPath: string; initialCash: number } {
  let pricesPath = "";
  let metaPath = "";
  let initialCash = 250_000;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--prices") pricesPath = argv[++i];
    else if (argv[i] === "--meta") metaPath = argv[++i];
    else if (argv[i] === "--initial-cash") initialCash = Number(argv[++i]);
  }
  if (!pricesPath || !metaPath) {
    console.error("Usage: tsx scripts/run2026Backtest.ts --prices <csv> --meta <json> [--initial-cash 250000]");
    process.exit(2);
  }
  return { pricesPath, metaPath, initialCash };
}

function loadPricesCsv(csvPath: string): PricePanel {
  const lines = fs.readFileSync(csvPath, "utf8").trim().split(/\r?\n/);
  const headers = lines[0].split(",").map((h) => h.trim());
  const symbols = headers.slice(1);
  const dates: string[] = [];
  const prices: Record<string, Array<number | null>> = {};
  for (const s of symbols) prices[s] = [];

  for (let r = 1; r < lines.length; r++) {
    const parts = lines[r].split(",");
    const dt = parts[0].trim().slice(0, 10);
    if (!dt) continue;
    dates.push(dt);
    for (let c = 0; c < symbols.length; c++) {
      const raw = parts[c + 1]?.trim();
      const val = raw ? Number(raw) : NaN;
      prices[symbols[c]].push(Number.isFinite(val) ? val : null);
    }
  }
  return { dates, prices };
}

function runMode(
  panel: PricePanel,
  weights: Record<string, number>,
  initialCash: number,
  method: LotAccountingMethod
): void {
  const spec: SimAccountSpec = {
    accountId: `sim-2026-us100-${method.toLowerCase()}`,
    initialCash,
    benchmarkPriceColumn: "QQQ",
    config: {
      benchmark: "US100",
      lotAccountingMethod: method,
      driftThresholdPct: 0.03,
      tlhEnabled: true,
      tlhMinLossPct: 0.02,
      tlhMinLossDollars: 10,
      tlhTaxRate: 0.35,
      maxSingleStockHarvestUnderweight: 0.035,
    },
    targetWeights: weights,
  };

  const t0 = Date.now();
  const res = runHistoricalSimulation({
    panel,
    accountSpecs: [spec],
    startDate: "2026-01-05",
    endDate: "2026-12-21",
    lookbackCovDays: 120,
    washSaleBufferDays: 31,
  });
  const elapsedMs = Date.now() - t0;
  const r = res.accounts[spec.accountId];

  console.log(`\n======== EASYBASKET 2026 US100 REPLAY (${method} MODE — ${elapsedMs}ms) ========`);
  console.log(`Return: ${(r.totalReturnPct * 100).toFixed(2)}% | Corr: ${r.benchmarkCorrelation.toFixed(4)} | TE: ${(r.annualizedTrackingErrorPct * 100).toFixed(2)}%`);
  console.log(`Harvested Losses: $${r.totalHarvestedLossUsd.toLocaleString("en-US", { minimumFractionDigits: 2 })} | Realized Gains: $${r.totalRealizedGainsUsd.toLocaleString("en-US", { minimumFractionDigits: 2 })} | Trades: ${r.totalTrades}`);
  console.log(`Min Cash: $${r.minCashObserved.toFixed(2)} | Lot Err: ${r.maxLotReconciliationErr} | IRS Sec 1091 Violations: ${res.washSaleViolations.length}`);
  if (res.washSaleViolations.length > 0) process.exit(1);
}

function main(): void {
  const { pricesPath, metaPath, initialCash } = parseArgs(process.argv.slice(2));
  const panel = loadPricesCsv(pricesPath);
  const metaJson = JSON.parse(fs.readFileSync(metaPath, "utf8")) as {
    tickers: Record<string, { marketCap?: number }>;
  };

  const rawMcaps: Record<string, number> = {};
  for (const [ticker, info] of Object.entries(metaJson.tickers)) {
    if (!info.marketCap || !panel.prices[ticker]) continue;
    let validCount = 0;
    for (let i = 0; i < panel.dates.length; i++) {
      if (panel.dates[i] >= "2025-07-01" && panel.dates[i] <= "2026-01-05") {
        if (panel.prices[ticker][i] !== null) validCount++;
      }
    }
    if (validCount >= 100) rawMcaps[ticker] = Number(info.marketCap);
  }

  const weights = capAndNormalizeWeights(rawMcaps, 0.095);
  console.log(`Loaded ${Object.keys(weights).length} market-cap weighted US100 equities.`);
  runMode(panel, weights, initialCash, "FIFO");
  runMode(panel, weights, initialCash, "HIFO");
}

main();
