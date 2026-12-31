import React, { useState } from "react";
import { AlertTriangle, CloudUpload, ShieldCheck, X } from "lucide-react";
import { formatUserError } from "../utils/formatError";
import type { AccountConfig } from "../types";

interface Props {
  account: AccountConfig;
  onEnabled: (
    account: AccountConfig,
    message: string,
    meta?: { adHocRebalanceTriggered?: boolean; marketIsOpen?: boolean }
  ) => void;
  onClose: () => void;
}

export const EnableAutoRebalanceModal: React.FC<Props> = ({ account, onEnabled, onClose }) => {
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleEnable = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await window.easybasket.enableAutoRebalance({
        accountId: account.id,
        apiKey,
        apiSecret,
        confirmedServerStorage: acknowledged,
      });
      onEnabled(res.account, res.message, {
        adHocRebalanceTriggered: res.adHocRebalanceTriggered,
        marketIsOpen: res.marketIsOpen,
      });
    } catch (err) {
      setError(formatUserError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-panel">
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <AlertTriangle size={20} color="#f59e0b" />
            <div style={{ fontWeight: 700, fontSize: 16 }}>
              Enable Automatic Rebalancing ({account.label})
            </div>
          </div>
          <button className="btn btn-secondary" onClick={onClose} style={{ padding: 6 }}>
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleEnable}>
          <div className="modal-body">
            <div className="banner-warning">
              <strong>Security Warning — Cloud API Key Storage:</strong>
              <br />
              To automatically rebalance <strong>{account.label}</strong> when drift exceeds{" "}
              <strong>{(account.driftThresholdPct * 100).toFixed(1)}%</strong> (and run scheduled Tax-Loss
              Harvesting if enabled), <strong>your Alpaca API key will be sent to EasyBasket servers</strong>{" "}
              and stored KMS-encrypted in <strong>AWS Secrets Manager</strong>.
              <br />
              <br />
              For your protection, we never silently upload your local key — please{" "}
              <strong>re-enter your Alpaca API Key &amp; Secret below</strong> to confirm. While Automatic
              Rebalancing is ON, the manual Rebalance button is disabled. Turning Automatic Rebalancing OFF will{" "}
              <strong>permanently delete</strong> your key from AWS Secrets Manager immediately.
            </div>

            <div className="banner-privacy">
              <ShieldCheck size={18} color="#34d399" style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong style={{ color: "#34d399" }}>No Withdrawal Access:</strong> Alpaca Trading API keys{" "}
                <strong>can never be used to withdraw funds</strong>, initiate ACH/wire transfers, or change your
                bank account. They only have permission to read positions and submit trades to rebalance your
                portfolio—and you can revoke your key anytime in Alpaca.
              </div>
            </div>

            {error && <div className="banner-danger">{error}</div>}

            <div>
              <label className="field-label">Re-enter Alpaca API Key ID</label>
              <input
                type="text"
                required
                placeholder="PK... or AK..."
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </div>

            <div>
              <label className="field-label">Re-enter Alpaca Secret Key</label>
              <input
                type="password"
                required
                placeholder="Re-enter your Alpaca secret key"
                value={apiSecret}
                onChange={(e) => setApiSecret(e.target.value)}
              />
            </div>

            <label style={{ display: "flex", alignItems: "flex-start", gap: 10, fontSize: 13, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(e) => setAcknowledged(e.target.checked)}
                style={{ width: 16, height: 16, marginTop: 2 }}
              />
              <span>
                I understand and authorize EasyBasket to send my re-entered Alpaca API credentials to AWS Secrets
                Manager for scheduled automatic rebalancing of <strong>{account.label}</strong>.
              </span>
            </label>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Keep Manual (Local Only)
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!acknowledged || !apiKey.trim() || !apiSecret.trim() || loading}
            >
              <CloudUpload size={15} />
              {loading ? "Encrypting & Enabling..." : "Confirm & Enable Auto-Rebalance"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
