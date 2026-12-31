import React, { useState } from "react";
import { Cloud, KeyRound, ShieldCheck, X } from "lucide-react";
import { formatUserError } from "../utils/formatError";
import type { AccountConfig } from "../types";

interface Props {
  account: AccountConfig;
  onUpdated: (account: AccountConfig, syncedToCloud: boolean) => void;
  onClose: () => void;
}

export const UpdateApiKeyModal: React.FC<Props> = ({ account, onUpdated, onClose }) => {
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [syncToCloud, setSyncToCloud] = useState(account.autoRebalanceEnabled);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const shouldSyncCloud = Boolean(account.autoRebalanceEnabled && syncToCloud);
      const res = await window.easybasket.updateLocalKey(
        account.id,
        apiKey.trim(),
        apiSecret.trim(),
        shouldSyncCloud
      );
      onUpdated(res.account, Boolean(res.syncedToCloud));
    } catch (err) {
      setError(formatUserError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-panel" style={{ maxWidth: 520 }}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
            <KeyRound size={18} color="#34d399" />
            <div>
              <div style={{ fontWeight: 700, fontSize: 16 }}>Update Alpaca API Keys</div>
              <div style={{ fontSize: 12, color: "var(--muted)" }}>
                {account.label} · {account.isPaper ? "Paper Trading" : "Live Brokerage"}
                {account.alpacaAccountNumber ? ` · #${account.alpacaAccountNumber}` : ""}
              </div>
            </div>
          </div>
          <button type="button" className="btn btn-secondary" onClick={onClose} style={{ padding: 6 }}>
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="modal-body">
            {error && <div className="banner-danger">{error}</div>}

            <div className="banner-privacy" style={{ fontSize: 12.5 }}>
              <ShieldCheck size={17} color="#34d399" style={{ flexShrink: 0 }} />
              <div>
                {account.autoRebalanceEnabled ? (
                  <>
                    Your new key will be verified with Alpaca and saved encrypted in your local OS Keychain.
                    Use the option below to also update your cloud Automatic Rebalancing key in AWS Secrets Manager.
                  </>
                ) : (
                  <>
                    <strong>Stays Strictly Local:</strong> Automatic Rebalancing is OFF, so your updated Alpaca API
                    key is encrypted in your computer&rsquo;s OS Keychain and never leaves this device.
                  </>
                )}
              </div>
            </div>

            <div>
              <label className="field-label">Alpaca API Key ID ({account.isPaper ? "Paper · PK..." : "Live · AK..."})</label>
              <input
                type="text"
                required
                autoFocus
                placeholder={account.isPaper ? "PK..." : "AK..."}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </div>

            <div>
              <label className="field-label">Alpaca Secret Key</label>
              <input
                type="password"
                required
                placeholder="Paste your Alpaca API secret key"
                value={apiSecret}
                onChange={(e) => setApiSecret(e.target.value)}
              />
            </div>

            {account.autoRebalanceEnabled && (
              <label
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 9,
                  fontSize: 12.5,
                  padding: "10px 12px",
                  borderRadius: 8,
                  background: "var(--surface-2)",
                  border: "1px solid rgba(245, 158, 11, 0.35)",
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={syncToCloud}
                  onChange={(e) => setSyncToCloud(e.target.checked)}
                  style={{ width: 15, height: 15, marginTop: 2 }}
                />
                <span>
                  <strong style={{ color: "#fbbf24" }}>
                    <Cloud size={12} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                    Also update cloud key in AWS Secrets Manager
                  </strong>
                  <div style={{ color: "var(--muted)", marginTop: 2 }}>
                    Keep checked if you regenerated/rotated your Alpaca key. Uncheck if AWS already has the
                    current key and you only need to refresh your local desktop Keychain.
                  </div>
                </span>
              </label>
            )}

            <div style={{ fontSize: 11.5, color: "var(--muted)" }}>
              Alpaca trading API keys can never withdraw funds or initiate bank transfers — they only read
              positions and submit rebalancing trades.
            </div>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving
                ? "Verifying with Alpaca..."
                : account.autoRebalanceEnabled && syncToCloud
                  ? "Verify & Update Local + Cloud"
                  : "Verify & Save Locally"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
