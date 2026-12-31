import React from "react";
import { ShieldAlert, Sparkles, TrendingDown, Clock } from "lucide-react";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from "recharts";
import type { AccountConfig, TlhSummaryPayload } from "../types";

interface Props {
  accounts: AccountConfig[];
  selectedAccountId: string | null;
  summary: TlhSummaryPayload | null;
  scopeAllAccounts: boolean;
  onToggleScope: (all: boolean) => void;
}

const fmtUsd = (v: number) =>
  v.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });

export const TaxLossHarvestingPanel: React.FC<Props> = ({
  accounts,
  selectedAccountId,
  summary,
  scopeAllAccounts,
  onToggleScope,
}) => {
  const acctNameMap = new Map(accounts.map((a) => [a.id, a.label]));
  const totals = summary?.totals || {
    totalEvents: 0,
    tlhEventsCount: 0,
    totalHarvestedLossUsd: 0,
    totalEstimatedTaxSavingsUsd: 0,
    totalSoldUsd: 0,
    totalBoughtUsd: 0,
  };
  const locks = summary?.activeWashSaleLocks || [];
  const events = summary?.events || [];
  const monthly = summary?.monthly || [];

  const todayMs = new Date(new Date().toISOString().slice(0, 10)).getTime();

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 18, display: "flex", alignItems: "center", gap: 8 }}>
            <Sparkles size={18} color="#34d399" /> Tax-Loss Harvesting &amp; Wash-Sale Shield
          </h2>
          <div style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 3 }}>
            Deterministic QP Direct-Indexing Algorithm · Strict Cross-Account 31-Day Wash-Sale Protection
          </div>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button
            className={`btn ${!scopeAllAccounts ? "btn-primary" : "btn-secondary"}`}
            onClick={() => onToggleScope(false)}
            disabled={!selectedAccountId}
          >
            Selected Account
          </button>
          <button
            className={`btn ${scopeAllAccounts ? "btn-primary" : "btn-secondary"}`}
            onClick={() => onToggleScope(true)}
          >
            All Connected Accounts ({accounts.length})
          </button>
        </div>
      </div>

      {/* Prominent TLH Totals KPIs */}
      <div className="kpi-grid">
        <div
          className="card"
          style={{
            borderColor: "rgba(16, 185, 129, 0.45)",
            background: "linear-gradient(135deg, rgba(16,185,129,0.12), var(--surface))",
          }}
        >
          <div className="kpi-label" style={{ color: "#34d399" }}>
            Total Loss Harvested So Far
          </div>
          <div className="kpi-value" style={{ color: "#34d399" }}>
            {fmtUsd(totals.totalHarvestedLossUsd)}
          </div>
          <div className="kpi-sub">Across {totals.tlhEventsCount} harvesting event(s)</div>
        </div>

        <div className="card">
          <div className="kpi-label">Estimated Tax Savings</div>
          <div className="kpi-value">{fmtUsd(totals.totalEstimatedTaxSavingsUsd)}</div>
          <div className="kpi-sub">Based on configured short-term tax rate</div>
        </div>

        <div className="card">
          <div className="kpi-label">Total Harvest &amp; Rebalance Volume</div>
          <div className="kpi-value">{fmtUsd(totals.totalSoldUsd)}</div>
          <div className="kpi-sub">Reinvested: {fmtUsd(totals.totalBoughtUsd)}</div>
        </div>

        <div className="card">
          <div className="kpi-label">Active 31-Day Wash-Sale Locks</div>
          <div className="kpi-value" style={{ color: locks.length > 0 ? "#fbbf24" : "#34d399" }}>
            {locks.length}
          </div>
          <div className="kpi-sub">Enforced across all {accounts.length} Alpaca account(s)</div>
        </div>
      </div>

      {/* Cumulative Tax-Loss Harvesting Chart */}
      <div className="card">
        <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 12, display: "flex", alignItems: "center", gap: 8 }}>
          <TrendingDown size={16} color="#34d399" /> Cumulative Harvested Tax Losses ($)
        </div>
        {monthly.length === 0 ? (
          <div style={{ padding: 28, textAlign: "center", color: "var(--muted)", fontSize: 13 }}>
            No harvesting events recorded yet. Once you run a manual or automated TLH rebalance, cumulative
            harvested losses will plot here.
          </div>
        ) : (
          <div style={{ width: "100%", height: 220 }}>
            <ResponsiveContainer>
              <AreaChart data={monthly}>
                <defs>
                  <linearGradient id="tlhGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10b981" stopOpacity={0.45} />
                    <stop offset="95%" stopColor="#10b981" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#233046" />
                <XAxis dataKey="month" stroke="#94a3b8" fontSize={12} />
                <YAxis stroke="#94a3b8" fontSize={12} tickFormatter={(v) => `$${v}`} />
                <Tooltip
                  contentStyle={{ background: "#111827", border: "1px solid #233046", borderRadius: 8 }}
                  formatter={(value: number) => [fmtUsd(value), "Cumulative Loss Harvested"]}
                />
                <Area type="monotone" dataKey="cumulativeLossUsd" stroke="#10b981" strokeWidth={2.5} fill="url(#tlhGrad)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Ironclad Cross-Account 31-Day Wash-Sale Lockout Monitor */}
      <div className="card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 15, display: "flex", alignItems: "center", gap: 8 }}>
              <ShieldAlert size={16} color="#fbbf24" /> Active Cross-Account Wash-Sale Lockouts (31-Day Buffer)
            </div>
            <div style={{ fontSize: 12, color: "var(--muted)" }}>
              Combines local trades, cloud cron trades, dual-class groups (GOOG/GOOGL, BRK.A/B), and live Alpaca fills
            </div>
          </div>
        </div>

        {locks.length === 0 ? (
          <div style={{ padding: 18, color: "#34d399", fontSize: 13 }}>
            All tickers are currently wash-sale clear across your connected Alpaca accounts.
          </div>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Ticker</th>
                <th>Identical Group</th>
                <th>Restriction</th>
                <th>Source Account</th>
                <th>Trigger Date</th>
                <th>Safe Unlock Date</th>
                <th>Days Left</th>
                <th>Origin</th>
              </tr>
            </thead>
            <tbody>
              {locks.map((lk) => {
                const expMs = new Date(lk.expiresOn).getTime();
                const daysLeft = Math.max(0, Math.ceil((expMs - todayMs) / 86400000));
                return (
                  <tr key={lk.id}>
                    <td style={{ fontWeight: 700 }}>{lk.ticker}</td>
                    <td style={{ fontSize: 12, color: "var(--muted)" }}>{lk.identicalGroup}</td>
                    <td>
                      <span className={`badge ${lk.lockType === "LOSS_SALE_BUY_LOCK" ? "badge-danger" : "badge-amber"}`}>
                        {lk.lockType === "LOSS_SALE_BUY_LOCK" ? "BUY BLOCKED" : "LOSS-SELL BLOCKED"}
                      </span>
                    </td>
                    <td>{acctNameMap.get(lk.sourceAccountId) || lk.sourceAccountId.slice(0, 8)}</td>
                    <td>{lk.triggerDate}</td>
                    <td style={{ fontWeight: 600 }}>{lk.expiresOn}</td>
                    <td>
                      <span className="badge badge-amber">
                        <Clock size={11} /> {daysLeft}d
                      </span>
                    </td>
                    <td style={{ fontSize: 11.5, color: "var(--muted)" }}>{lk.source}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Historical Event Ledger */}
      <div className="card">
        <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 10 }}>
          Rebalance &amp; Tax-Loss Harvesting Event Ledger ({events.length})
        </div>
        {events.length === 0 ? (
          <div style={{ padding: 18, color: "var(--muted)", fontSize: 13 }}>
            No executed events yet.
          </div>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Account</th>
                <th>Type / Source</th>
                <th>Benchmark</th>
                <th>Harvested Loss</th>
                <th>Est. Tax Saved</th>
                <th>Sold / Bought</th>
                <th>Drift (Pre → Post)</th>
              </tr>
            </thead>
            <tbody>
              {events.map((ev) => (
                <tr key={ev.id}>
                  <td>{ev.executedAt.slice(0, 10)}</td>
                  <td>{acctNameMap.get(ev.accountId) || ev.accountId.slice(0, 8)}</td>
                  <td>
                    <span className="badge badge-blue">{ev.eventType}</span>{" "}
                    <span className="badge badge-muted">{ev.executionSource}</span>
                  </td>
                  <td>{ev.benchmark}</td>
                  <td style={{ color: ev.harvestedLossUsd > 0 ? "#34d399" : "var(--muted)", fontWeight: 700 }}>
                    {fmtUsd(ev.harvestedLossUsd)}
                  </td>
                  <td>{fmtUsd(ev.estimatedTaxSavingsUsd)}</td>
                  <td style={{ fontSize: 12 }}>
                    {fmtUsd(ev.totalSoldUsd)} / {fmtUsd(ev.totalBoughtUsd)}
                  </td>
                  <td style={{ fontSize: 12 }}>
                    {(ev.preDriftPct * 100).toFixed(2)}% → {(ev.postDriftPct * 100).toFixed(2)}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
