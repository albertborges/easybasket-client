import React, { useState } from "react";
import { Plus, Shield, Cloud, FileText, LogOut, Trash2, Sparkles, Pencil, Check, X, MessageSquarePlus } from "lucide-react";
import { EasyBasketLogo } from "./EasyBasketLogo";
import type { AccountConfig, AuthSession } from "../types";

interface Props {
  session: AuthSession;
  accounts: AccountConfig[];
  selectedAccountId: string | null;
  onSelectAccount: (id: string) => void;
  onOpenAddAccount: () => void;
  onRenameAccount: (id: string, newLabel: string) => Promise<void>;
  onDeleteAccount: (id: string) => void;
  onOpenFeedback: () => void;
  onOpenTerms: () => void;
  onSignOut: () => void;
}

export const Sidebar: React.FC<Props> = ({
  session,
  accounts,
  selectedAccountId,
  onSelectAccount,
  onOpenAddAccount,
  onRenameAccount,
  onDeleteAccount,
  onOpenFeedback,
  onOpenTerms,
  onSignOut,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState("");
  const [saving, setSaving] = useState(false);

  const commitSidebarRename = async (acct: AccountConfig) => {
    const trimmed = draftLabel.trim().slice(0, 128);
    if (!trimmed || trimmed === acct.label) {
      setEditingId(null);
      return;
    }
    setSaving(true);
    try {
      await onRenameAccount(acct.id, trimmed);
      setEditingId(null);
    } finally {
      setSaving(false);
    }
  };
  return (
    <aside className="sidebar">
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "4px 4px 8px" }}>
        <EasyBasketLogo size={36} />
        <div>
          <div style={{ fontWeight: 800, fontSize: 16 }}>EasyBasket</div>
          <div style={{ fontSize: 11, color: "var(--muted)" }}>easybasket.io</div>
        </div>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "0 4px" }}>
        <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
          Broker Accounts ({accounts.length})
        </span>
        <button className="btn btn-primary" onClick={onOpenAddAccount} style={{ padding: "5px 9px", fontSize: 12 }}>
          <Plus size={14} /> Add
        </button>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8, flex: 1 }}>
        {accounts.length === 0 ? (
          <div
            style={{
              border: "1px dashed var(--border)",
              borderRadius: 10,
              padding: 16,
              textAlign: "center",
              fontSize: 12.5,
              color: "var(--muted)",
            }}
          >
            No brokerage accounts connected yet. Add Alpaca or Interactive Brokers accounts — each tracks its own basket &amp; lot ledger.
          </div>
        ) : (
          accounts.map((acct) => {
            const active = acct.id === selectedAccountId;
            return (
              <div
                key={acct.id}
                onClick={() => onSelectAccount(acct.id)}
                style={{
                  background: active ? "var(--surface-2)" : "transparent",
                  border: `1px solid ${active ? "var(--accent)" : "var(--border)"}`,
                  borderRadius: 10,
                  padding: "11px 12px",
                  cursor: "pointer",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                  {editingId === acct.id ? (
                    <div
                      style={{ display: "flex", alignItems: "center", gap: 4, flex: 1 }}
                      onClick={(e) => e.stopPropagation()}
                    >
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
                            commitSidebarRename(acct);
                          } else if (e.key === "Escape") {
                            setEditingId(null);
                          }
                        }}
                        style={{
                          padding: "3px 7px",
                          fontSize: 13,
                          fontWeight: 700,
                          borderRadius: 6,
                        }}
                      />
                      <button
                        type="button"
                        title="Save name"
                        disabled={saving}
                        onClick={() => commitSidebarRename(acct)}
                        className="info-trigger"
                        style={{ color: "#34d399", padding: 3 }}
                      >
                        <Check size={13} />
                      </button>
                      <button
                        type="button"
                        title="Cancel"
                        disabled={saving}
                        onClick={() => setEditingId(null)}
                        className="info-trigger"
                        style={{ padding: 3 }}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  ) : (
                    <>
                      <div style={{ fontWeight: 700, fontSize: 13.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {acct.label}
                      </div>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
                        <button
                          type="button"
                          title="Rename account"
                          aria-label={`Rename ${acct.label}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingId(acct.id);
                            setDraftLabel(acct.label);
                          }}
                          className="info-trigger"
                          style={{ padding: 3 }}
                        >
                          <Pencil size={12} />
                        </button>
                        <button
                          type="button"
                          title="Remove account"
                          aria-label={`Remove ${acct.label}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteAccount(acct.id);
                          }}
                          className="info-trigger"
                          style={{ padding: 3 }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </>
                  )}
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                  <span className="badge badge-blue">{acct.benchmark}</span>
                  <span className="badge badge-muted">{acct.brokerType === "IBKR" ? "IBKR" : "ALPACA"}</span>
                  <span className="badge badge-muted">{acct.lotAccountingMethod}</span>
                  <span className="badge badge-muted">{acct.isPaper ? "PAPER" : "LIVE"}</span>
                  {acct.sleeveMode === "VIRTUAL_SLEEVE" && (
                    <span className="badge badge-blue">SLEEVE</span>
                  )}
                  {acct.autoRebalanceEnabled ? (
                    <span className="badge badge-amber">
                      <Cloud size={10} /> AUTO
                    </span>
                  ) : (
                    <span className="badge badge-emerald">
                      <Shield size={10} /> LOCAL
                    </span>
                  )}
                  {acct.tlhEnabled && (
                    <span className="badge badge-emerald">
                      <Sparkles size={10} /> TLH
                    </span>
                  )}
                </div>

                {acct.alpacaAccountNumber && (
                  <div style={{ fontSize: 11, color: "var(--muted)" }}>#{acct.alpacaAccountNumber}</div>
                )}
              </div>
            );
          })
        )}
      </div>

      <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontSize: 12, color: "var(--muted)", padding: "0 4px" }}>
          <div style={{ color: "var(--text)", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis" }}>
            {session.displayName}
          </div>
          <div style={{ fontSize: 11, overflow: "hidden", textOverflow: "ellipsis" }}>
            {session.email} ·{" "}
            {session.isLocalDevSession ? (
              <span style={{ color: "#f59e0b", fontWeight: 700 }}>LOCAL DEV (NO BACKEND)</span>
            ) : (
              session.provider
            )}
          </div>
        </div>
        <button
          className="btn btn-secondary"
          onClick={onOpenFeedback}
          style={{ width: "100%", fontSize: 12, padding: "7px 10px" }}
        >
          <MessageSquarePlus size={13} color="#34d399" /> Feedback &amp; Bug Report
        </button>
        <div style={{ display: "flex", gap: 6 }}>
          <button className="btn btn-secondary" onClick={onOpenTerms} style={{ flex: 1, fontSize: 12, padding: "7px 8px" }}>
            <FileText size={13} /> Terms
          </button>
          <button className="btn btn-secondary" onClick={onSignOut} style={{ flex: 1, fontSize: 12, padding: "7px 8px" }}>
            <LogOut size={13} /> Sign Out
          </button>
        </div>
      </div>
    </aside>
  );
};
