import React, { useState } from "react";
import { Scale, ShieldAlert, CheckCircle2, X } from "lucide-react";
import { formatUserError } from "../utils/formatError";
import type { RebalancePlan } from "../types";

interface Props {
  accountLabel: string;
  plan: RebalancePlan;
  onExecute: () => Promise<void>;
  onClose: () => void;
}

const fmtUsd = (v: number) =>
  v.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });

export const RebalancePreviewModal: React.FC<Props> = ({ accountLabel, plan, onExecute, onClose }) => {
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleRun = async () => {
    setError(null);
    setExecuting(true);
    try {
      await onExecute();
    } catch (err) {
      setError(formatUserError(err));
      setExecuting(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-panel" style={{ maxWidth: 740 }}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Scale size={18} color="#34d399" />
            <div>
              <div style={{ fontWeight: 700, fontSize: 16 }}>
                Local Rebalance &amp; QP TLH Preview — {accountLabel}
              </div>
              <div style={{ fontSize: 12, color: "var(--muted)" }}>
                Orders execute directly from your desktop · Basket: {plan.benchmark} · Lots: {plan.lotAccountingMethod}
              </div>
            </div>
          </div>
          <button className="btn btn-secondary" onClick={onClose} style={{ padding: 6 }}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          {error && <div className="banner-danger">{error}</div>}

          <div style={{ fontSize: 13, color: "var(--muted)" }}>{plan.summaryReason}</div>

          {(plan.estimatedCommissionUsd ?? 0) > 0 && (
            <div
              style={{
                fontSize: 12.5,
                color: "#93c5fd",
                background: "rgba(56, 189, 248, 0.08)",
                border: "1px solid rgba(56, 189, 248, 0.28)",
                borderRadius: 8,
                padding: "8px 12px",
              }}
            >
              <strong>Est. IBKR Pro (Tiered) Commission:</strong> ~{fmtUsd(plan.estimatedCommissionUsd ?? 0)} across{" "}
              {plan.orders.length} order(s) (commission-aware $250 min order floor active).
            </div>
          )}

          <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10 }}>
            <div style={{ background: "var(--bg)", padding: 12, borderRadius: 10, border: "1px solid var(--border)" }}>
              <div className="kpi-label">Drift (Pre → Post)</div>
              <div style={{ fontWeight: 700, fontSize: 15 }}>
                {(plan.preDriftPct * 100).toFixed(2)}% →{" "}
                <span style={{ color: "#34d399" }}>{(plan.postDriftPct * 100).toFixed(2)}%</span>
              </div>
            </div>
            <div style={{ background: "var(--bg)", padding: 12, borderRadius: 10, border: "1px solid var(--border)" }}>
              <div className="kpi-label">Est. Tracking Error</div>
              <div style={{ fontWeight: 700, fontSize: 15 }}>
                {(plan.preTrackingErrorPct * 100).toFixed(2)}% →{" "}
                <span style={{ color: "#34d399" }}>{(plan.postTrackingErrorPct * 100).toFixed(2)}%</span>
              </div>
            </div>
            <div style={{ background: "var(--bg)", padding: 12, borderRadius: 10, border: "1px solid var(--border)" }}>
              <div className="kpi-label">Sold / Bought</div>
              <div style={{ fontWeight: 700, fontSize: 14 }}>
                {fmtUsd(plan.totalSoldUsd)} / {fmtUsd(plan.totalBoughtUsd)}
              </div>
            </div>
            <div style={{ background: "var(--bg)", padding: 12, borderRadius: 10, border: "1px solid var(--border)" }}>
              <div className="kpi-label">Est. Harvested Loss</div>
              <div style={{ fontWeight: 700, fontSize: 15, color: "#34d399" }}>
                {fmtUsd(plan.estimatedHarvestedLossUsd)}
              </div>
            </div>
          </div>

          {plan.skippedGainTrims && plan.skippedGainTrims.length > 0 && (
            <div className="banner-privacy" style={{ flexDirection: "column", alignItems: "stretch", gap: 4 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, color: "#34d399" }}>
                <CheckCircle2 size={15} /> Tax-Locked Protection Held {plan.skippedGainTrims.length} Appreciated Winner(s)
              </div>
              <div style={{ fontSize: 12, color: "var(--muted)" }}>
                Skipped overweight trim sells that would have triggered ~
                <strong style={{ color: "#34d399" }}>
                  {fmtUsd(plan.skippedGainTrims.reduce((acc, s) => acc + s.estimatedGainUsd, 0))}
                </strong>{" "}
                in taxable capital gains ({plan.skippedGainTrims.slice(0, 6).map((s) => s.ticker).join(", ")}
                {plan.skippedGainTrims.length > 6 ? `, +${plan.skippedGainTrims.length - 6} more` : ""}).
              </div>
            </div>
          )}

          {plan.blockedByWashSale.length > 0 && (
            <div className="banner-warning">
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, marginBottom: 4 }}>
                <ShieldAlert size={15} /> Wash-Sale Guard Blocked {plan.blockedByWashSale.length} Candidate Trade(s)
              </div>
              <ul style={{ margin: "4px 0 0 18px", padding: 0, fontSize: 12 }}>
                {plan.blockedByWashSale.slice(0, 6).map((b, i) => (
                  <li key={`${b.ticker}-${i}`}>
                    <strong>
                      {b.action} {b.ticker}:
                    </strong>{" "}
                    {b.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {plan.blockedByPdtGuard && plan.blockedByPdtGuard.length > 0 && (
            <div className="banner-warning" style={{ borderColor: "#60a5fa", background: "rgba(59,130,246,0.09)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, marginBottom: 4, color: "#93c5fd" }}>
                <ShieldAlert size={15} /> Same-Day Round-Trip / PDT Guard Deferred {plan.blockedByPdtGuard.length} Trade(s)
              </div>
              <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 4 }}>
                Blocked buying and selling the same stock on the same US trading day to prevent FINRA Pattern Day Trader (Rule 4210) and Good Faith Violations. Eligible next market day:
              </div>
              <ul style={{ margin: "4px 0 0 18px", padding: 0, fontSize: 12 }}>
                {plan.blockedByPdtGuard.slice(0, 6).map((b, i) => (
                  <li key={`pdt-${b.ticker}-${i}`}>
                    <strong>
                      {b.action} {b.ticker}
                    </strong>{" "}
                    — traded earlier today
                  </li>
                ))}
                {plan.blockedByPdtGuard.length > 6 && (
                  <li style={{ color: "var(--muted)" }}>+{plan.blockedByPdtGuard.length - 6} more ticker(s) traded today</li>
                )}
              </ul>
            </div>
          )}

          {plan.orders.length === 0 ? (
            plan.skippedGainTrims?.length || plan.blockedByWashSale.length || plan.blockedByPdtGuard?.length ? (
              <div className="banner-warning">
                <ShieldAlert size={18} color="#f59e0b" style={{ flexShrink: 0 }} />
                <div>
                  No trades queued right now — Tax-Locked protection, the 31-day Wash-Sale Guard, and/or the
                  Same-Day Round-Trip (PDT) Guard deferred candidate trades, and no excess cash is available.
                </div>
              </div>
            ) : (
              <div className="banner-privacy">
                <CheckCircle2 size={18} color="#34d399" />
                <div>No trades needed right now — your portfolio is aligned and no wash-sale-safe TLH lots qualify.</div>
              </div>
            )
          ) : (
            <div style={{ maxHeight: 280, overflowY: "auto", border: "1px solid var(--border)", borderRadius: 10 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Action</th>
                    <th>Ticker</th>
                    <th>Notional</th>
                    <th>Est. Qty</th>
                    <th>Est. Realized G/L</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.orders.map((o, i) => (
                    <tr key={`${o.action}-${o.ticker}-${i}`}>
                      <td>
                        <span className={`badge ${o.action === "BUY" ? "badge-emerald" : "badge-danger"}`}>
                          {o.action}
                        </span>
                      </td>
                      <td style={{ fontWeight: 700 }}>{o.ticker}</td>
                      <td>{fmtUsd(o.notionalUsd)}</td>
                      <td>{o.estimatedQty.toFixed(4)}</td>
                      <td style={{ color: o.estimatedRealizedGlUsd < 0 ? "#34d399" : "var(--muted)" }}>
                        {o.action === "SELL" ? fmtUsd(o.estimatedRealizedGlUsd) : "—"}
                      </td>
                      <td style={{ fontSize: 12, color: "var(--muted)" }}>{o.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose} disabled={executing}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={!plan.shouldExecute || plan.orders.length === 0 || executing}
            onClick={handleRun}
          >
            {executing ? "Submitting Orders Locally..." : `Execute ${plan.orders.length} Orders Locally`}
          </button>
        </div>
      </div>
    </div>
  );
};
