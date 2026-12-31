import React from "react";
import { ShieldCheck, Trash2, CheckCircle2 } from "lucide-react";

interface Props {
  accountLabel: string;
  deletedAtUtc: string;
  forceDeletedWithoutRecovery: boolean;
  message: string;
  onClose: () => void;
}

export const DisableAutoRebalanceModal: React.FC<Props> = ({
  accountLabel,
  deletedAtUtc,
  forceDeletedWithoutRecovery,
  message,
  onClose,
}) => {
  return (
    <div className="modal-backdrop">
      <div className="modal-panel">
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <CheckCircle2 size={20} color="#34d399" />
            <div style={{ fontWeight: 700, fontSize: 16 }}>
              API Key Permanently Deleted from Servers
            </div>
          </div>
        </div>

        <div className="modal-body">
          <div className="banner-privacy">
            <ShieldCheck size={20} color="#34d399" style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>{accountLabel}</strong> is back in <strong>Manual (Local-Only) Mode</strong>.
              <br />
              {message}
            </div>
          </div>

          <div
            style={{
              background: "var(--bg)",
              border: "1px solid var(--border)",
              borderRadius: 10,
              padding: 14,
              fontSize: 12.5,
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700 }}>
              <Trash2 size={14} color="#34d399" /> Deletion Audit Receipt
            </div>
            <div style={{ color: "var(--muted)" }}>
              Status: <strong style={{ color: "#34d399" }}>PURGED FROM AWS SECRETS MANAGER</strong>
            </div>
            <div style={{ color: "var(--muted)" }}>
              Force Delete Without Recovery Window:{" "}
              <strong style={{ color: "var(--text)" }}>{forceDeletedWithoutRecovery ? "YES (Immediate)" : "Scheduled"}</strong>
            </div>
            <div style={{ color: "var(--muted)" }}>
              Confirmed Timestamp (UTC): <strong style={{ color: "var(--text)" }}>{deletedAtUtc}</strong>
            </div>
            <div style={{ color: "var(--muted)" }}>
              Manual Rebalance Button: <strong style={{ color: "#34d399" }}>RE-ENABLED</strong>
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <button className="btn btn-primary" onClick={onClose}>
            Understood
          </button>
        </div>
      </div>
    </div>
  );
};
