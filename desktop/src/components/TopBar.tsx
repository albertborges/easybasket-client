import React, { useEffect, useState } from "react";
import { RefreshCw, Scale, ShieldCheck, Cloud, KeyRound, Pencil, Check, X } from "lucide-react";
import { InfoTooltip } from "./InfoTooltip";
import { BENCHMARK_LABELS, type AccountConfig, type DriftSummary } from "../types";

interface Props {
  account: AccountConfig | null;
  drift: DriftSummary | null;
  loading: boolean;
  onRefresh: () => void;
  onClickRebalance: () => void;
  onOpenUpdateApiKey: () => void;
  onToggleAutoRebalance: (nextEnabled: boolean) => void;
  onRenameAccount: (accountId: string, newLabel: string) => Promise<void>;
}

export const TopBar: React.FC<Props> = ({
  account,
  drift,
  loading,
  onRefresh,
  onClickRebalance,
  onOpenUpdateApiKey,
  onToggleAutoRebalance,
  onRenameAccount,
}) => {
  const [editing, setEditing] = useState(false);
  const [draftLabel, setDraftLabel] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEditing(false);
    setDraftLabel(account?.label || "");
  }, [account?.id, account?.label]);

  const commitRename = async () => {
    if (!account) return;
    const trimmed = draftLabel.trim().slice(0, 128);
    if (!trimmed || trimmed === account.label) {
      setEditing(false);
      setDraftLabel(account.label);
      return;
    }
    setSaving(true);
    try {
      await onRenameAccount(account.id, trimmed);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };
  if (!account) {
    return (
      <header className="topbar">
        <div>
          <div style={{ fontWeight: 700, fontSize: 16 }}>Welcome to EasyBasket</div>
          <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
            Connect Alpaca or Interactive Brokers locally to track US Large Cap 500 (US500) or US Top 100 Growth/Tech (US100)
          </div>
        </div>
      </header>
    );
  }

  const driftDetected = Boolean(drift?.driftExceedsThreshold);
  const autoOn = account.autoRebalanceEnabled;
  const isIbkr = account.brokerType === "IBKR";

  return (
    <header className="topbar">
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {editing ? (
              <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <input
                  type="text"
                  autoFocus
                  maxLength={128}
                  disabled={saving}
                  value={draftLabel}
                  onChange={(e) => setDraftLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitRename();
                    } else if (e.key === "Escape") {
                      setEditing(false);
                      setDraftLabel(account.label);
                    }
                  }}
                  style={{
                    width: 210,
                    padding: "4px 8px",
                    fontSize: 15,
                    fontWeight: 700,
                    borderRadius: 6,
                  }}
                />
                <button
                  type="button"
                  title="Save name"
                  disabled={saving}
                  onClick={commitRename}
                  className="info-trigger"
                  style={{ color: "#34d399", padding: 4 }}
                >
                  <Check size={15} />
                </button>
                <button
                  type="button"
                  title="Cancel"
                  disabled={saving}
                  onClick={() => {
                    setEditing(false);
                    setDraftLabel(account.label);
                  }}
                  className="info-trigger"
                  style={{ padding: 4 }}
                >
                  <X size={15} />
                </button>
              </div>
            ) : (
              <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <h1
                  style={{ margin: 0, fontSize: 18, cursor: "pointer" }}
                  title="Double-click to rename account"
                  onDoubleClick={() => {
                    setDraftLabel(account.label);
                    setEditing(true);
                  }}
                >
                  {account.label}
                </h1>
                <button
                  type="button"
                  className="info-trigger"
                  title="Rename account"
                  aria-label="Rename account"
                  onClick={() => {
                    setDraftLabel(account.label);
                    setEditing(true);
                  }}
                  style={{ padding: 4 }}
                >
                  <Pencil size={13} />
                </button>
              </div>
            )}
            <span className="badge badge-blue">{BENCHMARK_LABELS[account.benchmark]}</span>
            <span className="badge badge-muted">
              {isIbkr ? "IBKR Gateway" : "Alpaca"} · {account.lotAccountingMethod}
            </span>
            <span className="badge badge-muted">{account.isPaper ? "Paper" : "Live"}</span>
          </div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 3 }}>
            {autoOn ? (
              <span style={{ color: "#fbbf24" }}>
                <Cloud size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                Automatic Rebalancing ON — encrypted Alpaca key stored in AWS Secrets Manager
              </span>
            ) : (
              <span style={{ color: "#34d399" }}>
                <ShieldCheck size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                {isIbkr
                  ? `Local IBKR Client Portal Gateway (${account.ibkrGatewayUrl || "https://localhost:5000"}) — zero credentials leave this machine`
                  : "Manual Mode — Alpaca API key stays 100% local on this desktop"}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* UPPER-RIGHT CONTROLS: API Keys, Refresh, Manual Rebalance Button (disabled when Auto ON), and Auto-Rebalance Toggle */}
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        {!isIbkr && (
          <button
            className="btn btn-secondary"
            onClick={onOpenUpdateApiKey}
            title="Update or rotate Alpaca API keys for this account"
          >
            <KeyRound size={14} />
            API Keys
          </button>
        )}

        <button className="btn btn-secondary" onClick={onRefresh} disabled={loading} title="Refresh portfolio & tax lots">
          <RefreshCw size={14} className={loading ? "spin" : ""} />
          {loading ? "Syncing..." : "Refresh"}
        </button>

        <button
          className={driftDetected && !autoOn ? "btn btn-primary" : "btn btn-secondary"}
          disabled={autoOn || loading}
          onClick={onClickRebalance}
          title={
            autoOn
              ? "Disabled while Automatic Rebalancing is enabled"
              : driftDetected
                ? "Drift detected — click to preview and execute rebalance locally"
                : "Preview manual rebalance or TLH run locally"
          }
        >
          <Scale size={15} />
          {autoOn ? "Rebalance (Auto Managed)" : driftDetected ? "Rebalance Now (Drift)" : "Rebalance"}
        </button>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "6px 12px",
            borderRadius: 10,
            background: "var(--surface-2)",
            border: `1px solid ${autoOn ? "rgba(245,158,11,0.45)" : "var(--border)"}`,
            opacity: isIbkr ? 0.65 : 1,
          }}
        >
          <div style={{ textAlign: "right" }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 4 }}>
              <InfoTooltip
                label="Automatic Rebalancing info"
                text={
                  isIbkr
                    ? "Interactive Brokers retail accounts connect through your local Client Portal Gateway (localhost:5000), so rebalancing runs strictly locally on your desktop."
                    : "When OFF, your Alpaca API key stays 100% local in your OS Keychain and you rebalance manually. When ON, EasyBasket asks you to re-confirm your Alpaca key, stores it encrypted in AWS Secrets Manager, and runs daily cloud rebalancing & tax-loss harvesting automatically. Turning it OFF immediately force-deletes your key from AWS."
                }
              />
              <span>Automatic Rebalancing</span>
            </div>
            <div style={{ fontSize: 11, color: autoOn ? "#fbbf24" : "#34d399" }}>
              {isIbkr ? "Local Only (IBKR)" : autoOn ? "ON · Cloud Cron" : "OFF · Local Only"}
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoOn}
            aria-label="Toggle Automatic Rebalancing"
            disabled={isIbkr}
            className={`toggle-track ${autoOn ? "on" : ""}`}
            onClick={() => !isIbkr && onToggleAutoRebalance(!autoOn)}
          >
            <span className="toggle-thumb" />
          </button>
        </div>
      </div>
    </header>
  );
};
