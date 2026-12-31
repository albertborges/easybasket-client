import React, { useState } from "react";
import { AlertTriangle, CheckCircle2, Layers, ShieldAlert, Sliders, Sparkles } from "lucide-react";
import { InfoTooltip } from "./InfoTooltip";
import { SleeveBanner } from "./SleeveBanner";
import {
  BENCHMARK_LABELS,
  type AccountConfig,
  type Benchmark,
  type LotAccountingMethod,
  type PortfolioPayload,
  type TlhSummaryPayload,
} from "../types";

interface Props {
  account: AccountConfig;
  portfolio: PortfolioPayload | null;
  tlhSummary: TlhSummaryPayload | null;
  onUpdateSettings: (patch: Partial<AccountConfig>) => Promise<void>;
  onOpenTlhTab: () => void;
}

const fmtUsd = (v: number) =>
  v.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });

export const PortfolioView: React.FC<Props> = ({
  account,
  portfolio,
  tlhSummary,
  onUpdateSettings,
  onOpenTlhTab,
}) => {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const drift = portfolio?.drift;
  const sleeve = portfolio?.sleeveSummary ?? null;
  const isSleeve = account.sleeveMode === "VIRTUAL_SLEEVE";
  const equity = isSleeve
    ? sleeve?.sleeveEquityUsd ?? drift?.totalEquity ?? (account.sleeveCashBudgetUsd ?? 0)
    : portfolio
      ? Number(portfolio.alpacaAccount.equity)
      : 0;
  const lastEquity = portfolio ? Number(portfolio.alpacaAccount.last_equity) : equity;
  const dayChange = equity - lastEquity;
  const dayChangePct = lastEquity > 0 ? (dayChange / lastEquity) * 100 : 0;
  const totalHarvested = tlhSummary?.totals.totalHarvestedLossUsd || 0;
  const totalTaxSavings = tlhSummary?.totals.totalEstimatedTaxSavingsUsd || 0;
  const taxLots = portfolio?.taxLots || [];
  const priceByTicker = new Map(
    (portfolio?.positions || []).map((p) => [p.ticker.toUpperCase(), p.currentPrice])
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {/* Virtual Sleeve Isolation Banner (Alpaca Virtual Sub-Account) */}
      {isSleeve && (
        <SleeveBanner
          account={account}
          sleeve={sleeve}
          onUpdateBudget={(nextBudgetUsd) => onUpdateSettings({ sleeveCashBudgetUsd: nextBudgetUsd })}
        />
      )}

      {/* Top KPI Cards */}
      <div className="kpi-grid">
        <div className="card">
          <div className="kpi-label">{isSleeve ? "Sleeve Equity" : "Portfolio Equity"}</div>
          <div className="kpi-value">{portfolio ? fmtUsd(equity) : "—"}</div>
          <div className="kpi-sub" style={{ color: isSleeve ? "var(--muted)" : dayChange >= 0 ? "#34d399" : "#f87171" }}>
            {portfolio
              ? isSleeve
                ? `Budget ${fmtUsd(account.sleeveCashBudgetUsd ?? 0)} · Untouched external: ${fmtUsd(sleeve?.untouchedExternalValueUsd ?? 0)}`
                : `${dayChange >= 0 ? "+" : ""}${fmtUsd(dayChange)} (${dayChangePct >= 0 ? "+" : ""}${dayChangePct.toFixed(2)}% today)`
              : `Click Refresh to sync from ${account.brokerType === "IBKR" ? "IBKR Gateway" : "Alpaca"}`}
          </div>
        </div>

        <div className="card">
          <div className="kpi-label">Portfolio Drift vs {account.benchmark}</div>
          <div
            className="kpi-value"
            style={{
              color: drift?.driftExceedsThreshold ? "#fbbf24" : "#34d399",
            }}
          >
            {drift ? `${(drift.l1DriftPct * 100).toFixed(2)}%` : "—"}
          </div>
          <div className="kpi-sub">
            {drift ? (
              drift.driftExceedsThreshold ? (
                <span style={{ color: "#fbbf24" }}>
                  <AlertTriangle size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                  Above {(account.driftThresholdPct * 100).toFixed(1)}% threshold
                </span>
              ) : (
                <span style={{ color: "#34d399" }}>
                  <CheckCircle2 size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                  Within {(account.driftThresholdPct * 100).toFixed(1)}% threshold
                </span>
              )
            ) : (
              `Threshold: ${(account.driftThresholdPct * 100).toFixed(1)}%`
            )}
          </div>
        </div>

        <div className="card">
          <div className="kpi-label">Est. Tracking Error / Tax Lots</div>
          <div className="kpi-value">
            {drift ? `${(drift.estimatedTrackingErrorPct * 100).toFixed(2)}%` : "—"}
          </div>
          <div className="kpi-sub">
            Cash: {drift ? `${fmtUsd(drift.cash)} (${(drift.cashWeight * 100).toFixed(1)}%)` : "—"} ·{" "}
            <strong>{taxLots.length}</strong> open {account.lotAccountingMethod} lot(s)
          </div>
        </div>

        <div
          className="card"
          onClick={onOpenTlhTab}
          style={{
            cursor: "pointer",
            borderColor: "rgba(16, 185, 129, 0.4)",
            background: "linear-gradient(135deg, rgba(16,185,129,0.10), var(--surface))",
          }}
        >
          <div className="kpi-label" style={{ color: "#34d399" }}>
            <Sparkles size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
            Total Tax Losses Harvested
          </div>
          <div className="kpi-value" style={{ color: "#34d399" }}>
            {fmtUsd(totalHarvested)}
          </div>
          <div className="kpi-sub">
            Est. tax savings: <strong>{fmtUsd(totalTaxSavings)}</strong> · View TLH ledger →
          </div>
        </div>
      </div>

      {/* Strategy & TLH Settings Card */}
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, fontSize: 15 }}>
            <Sliders size={16} color="#60a5fa" /> Direct Indexing &amp; Tax-Loss Harvesting Controls
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <span className="badge badge-muted">
              Lot Ledger: {account.lotAccountingMethod} ({account.brokerType === "IBKR" ? "IBKR Tax Optimizer" : "Alpaca 1099-B"})
            </span>
            <span className="badge badge-blue">
              Cross-Account Wash-Sale Guard: {Math.max(31, account.washSaleBufferDays)}d Active
            </span>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, alignItems: "end" }}>
          <div>
            <label className="field-label-row">
              <span>Tracked Basket</span>
              <InfoTooltip
                label="Tracked Basket info"
                text="Choose the direct-indexing basket for this account: US100 (top 100 non-financial Nasdaq growth/tech equities, 9.5% cap) or US500 (top 500 US large-cap equities)."
              />
            </label>
            <select
              value={account.benchmark}
              onChange={(e) => onUpdateSettings({ benchmark: e.target.value as Benchmark })}
            >
              <option value="US100">US Top 100 Growth/Tech (US100)</option>
              <option value="US500">US Large Cap 500 (US500)</option>
            </select>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "9px 14px",
              borderRadius: 8,
              background: "var(--surface-2)",
              border: `1px solid ${account.tlhEnabled ? "rgba(16,185,129,0.45)" : "var(--border)"}`,
            }}
          >
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, display: "flex", alignItems: "center", gap: 5 }}>
                <span>Tax-Loss Harvesting</span>
                <InfoTooltip
                  label="Tax-Loss Harvesting info"
                  text="Sells individual stocks with qualifying unrealized losses and reinvests proceeds into correlated stocks in your basket while enforcing strict 31-day cross-account wash-sale protection."
                />
              </div>
              <div style={{ fontSize: 11.5, color: account.tlhEnabled ? "#34d399" : "var(--muted)" }}>
                {account.tlhEnabled
                  ? `QP ${account.lotAccountingMethod} ON · Harvesting underwater lots`
                  : "Disabled — drift rebalancing only"}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={account.tlhEnabled}
              aria-label="Toggle Tax-Loss Harvesting"
              className={`toggle-track ${account.tlhEnabled ? "on-green" : ""}`}
              onClick={() => {
                const next = !account.tlhEnabled;
                onUpdateSettings(next ? { tlhEnabled: true, avoidTaxableGains: true } : { tlhEnabled: false });
              }}
            >
              <span className="toggle-thumb" />
            </button>
          </div>
        </div>

        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            fontSize: 12.5,
            color: "var(--muted)",
            cursor: "pointer",
            width: "fit-content",
          }}
        >
          <input
            type="checkbox"
            checked={showAdvanced}
            onChange={(e) => setShowAdvanced(e.target.checked)}
            style={{ width: 15, height: 15 }}
          />
          <span>Show advanced settings</span>
        </label>

        {showAdvanced && (
          <div className="advanced-box">
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 12, alignItems: "end" }}>
              <div>
                <label className="field-label-row">
                  <span>Drift Alert Threshold (%)</span>
                  <InfoTooltip
                    label="Drift Alert Threshold info"
                    text="Triggers a rebalance alert (or cloud auto-rebalance) when total portfolio L1 weight drift vs. your target basket reaches this percentage."
                  />
                </label>
                <input
                  type="number"
                  min={0.5}
                  max={20}
                  step={0.5}
                  value={Number((account.driftThresholdPct * 100).toFixed(2))}
                  onChange={(e) =>
                    onUpdateSettings({ driftThresholdPct: Math.max(0.005, Number(e.target.value) / 100) })
                  }
                />
              </div>

              <div>
                <label className="field-label-row">
                  <span>TLH Loss Floor (%)</span>
                  <InfoTooltip
                    label="TLH Loss Floor info"
                    text="Minimum unrealized percentage drop required on an eligible tax lot before EasyBasket harvests it. Default: 2.0%."
                  />
                </label>
                <input
                  type="number"
                  min={1.0}
                  max={25}
                  step={0.5}
                  value={Number((account.tlhMinLossPct * 100).toFixed(2))}
                  onChange={(e) =>
                    onUpdateSettings({ tlhMinLossPct: Math.max(0.01, Number(e.target.value) / 100) })
                  }
                />
              </div>

              <div>
                <label className="field-label-row">
                  <span>Tax-Lot Accounting Method</span>
                  <InfoTooltip
                    label="Tax-Lot Accounting Method info"
                    text={
                      account.brokerType === "ALPACA"
                        ? "Automatically derived from Alpaca: Alpaca Retail clears all equity sales strictly FIFO on Form 1099-B, so this is locked to FIFO."
                        : "Automatically derived from IBKR (defaults to Highest Cost / HIFO). Only switch to FIFO if your IBKR Tax Optimizer is set to FIFO."
                    }
                  />
                </label>
                <select
                  value={account.brokerType === "ALPACA" ? "FIFO" : account.lotAccountingMethod}
                  disabled={account.brokerType === "ALPACA"}
                  onChange={(e) =>
                    onUpdateSettings({ lotAccountingMethod: e.target.value as LotAccountingMethod })
                  }
                >
                  <option value="FIFO">
                    {account.brokerType === "ALPACA" ? "FIFO (Auto · Alpaca 1099-B)" : "FIFO (First-In, First-Out)"}
                  </option>
                  <option value="HIFO">HIFO (Auto · IBKR Highest Cost)</option>
                </select>
              </div>
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "10px 14px",
                borderRadius: 8,
                background: "var(--surface)",
                border: `1px solid ${(account.avoidTaxableGains ?? true) ? "rgba(16,185,129,0.45)" : "rgba(245,158,11,0.45)"}`,
              }}
            >
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, display: "flex", alignItems: "center", gap: 5 }}>
                  <span>Never Sell Winners at a Gain (Tax-Locked)</span>
                  <InfoTooltip
                    label="Never Sell Winners info"
                    text="Recommended for taxable accounts (matches Wealthfront's default). Prevents drift rebalancing from selling appreciated winners at a capital gain—instead, the portfolio stays aligned using TLH proceeds and new cash deposits."
                  />
                </div>
                <div
                  style={{
                    fontSize: 11.5,
                    color: (account.avoidTaxableGains ?? true) ? "#34d399" : "#fbbf24",
                  }}
                >
                  {(account.avoidTaxableGains ?? true)
                    ? "Tax-Locked ON · $0 taxable gain trims"
                    : "OFF · May sell appreciated winners to cut drift"}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={account.avoidTaxableGains ?? true}
                aria-label="Toggle Never Sell Winners at a Gain"
                className={`toggle-track ${(account.avoidTaxableGains ?? true) ? "on-green" : ""}`}
                onClick={() => onUpdateSettings({ avoidTaxableGains: !(account.avoidTaxableGains ?? true) })}
              >
                <span className="toggle-thumb" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Holdings & Basket Weight Drift Table */}
      <div className="card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 15 }}>
              Holdings vs. {BENCHMARK_LABELS[account.benchmark]} Target Weights
            </div>
            <div style={{ fontSize: 12, color: "var(--muted)" }}>
              Sorted by largest active weight drift · Basket source: {portfolio?.indexSource || "—"}
            </div>
          </div>
          {portfolio?.clock && (
            <span className={`badge ${portfolio.clock.is_open ? "badge-emerald" : "badge-muted"}`}>
              US Market {portfolio.clock.is_open ? "OPEN" : "CLOSED"}
            </span>
          )}
        </div>

        {!drift ? (
          <div style={{ padding: 28, textAlign: "center", color: "var(--muted)", fontSize: 13.5 }}>
            Loading live holdings and reconciling {account.lotAccountingMethod} tax lots for {account.benchmark}...
          </div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Ticker</th>
                  <th>Sector</th>
                  <th>Actual Wt</th>
                  <th>Target Wt</th>
                  <th>Active Drift</th>
                  <th>Market Value</th>
                  <th>Unrealized P&amp;L</th>
                  <th>Wash-Sale Guard</th>
                </tr>
              </thead>
              <tbody>
                {drift.constituents.slice(0, 40).map((row) => {
                  const isTlhCandidate =
                    account.tlhEnabled &&
                    row.unrealizedPlPct <= -account.tlhMinLossPct &&
                    Math.abs(row.unrealizedPl) >= account.tlhMinLossDollars;
                  return (
                    <tr key={row.ticker}>
                      <td>
                        <div style={{ fontWeight: 700 }}>{row.ticker}</div>
                        <div style={{ fontSize: 11, color: "var(--muted)" }}>{row.companyName}</div>
                      </td>
                      <td style={{ color: "var(--muted)", fontSize: 12 }}>{row.sector}</td>
                      <td>{(row.actualWeight * 100).toFixed(2)}%</td>
                      <td>{(row.targetWeight * 100).toFixed(2)}%</td>
                      <td
                        style={{
                          fontWeight: 600,
                          color:
                            Math.abs(row.activeWeight) >= 0.015
                              ? "#fbbf24"
                              : row.activeWeight >= 0
                                ? "#94a3b8"
                                : "#60a5fa",
                        }}
                      >
                        {row.activeWeight >= 0 ? "+" : ""}
                        {(row.activeWeight * 100).toFixed(2)}%
                      </td>
                      <td>{fmtUsd(row.marketValue)}</td>
                      <td>
                        <span style={{ color: row.unrealizedPl >= 0 ? "#34d399" : "#f87171", fontWeight: 600 }}>
                          {row.marketValue > 0
                            ? `${row.unrealizedPl >= 0 ? "+" : ""}${fmtUsd(row.unrealizedPl)} (${(
                                row.unrealizedPlPct * 100
                              ).toFixed(1)}%)`
                            : "—"}
                        </span>
                        {isTlhCandidate && row.washSaleStatus === "CLEAR" && (
                          <span className="badge badge-emerald" style={{ marginLeft: 6 }}>
                            TLH Ready
                          </span>
                        )}
                      </td>
                      <td>
                        {row.washSaleStatus === "CLEAR" ? (
                          <span className="badge badge-muted">Clear</span>
                        ) : (
                          <span className="badge badge-amber" title={`Unlocks ${row.washSaleExpiresOn}`}>
                            <ShieldAlert size={11} />
                            {row.washSaleStatus === "BUY_LOCKED"
                              ? `No Buy → ${row.washSaleExpiresOn}`
                              : row.washSaleStatus === "LOSS_SELL_BLOCKED"
                                ? `No Loss Sell → ${row.washSaleExpiresOn}`
                                : `Locked → ${row.washSaleExpiresOn}`}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Tracked Tax-Lot Ledger (FIFO for Alpaca / HIFO for IBKR) */}
      {taxLots.length > 0 && (
        <div className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, fontSize: 15 }}>
              <Layers size={15} color="#34d399" /> Open Tax-Lot Ledger ({taxLots.length} lots · {account.lotAccountingMethod})
            </div>
            <span style={{ fontSize: 12, color: "var(--muted)" }}>
              {account.lotAccountingMethod === "FIFO"
                ? "Oldest lots sold first — blocks TLH whenever an older lot is at a gain"
                : "Highest-cost lots targeted first (align with IBKR Tax Optimizer → Highest Cost)"}
            </span>
          </div>
          <div style={{ overflowX: "auto" }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Ticker</th>
                  <th>Acquired Date</th>
                  <th>Open Qty</th>
                  <th>Cost Basis / Sh</th>
                  <th>Current Price</th>
                  <th>Lot Unrealized P&amp;L</th>
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>
                {taxLots.slice(0, 30).map((lot, idx) => {
                  const curPx = priceByTicker.get(lot.ticker.toUpperCase()) ?? lot.costBasisPerShare;
                  const gl = (curPx - lot.costBasisPerShare) * lot.remainingQty;
                  const glPct =
                    lot.costBasisPerShare > 0
                      ? ((curPx - lot.costBasisPerShare) / lot.costBasisPerShare) * 100
                      : 0;
                  return (
                    <tr key={`${lot.ticker}-${lot.acquiredAt}-${idx}`}>
                      <td style={{ fontWeight: 700 }}>{lot.ticker}</td>
                      <td>{lot.acquiredAt}</td>
                      <td>{lot.remainingQty.toFixed(4)}</td>
                      <td>{fmtUsd(lot.costBasisPerShare)}</td>
                      <td>{fmtUsd(curPx)}</td>
                      <td style={{ color: gl >= 0 ? "#34d399" : "#f87171", fontWeight: 600 }}>
                        {gl >= 0 ? "+" : ""}
                        {fmtUsd(gl)} ({glPct >= 0 ? "+" : ""}
                        {glPct.toFixed(1)}%)
                      </td>
                      <td>
                        <span className="badge badge-muted">{lot.source || "SYNCED"}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Quarterly Basket Changes Feed */}
      {portfolio?.recentIndexChanges && portfolio.recentIndexChanges.length > 0 && (
        <div className="card">
          <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 10 }}>
            Recent Quarterly {account.benchmark} Basket Changes
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {portfolio.recentIndexChanges.slice(0, 16).map((ch, i) => (
              <span
                key={`${ch.ticker}-${i}`}
                className={`badge ${
                  ch.change_type === "ADDED"
                    ? "badge-emerald"
                    : ch.change_type === "REMOVED"
                      ? "badge-danger"
                      : "badge-blue"
                }`}
              >
                {ch.change_type} {ch.ticker} ({ch.quarter_label})
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
