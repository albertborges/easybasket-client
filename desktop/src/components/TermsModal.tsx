import React, { useState } from "react";
import { ShieldAlert, ShieldCheck, X } from "lucide-react";
import { CURRENT_TOS_VERSION, TERMS_OF_SERVICE_SECTIONS } from "../constants/termsOfService";

interface Props {
  readOnly?: boolean;
  onAccept?: () => Promise<void>;
  onClose?: () => void;
}

export const TermsModal: React.FC<Props> = ({ readOnly = false, onAccept, onClose }) => {
  const [agreeRisk, setAgreeRisk] = useState(false);
  const [agreeLocalKeys, setAgreeLocalKeys] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleConfirm = async () => {
    if (!onAccept) return;
    setSubmitting(true);
    try {
      await onAccept();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-panel" style={{ maxWidth: 680 }}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <ShieldAlert size={20} color="#f59e0b" />
            <div>
              <div style={{ fontWeight: 700, fontSize: 16 }}>
                EasyBasket Terms of Service &amp; Relinquishment of Risk
              </div>
              <div style={{ fontSize: 12, color: "var(--muted)" }}>
                Version {CURRENT_TOS_VERSION} · easybasket.io
              </div>
            </div>
          </div>
          {readOnly && onClose && (
            <button className="btn btn-secondary" onClick={onClose} style={{ padding: 6 }}>
              <X size={16} />
            </button>
          )}
        </div>

        <div className="modal-body">
          <div className="banner-privacy">
            <ShieldCheck size={18} color="#34d399" style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>Your API Keys Stay Strictly Local by Default:</strong> Unless you explicitly toggle{" "}
              <strong>Automatic Rebalancing ON</strong> and re-enter your Alpaca key, your API keys never leave
              your computer and are encrypted locally via your OS Keychain.
            </div>
          </div>

          <div
            style={{
              background: "var(--bg)",
              border: "1px solid var(--border)",
              borderRadius: 10,
              padding: 16,
              maxHeight: 330,
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: 14,
              fontSize: 13,
              lineHeight: 1.55,
            }}
          >
            {TERMS_OF_SERVICE_SECTIONS.map((sec) => (
              <div key={sec.heading}>
                <div style={{ fontWeight: 700, color: "#f8fafc", marginBottom: 4 }}>{sec.heading}</div>
                <div style={{ color: "#cbd5e1" }}>{sec.body}</div>
              </div>
            ))}
          </div>

          {!readOnly && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <label style={{ display: "flex", alignItems: "flex-start", gap: 10, fontSize: 13, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={agreeRisk}
                  onChange={(e) => setAgreeRisk(e.target.checked)}
                  style={{ width: 16, height: 16, marginTop: 2 }}
                />
                <span>
                  I have read and agree to the Terms of Service, and I{" "}
                  <strong>relinquish EasyBasket of any responsibility, liability, or risk</strong> arising from
                  my use of this software, including market, execution, software, or IRS wash-sale outcomes.
                </span>
              </label>

              <label style={{ display: "flex", alignItems: "flex-start", gap: 10, fontSize: 13, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={agreeLocalKeys}
                  onChange={(e) => setAgreeLocalKeys(e.target.checked)}
                  style={{ width: 16, height: 16, marginTop: 2 }}
                />
                <span>
                  I understand that my Alpaca API keys stay <strong>100% local to this desktop app</strong> when
                  Automatic Rebalancing is OFF, and will only be transmitted to AWS Secrets Manager if I
                  explicitly turn Automatic Rebalancing ON.
                </span>
              </label>
            </div>
          )}
        </div>

        <div className="modal-footer">
          {readOnly ? (
            <button className="btn btn-primary" onClick={onClose}>
              Close
            </button>
          ) : (
            <button
              className="btn btn-primary"
              disabled={!agreeRisk || !agreeLocalKeys || submitting}
              onClick={handleConfirm}
            >
              {submitting ? "Recording Acceptance..." : "I Accept Terms & Assume All Risk"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
