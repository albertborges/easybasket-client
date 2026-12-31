import React, { useState } from "react";
import { ExternalLink, RefreshCw, ShieldCheck, X } from "lucide-react";
import { InfoTooltip } from "./InfoTooltip";
import { formatUserError } from "../utils/formatError";
import type {
  AccountConfig,
  AccountScopeMode,
  Benchmark,
  BrokerType,
  IbkrGatewayCheckResult,
  LotAccountingMethod,
} from "../types";

interface Props {
  onAdded: (account: AccountConfig) => void;
  onClose: () => void;
}

export const AddAccountModal: React.FC<Props> = ({ onAdded, onClose }) => {
  const [brokerType, setBrokerType] = useState<BrokerType>("ALPACA");
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [ibkrGatewayUrl, setIbkrGatewayUrl] = useState("https://localhost:5000");
  const [ibkrAccountId, setIbkrAccountId] = useState("");
  const [ibkrCheck, setIbkrCheck] = useState<IbkrGatewayCheckResult | null>(null);
  const [checkingIbkr, setCheckingIbkr] = useState(false);

  const [isPaper, setIsPaper] = useState(true);
  const [benchmark, setBenchmark] = useState<Benchmark>("US100");
  const [lotMethod, setLotMethod] = useState<LotAccountingMethod>("FIFO");
  const [driftThresholdPct, setDriftThresholdPct] = useState(2.5);
  const [tlhEnabled, setTlhEnabled] = useState(true);
  const [avoidTaxableGains, setAvoidTaxableGains] = useState(true);
  const [sleeveMode, setSleeveMode] = useState<AccountScopeMode>("FULL_ACCOUNT");
  const [sleeveCashBudgetUsd, setSleeveCashBudgetUsd] = useState(25000);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleBrokerChange = (next: BrokerType) => {
    setBrokerType(next);
    // Align default lot method with each brokerage's native 1099-B clearing!
    setLotMethod(next === "IBKR" ? "HIFO" : "FIFO");
    if (next === "IBKR") setSleeveMode("FULL_ACCOUNT");
    setError(null);
  };

  const handleOpenIbkrLogin = async () => {
    setError(null);
    try {
      await window.easybasket.ibkrOpenGatewayLogin(ibkrGatewayUrl);
    } catch (err) {
      setError(formatUserError(err));
    }
  };

  const handleCheckIbkr = async () => {
    setCheckingIbkr(true);
    setError(null);
    try {
      const res = await window.easybasket.ibkrCheckGateway(ibkrGatewayUrl);
      setIbkrCheck(res);
      if (res.authenticated && res.accounts.length > 0 && !ibkrAccountId) {
        setIbkrAccountId(res.accounts[0].accountId);
        setIsPaper(res.accounts[0].isPaper);
      }
      if (!res.reachable) {
        setError(
          `Could not reach IBKR Client Portal Gateway at ${res.gatewayUrl}. Start IBKR's local Client Portal Gateway first.`
        );
      } else if (!res.authenticated) {
        setError("Gateway is running, but not authenticated yet. Click 'Open IBKR Login (2FA)' above.");
      }
    } catch (err) {
      setError(formatUserError(err));
    } finally {
      setCheckingIbkr(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await window.easybasket.addAccount({
        label:
          label.trim() ||
          `${benchmark} ${brokerType === "IBKR" ? "IBKR" : "Alpaca"} ${isPaper ? "Paper" : "Live"}`,
        brokerType,
        apiKey: brokerType === "ALPACA" ? apiKey : undefined,
        apiSecret: brokerType === "ALPACA" ? apiSecret : undefined,
        ibkrGatewayUrl: brokerType === "IBKR" ? ibkrGatewayUrl : undefined,
        ibkrAccountId: brokerType === "IBKR" ? ibkrAccountId : undefined,
        isPaper,
        benchmark,
        lotAccountingMethod: brokerType === "ALPACA" ? "FIFO" : lotMethod,
        driftThresholdPct: driftThresholdPct / 100,
        tlhEnabled,
        avoidTaxableGains,
        tlhMinLossPct: 0.02,
        tlhMinLossDollars: 10,
        tlhTaxRate: 0.35,
        sleeveMode: brokerType === "ALPACA" ? sleeveMode : "FULL_ACCOUNT",
        sleeveCashBudgetUsd:
          brokerType === "ALPACA" && sleeveMode === "VIRTUAL_SLEEVE"
            ? sleeveCashBudgetUsd
            : null,
      });
      onAdded(res.account);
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
          <div style={{ fontWeight: 700, fontSize: 16 }}>Connect Brokerage Account</div>
          <button className="btn btn-secondary" onClick={onClose} style={{ padding: 6 }}>
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="modal-body">
            <div className="banner-privacy">
              <ShieldCheck size={18} color="#34d399" style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>Stays Strictly Local:</strong>{" "}
                {brokerType === "ALPACA"
                  ? "Your Alpaca API key is encrypted in your computer's OS Keychain and will NOT be sent to EasyBasket servers. New accounts always start in Manual Mode."
                  : "Interactive Brokers connects directly to your local Client Portal Gateway (localhost:5000). EasyBasket never sees or stores your IBKR password or 2FA tokens."}
              </div>
            </div>

            {error && <div className="banner-danger">{error}</div>}

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div>
                <label className="field-label-row">
                  <span>Brokerage</span>
                  <InfoTooltip
                    label="Brokerage info"
                    text="Alpaca connects via API keys and clears equity sales strictly FIFO on Form 1099-B. Interactive Brokers connects via your local Client Portal Gateway and supports Highest-Cost (HIFO) lot harvesting."
                  />
                </label>
                <select
                  value={brokerType}
                  onChange={(e) => handleBrokerChange(e.target.value as BrokerType)}
                >
                  <option value="ALPACA">Alpaca Markets (API Key)</option>
                  <option value="IBKR">Interactive Brokers (Local Gateway)</option>
                </select>
              </div>
              <div>
                <label className="field-label">Account Nickname</label>
                <input
                  type="text"
                  required
                  placeholder={brokerType === "IBKR" ? "e.g. IBKR Taxable US500" : "e.g. Alpaca Paper US100"}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label className="field-label-row">
                <span>Rules-Based Basket</span>
                <InfoTooltip
                  label="Basket info"
                  text="Choose the direct-indexing basket to track: US100 (top 100 non-financial Nasdaq growth/tech equities, 9.5% cap) or US500 (top 500 US large-cap equities weighted by market cap)."
                />
              </label>
              <select value={benchmark} onChange={(e) => setBenchmark(e.target.value as Benchmark)}>
                <option value="US100">US Top 100 Growth/Tech (US100)</option>
                <option value="US500">US Large Cap 500 (US500)</option>
              </select>
            </div>

            {brokerType === "ALPACA" ? (
              <>
                <div>
                  <label className="field-label">Alpaca Environment</label>
                  <select
                    value={isPaper ? "paper" : "live"}
                    onChange={(e) => setIsPaper(e.target.value === "paper")}
                  >
                    <option value="paper">Paper Trading (Recommended)</option>
                    <option value="live">Live Brokerage</option>
                  </select>
                </div>

                <div>
                  <label className="field-label">Alpaca API Key ID</label>
                  <input
                    type="text"
                    required
                    placeholder="PK... or AK..."
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                  />
                </div>

                <div>
                  <label className="field-label">Alpaca Secret Key</label>
                  <input
                    type="password"
                    required
                    placeholder="Your Alpaca API secret"
                    value={apiSecret}
                    onChange={(e) => setApiSecret(e.target.value)}
                  />
                </div>

                <div
                  style={{
                    background: "var(--surface-2)",
                    border: "1px solid var(--border)",
                    borderRadius: 10,
                    padding: 12,
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                  }}
                >
                  <div>
                    <label className="field-label-row">
                      <span>Alpaca Account Scope</span>
                      <InfoTooltip
                        label="Alpaca Account Scope info"
                        text="Full Account manages 100% of this Alpaca account. Dedicated EasyBasket Sleeve acts as a virtual sub-account: you set a dollar budget (e.g. $25,000), every sleeve order is tagged via client_order_id, and all other stocks & cash in your Alpaca account stay completely untouched."
                      />
                    </label>
                    <select
                      value={sleeveMode}
                      onChange={(e) => setSleeveMode(e.target.value as AccountScopeMode)}
                    >
                      <option value="FULL_ACCOUNT">Full Brokerage Account (Default)</option>
                      <option value="VIRTUAL_SLEEVE">
                        Dedicated EasyBasket Sleeve (Leave Manual Stocks Untouched)
                      </option>
                    </select>
                  </div>

                  {sleeveMode === "VIRTUAL_SLEEVE" && (
                    <div>
                      <label className="field-label-row">
                        <span>Sleeve Capital Budget (USD)</span>
                        <InfoTooltip
                          label="Sleeve Capital Budget info"
                          text="Maximum cash allocated to this EasyBasket sleeve. EasyBasket will never touch stocks bought outside the sleeve, and protects any overlapping manual tickers from Alpaca FIFO loss-selling. You can top up or adjust this budget anytime."
                        />
                      </label>
                      <input
                        type="number"
                        min={100}
                        step={100}
                        required
                        value={sleeveCashBudgetUsd}
                        onChange={(e) => setSleeveCashBudgetUsd(Number(e.target.value))}
                      />
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div
                style={{
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  borderRadius: 10,
                  padding: 12,
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.55 }}>
                  <strong>IBKR Setup (Requires IBKR Pro · Tiered Pricing):</strong> IBKR Lite blocks API
                  orders — switch to <strong>IBKR Pro → Tiered</strong> (~$0.35/order min vs. $1.00 Fixed) in
                  IBKR Account Settings. Run IBKR&rsquo;s local <code>Client Portal Gateway</code>, sign in
                  with 2FA, enable <strong>United States (Trade in Fractions)</strong>, and set{" "}
                  <strong>Tax Optimizer → Highest Cost (HIFO)</strong>. EasyBasket automatically applies a{" "}
                  <strong>$250 minimum order floor</strong> for IBKR. Want a separate sub-account? Open a free
                  linked account under <strong>Settings → Open an Additional Account</strong> in IBKR Portal
                  and pick it below.
                </div>

                <div>
                  <label className="field-label">Client Portal Gateway URL</label>
                  <input
                    type="text"
                    required
                    value={ibkrGatewayUrl}
                    onChange={(e) => setIbkrGatewayUrl(e.target.value)}
                    placeholder="https://localhost:5000"
                  />
                </div>

                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleOpenIbkrLogin}
                    style={{ flex: 1, fontSize: 12.5 }}
                  >
                    <ExternalLink size={13} /> Open IBKR Login (2FA)
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleCheckIbkr}
                    disabled={checkingIbkr}
                    style={{ flex: 1, fontSize: 12.5 }}
                  >
                    <RefreshCw size={13} className={checkingIbkr ? "spin" : ""} />{" "}
                    {checkingIbkr ? "Checking..." : "Detect IBKR Accounts"}
                  </button>
                </div>

                {ibkrCheck?.authenticated && ibkrCheck.accounts.length > 0 ? (
                  <div>
                    <label className="field-label">Select Authenticated IBKR Account</label>
                    <select
                      value={ibkrAccountId}
                      onChange={(e) => {
                        const chosen = ibkrCheck.accounts.find((a) => a.accountId === e.target.value);
                        setIbkrAccountId(e.target.value);
                        if (chosen) setIsPaper(chosen.isPaper);
                      }}
                    >
                      {ibkrCheck.accounts.map((a) => (
                        <option key={a.accountId} value={a.accountId}>
                          {a.accountId} ({a.isPaper ? "Paper" : "Live"})
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div>
                    <label className="field-label">IBKR Account ID (Optional — auto-detected if blank)</label>
                    <input
                      type="text"
                      value={ibkrAccountId}
                      onChange={(e) => setIbkrAccountId(e.target.value)}
                      placeholder="e.g. U1234567 (Live) or DU1234567 (Paper)"
                    />
                  </div>
                )}
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13.5, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={tlhEnabled}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setTlhEnabled(next);
                    if (next) setAvoidTaxableGains(true);
                  }}
                  style={{ width: 16, height: 16 }}
                />
                <span>Enable Tax-Loss Harvesting (QP)</span>
                <InfoTooltip
                  label="Tax-Loss Harvesting info"
                  text="Automatically sells individual stocks with qualifying unrealized losses (≥ 2% and ≥ $10) and reinvests the proceeds into correlated stocks in your basket while enforcing strict 31-day cross-account wash-sale protection."
                />
              </label>

              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  fontSize: 12.5,
                  color: "var(--muted)",
                  cursor: "pointer",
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
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                    <div>
                      <label className="field-label-row">
                        <span>Drift Alert Threshold (%)</span>
                        <InfoTooltip
                          label="Drift Alert Threshold info"
                          text="Triggers a rebalance alert (or cloud auto-rebalance) when total portfolio L1 weight drift vs. your target basket reaches this percentage. Default: 2.5%."
                        />
                      </label>
                      <input
                        type="number"
                        min={0.5}
                        max={20}
                        step={0.5}
                        value={driftThresholdPct}
                        onChange={(e) => setDriftThresholdPct(Number(e.target.value))}
                      />
                    </div>

                    <div>
                      <label className="field-label-row">
                        <span>Tax-Lot Accounting Method</span>
                        <InfoTooltip
                          label="Tax-Lot Accounting Method info"
                          text={
                            brokerType === "ALPACA"
                              ? "Automatically derived from Alpaca: Alpaca Retail clears all equity sales strictly First-In, First-Out (FIFO) on Form 1099-B. EasyBasket locks Alpaca accounts to FIFO so TLH never accidentally sells an older lot at a gain."
                              : "Automatically derived from Interactive Brokers (defaults to Highest Cost / HIFO). Only switch to FIFO if you left IBKR Client Portal's Tax Optimizer set to FIFO."
                          }
                        />
                      </label>
                      <select
                        value={brokerType === "ALPACA" ? "FIFO" : lotMethod}
                        disabled={brokerType === "ALPACA"}
                        onChange={(e) => setLotMethod(e.target.value as LotAccountingMethod)}
                      >
                        <option value="FIFO">
                          {brokerType === "ALPACA" ? "FIFO (Auto · Alpaca 1099-B)" : "FIFO (First-In, First-Out)"}
                        </option>
                        <option value="HIFO">HIFO — Highest Cost (Auto · IBKR)</option>
                      </select>
                    </div>
                  </div>

                  <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={avoidTaxableGains}
                      onChange={(e) => setAvoidTaxableGains(e.target.checked)}
                      style={{ width: 16, height: 16 }}
                    />
                    <span>Never Sell Winners at a Gain (Tax-Locked)</span>
                    <InfoTooltip
                      label="Never Sell Winners info"
                      text="Recommended for taxable accounts (matches Wealthfront's default). Prevents drift rebalancing from selling appreciated winners at a capital gain—instead, the portfolio stays aligned using TLH proceeds and new cash deposits."
                    />
                  </label>
                </div>
              )}
            </div>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={loading}>
              {loading
                ? brokerType === "IBKR"
                  ? "Verifying Local IBKR Gateway..."
                  : "Verifying Directly with Alpaca..."
                : "Verify & Save Locally"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
