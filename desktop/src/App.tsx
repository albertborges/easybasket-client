import React, { useCallback, useEffect, useState } from "react";
import { ShieldCheck, Plus } from "lucide-react";
import { CURRENT_TOS_VERSION } from "./constants/termsOfService";
import { AuthScreen } from "./components/AuthScreen";
import { TermsModal } from "./components/TermsModal";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { PortfolioView } from "./components/PortfolioView";
import { TaxLossHarvestingPanel } from "./components/TaxLossHarvestingPanel";
import { AddAccountModal } from "./components/AddAccountModal";
import { EnableAutoRebalanceModal } from "./components/EnableAutoRebalanceModal";
import { DisableAutoRebalanceModal } from "./components/DisableAutoRebalanceModal";
import { RebalancePreviewModal } from "./components/RebalancePreviewModal";
import { FeedbackModal } from "./components/FeedbackModal";
import { UpdateApiKeyModal } from "./components/UpdateApiKeyModal";
import { formatUserError } from "./utils/formatError";
import type {
  AccountConfig,
  AuthConfig,
  AuthSession,
  ManualRebalanceOverrides,
  PortfolioPayload,
  RebalancePlan,
  TlhSummaryPayload,
} from "./types";

export default function App() {
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null);
  const [session, setSession] = useState<AuthSession | null>(null);
  const [tosAccepted, setTosAccepted] = useState<boolean>(true);
  const [showTermsReadOnly, setShowTermsReadOnly] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);

  const [accounts, setAccounts] = useState<AccountConfig[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"portfolio" | "tlh">("portfolio");
  const [tlhScopeAll, setTlhScopeAll] = useState(false);

  const [portfolio, setPortfolio] = useState<PortfolioPayload | null>(null);
  const [tlhSummary, setTlhSummary] = useState<TlhSummaryPayload | null>(null);
  const [loadingPortfolio, setLoadingPortfolio] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [statusToast, setStatusToast] = useState<string | null>(null);

  const [showAddAccount, setShowAddAccount] = useState(false);
  const [showUpdateApiKey, setShowUpdateApiKey] = useState(false);
  const [showEnableAuto, setShowEnableAuto] = useState(false);
  const [disableConfirmation, setDisableConfirmation] = useState<{
    accountLabel: string;
    deletedAtUtc: string;
    forceDeletedWithoutRecovery: boolean;
    message: string;
  } | null>(null);
  const [rebalancePreview, setRebalancePreview] = useState<RebalancePlan | null>(null);
  const [previewOverrides, setPreviewOverrides] = useState<ManualRebalanceOverrides>({});
  const [refreshingPreview, setRefreshingPreview] = useState(false);
  const [rekeyApiKey, setRekeyApiKey] = useState("");
  const [rekeyApiSecret, setRekeyApiSecret] = useState("");
  const [savingRekey, setSavingRekey] = useState(false);

  const selectedAccount = accounts.find((a) => a.id === selectedAccountId) || null;

  useEffect(() => {
    window.easybasket.getAuthConfig().then(setAuthConfig).catch(() => {});
    window.easybasket.getSession().then((s) => {
      if (s) setSession(s);
    });
  }, []);

  const refreshAccountsAndTos = useCallback(async () => {
    const [tos, accRes] = await Promise.all([
      window.easybasket.getTosStatus(),
      window.easybasket.listAccounts(),
    ]);
    setTosAccepted(tos.accepted);
    setAccounts(accRes.accounts);
    if (accRes.accounts.length > 0) {
      setSelectedAccountId((prev) =>
        prev && accRes.accounts.some((a) => a.id === prev) ? prev : accRes.accounts[0].id
      );
    } else {
      setSelectedAccountId(null);
    }
  }, []);

  useEffect(() => {
    if (session) {
      refreshAccountsAndTos().catch((e) => setErrorBanner(formatUserError(e)));
    }
  }, [session, refreshAccountsAndTos]);

  const refreshPortfolioAndTlh = useCallback(async () => {
    if (!session) return;
    setErrorBanner(null);
    try {
      const sum = await window.easybasket.getTlhSummary(
        tlhScopeAll ? undefined : selectedAccountId || undefined
      );
      setTlhSummary(sum);
    } catch {
      // ignore initial empty summary errors
    }

    if (!selectedAccountId) {
      setPortfolio(null);
      return;
    }

    setLoadingPortfolio(true);
    try {
      const data = await window.easybasket.fetchPortfolio(selectedAccountId);
      setPortfolio(data);
      if (data.account) {
        setAccounts((prev) => prev.map((a) => (a.id === data.account.id ? data.account : a)));
      }
    } catch (err) {
      setErrorBanner(formatUserError(err));
    } finally {
      setLoadingPortfolio(false);
    }
  }, [session, selectedAccountId, tlhScopeAll]);

  useEffect(() => {
    if (session && tosAccepted) {
      refreshPortfolioAndTlh();
    }
  }, [session, tosAccepted, selectedAccountId, tlhScopeAll, refreshPortfolioAndTlh]);

  const handleToggleAutoRebalance = async (nextEnabled: boolean) => {
    if (!selectedAccount) return;
    setErrorBanner(null);
    if (nextEnabled) {
      // Turning ON: ALWAYS warn user & re-prompt for Alpaca API key!
      setShowEnableAuto(true);
      return;
    }
    // Turning OFF: Immediately force-delete from AWS Secrets Manager and confirm with user!
    try {
      const res = await window.easybasket.disableAutoRebalance(selectedAccount.id);
      setAccounts((prev) => prev.map((a) => (a.id === res.account.id ? res.account : a)));
      setDisableConfirmation({
        accountLabel: selectedAccount.label,
        deletedAtUtc: res.deletedAtUtc,
        forceDeletedWithoutRecovery: res.forceDeletedWithoutRecovery,
        message: res.message,
      });
    } catch (err) {
      setErrorBanner(formatUserError(err));
    }
  };

  const handlePreviewRebalance = async () => {
    if (!selectedAccount || selectedAccount.autoRebalanceEnabled) return;
    setErrorBanner(null);
    const initialOverrides: ManualRebalanceOverrides = {};
    setPreviewOverrides(initialOverrides);
    try {
      const { plan } = await window.easybasket.previewRebalance(selectedAccount.id, true, initialOverrides);
      setRebalancePreview(plan);
    } catch (err) {
      setErrorBanner(formatUserError(err));
    }
  };

  const handleChangePreviewOverrides = async (next: ManualRebalanceOverrides) => {
    if (!selectedAccount) return;
    setPreviewOverrides(next);
    setRefreshingPreview(true);
    try {
      const { plan } = await window.easybasket.previewRebalance(selectedAccount.id, true, next);
      setRebalancePreview(plan);
    } finally {
      setRefreshingPreview(false);
    }
  };

  const handleExecuteLocalRebalance = async (overrides: ManualRebalanceOverrides) => {
    if (!selectedAccount) return;
    const res = await window.easybasket.executeLocalRebalance(selectedAccount.id, true, overrides);
    setRebalancePreview(null);
    if (res.executed && res.event) {
      setStatusToast(
        `Executed ${res.event.trades.length} local order(s) on ${selectedAccount.label}` +
          (res.event.harvestedLossUsd > 0
            ? ` · Harvested $${res.event.harvestedLossUsd.toFixed(2)} in tax losses!`
            : "")
      );
      await refreshPortfolioAndTlh();
    }
  };

  const handleRenameAccount = async (accountId: string, newLabel: string) => {
    const trimmed = newLabel.trim();
    if (!trimmed) return;
    setErrorBanner(null);
    try {
      const res = await window.easybasket.updateAccountSettings(accountId, { label: trimmed });
      setAccounts((prev) => prev.map((a) => (a.id === res.account.id ? res.account : a)));
      setPortfolio((prev) =>
        prev && prev.account.id === res.account.id ? { ...prev, account: res.account } : prev
      );
    } catch (err) {
      setErrorBanner(formatUserError(err));
    }
  };

  const handleSaveReenteredKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAccount) return;
    setErrorBanner(null);
    setSavingRekey(true);
    try {
      const res = await window.easybasket.updateLocalKey(
        selectedAccount.id,
        rekeyApiKey,
        rekeyApiSecret
      );
      setAccounts((prev) => prev.map((a) => (a.id === res.account.id ? res.account : a)));
      setRekeyApiKey("");
      setRekeyApiSecret("");
      setStatusToast(`Re-encrypted local Alpaca API key for "${res.account.label}" in OS Keychain.`);
      await refreshPortfolioAndTlh();
    } catch (err) {
      setErrorBanner(formatUserError(err));
    } finally {
      setSavingRekey(false);
    }
  };

  if (!session) {
    return <AuthScreen authConfig={authConfig} onAuthenticated={(s) => setSession(s)} />;
  }

  return (
    <div className="app-shell">
      <Sidebar
        session={session}
        accounts={accounts}
        selectedAccountId={selectedAccountId}
        onSelectAccount={(id) => {
          setSelectedAccountId(id);
          setPortfolio(null);
        }}
        onOpenAddAccount={() => setShowAddAccount(true)}
        onRenameAccount={handleRenameAccount}
        onDeleteAccount={async (id) => {
          await window.easybasket.deleteAccount(id);
          await refreshAccountsAndTos();
        }}
        onOpenFeedback={() => setShowFeedback(true)}
        onOpenTerms={() => setShowTermsReadOnly(true)}
        onSignOut={async () => {
          await window.easybasket.signOut();
          setSession(null);
          setAccounts([]);
          setPortfolio(null);
        }}
      />

      <div className="main-area">
        <TopBar
          account={selectedAccount}
          drift={portfolio?.drift || null}
          loading={loadingPortfolio}
          onRefresh={refreshPortfolioAndTlh}
          onClickRebalance={handlePreviewRebalance}
          onOpenUpdateApiKey={() => setShowUpdateApiKey(true)}
          onToggleAutoRebalance={handleToggleAutoRebalance}
          onRenameAccount={handleRenameAccount}
        />

        <main className="content-scroll">
          {/* Mandatory Post-Sign-In Local-Key Privacy Banner */}
          <div className="banner-privacy">
            <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
              <ShieldCheck size={19} color="#34d399" style={{ flexShrink: 0, marginTop: 1 }} />
              <div>
                <strong style={{ color: "#34d399" }}>API Key Privacy Guarantee:</strong> Whenever Automatic
                Rebalancing is <strong>OFF</strong>, your Alpaca API keys stay{" "}
                <strong>strictly local to this desktop app at all costs</strong> (encrypted in OS Keychain) and
                never touch EasyBasket servers. Each Alpaca account can be toggled independently between Manual
                (Local) and Automatic (AWS Secrets Manager) modes.
              </div>
            </div>
          </div>

          {statusToast && (
            <div className="banner-privacy" style={{ borderColor: "#60a5fa" }}>
              <div>{statusToast}</div>
              <button
                className="btn btn-secondary"
                style={{ padding: "4px 10px", fontSize: 12 }}
                onClick={() => setStatusToast(null)}
              >
                Dismiss
              </button>
            </div>
          )}

          {selectedAccount?.brokerType === "ALPACA" &&
          (selectedAccount.needsLocalKeyReentry ||
            (errorBanner && /alpaca rejected those api credentials/i.test(errorBanner))) ? (
            <form
              onSubmit={handleSaveReenteredKey}
              className="banner-warning"
              style={{ display: "flex", flexDirection: "column", gap: 10 }}
            >
              <div>
                <strong>
                  {selectedAccount.needsLocalKeyReentry
                    ? `Re-enter Local Alpaca Key for “${selectedAccount.label}”:`
                    : `Update Local Alpaca Key for “${selectedAccount.label}”:`}
                </strong>{" "}
                {selectedAccount.needsLocalKeyReentry ? (
                  <>
                    This account&rsquo;s key was encrypted under an older app Keychain profile (before the{" "}
                    <code>EasyBasket</code> app name update). Re-enter your Alpaca{" "}
                    {selectedAccount.isPaper ? "Paper" : "Live"} API key once to re-encrypt it locally in your OS
                    Keychain without losing your account settings.
                  </>
                ) : (
                  <>
                    Alpaca rejected the local API key saved in your OS Keychain (it may have been regenerated or
                    rotated). Re-enter your current Alpaca {selectedAccount.isPaper ? "Paper" : "Live"} API key
                    below to refresh your desktop dashboard
                    {selectedAccount.autoRebalanceEnabled
                      ? " (your cloud Automatic Rebalancing key in AWS Secrets Manager stays active)."
                      : "."}
                  </>
                )}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 8, alignItems: "center" }}>
                <input
                  type="text"
                  required
                  placeholder="Alpaca API Key ID (PK... or AK...)"
                  value={rekeyApiKey}
                  onChange={(e) => setRekeyApiKey(e.target.value)}
                />
                <input
                  type="password"
                  required
                  placeholder="Alpaca Secret Key"
                  value={rekeyApiSecret}
                  onChange={(e) => setRekeyApiSecret(e.target.value)}
                />
                <button type="submit" className="btn btn-primary" disabled={savingRekey}>
                  {savingRekey ? "Verifying..." : "Verify & Save Locally"}
                </button>
              </div>
            </form>
          ) : (
            errorBanner && <div className="banner-danger">{errorBanner}</div>
          )}

          {accounts.length === 0 ? (
            <div className="card" style={{ textAlign: "center", padding: "48px 24px" }}>
              <h2 style={{ marginTop: 0 }}>Connect Your First Brokerage Account</h2>
              <p style={{ color: "var(--muted)", maxWidth: 540, margin: "0 auto 20px" }}>
                Add one or more <strong>Alpaca</strong> (API Key · FIFO) or{" "}
                <strong>Interactive Brokers</strong> (Local Client Portal Gateway · HIFO) accounts to track{" "}
                <strong>US Large Cap 500 (US500)</strong> or <strong>US Top 100 Growth/Tech (US100)</strong>{" "}
                directly, track tax lots, and harvest tax losses with 31-day cross-account wash-sale protection.
              </p>
              <button className="btn btn-primary" onClick={() => setShowAddAccount(true)}>
                <Plus size={16} /> Connect Alpaca or IBKR (Saved Locally)
              </button>
            </div>
          ) : (
            <>
              <div className="tabs">
                <button
                  className={`tab-btn ${activeTab === "portfolio" ? "active" : ""}`}
                  onClick={() => setActiveTab("portfolio")}
                >
                  Portfolio &amp; Drift ({selectedAccount?.benchmark})
                </button>
                <button
                  className={`tab-btn ${activeTab === "tlh" ? "active" : ""}`}
                  onClick={() => setActiveTab("tlh")}
                >
                  Tax-Loss Harvesting &amp; Wash-Sale Shield
                </button>
              </div>

              {activeTab === "portfolio" && selectedAccount && (
                <PortfolioView
                  account={selectedAccount}
                  portfolio={portfolio}
                  tlhSummary={tlhSummary}
                  onUpdateSettings={async (patch) => {
                    const res = await window.easybasket.updateAccountSettings(selectedAccount.id, patch);
                    setAccounts((prev) => prev.map((a) => (a.id === res.account.id ? res.account : a)));
                    await refreshPortfolioAndTlh();
                  }}
                  onOpenTlhTab={() => setActiveTab("tlh")}
                />
              )}

              {activeTab === "tlh" && (
                <TaxLossHarvestingPanel
                  accounts={accounts}
                  selectedAccountId={selectedAccountId}
                  summary={tlhSummary}
                  scopeAllAccounts={tlhScopeAll}
                  onToggleScope={(all) => setTlhScopeAll(all)}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Mandatory Terms of Service Modal on First Sign-In */}
      {!tosAccepted && (
        <TermsModal
          onAccept={async () => {
            await window.easybasket.acceptTos(CURRENT_TOS_VERSION);
            setTosAccepted(true);
          }}
        />
      )}

      {showTermsReadOnly && <TermsModal readOnly onClose={() => setShowTermsReadOnly(false)} />}

      {showFeedback && (
        <FeedbackModal
          activeBenchmark={selectedAccount?.benchmark}
          activeBrokerType={selectedAccount?.brokerType}
          onClose={() => setShowFeedback(false)}
        />
      )}

      {showAddAccount && (
        <AddAccountModal
          onAdded={(acct) => {
            setAccounts((prev) => [...prev, acct]);
            setSelectedAccountId(acct.id);
            setShowAddAccount(false);
            setStatusToast(
              `Added "${acct.label}" (${acct.benchmark}) — API key encrypted locally on this desktop only.`
            );
          }}
          onClose={() => setShowAddAccount(false)}
        />
      )}

      {showUpdateApiKey && selectedAccount && selectedAccount.brokerType === "ALPACA" && (
        <UpdateApiKeyModal
          account={selectedAccount}
          onUpdated={async (updated, syncedToCloud) => {
            setAccounts((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
            setShowUpdateApiKey(false);
            setErrorBanner(null);
            setStatusToast(
              syncedToCloud
                ? `Updated Alpaca API keys for "${updated.label}" locally (OS Keychain) and in AWS Secrets Manager.`
                : `Updated local Alpaca API key for "${updated.label}" in OS Keychain.`
            );
            await refreshPortfolioAndTlh();
          }}
          onClose={() => setShowUpdateApiKey(false)}
        />
      )}

      {showEnableAuto && selectedAccount && (
        <EnableAutoRebalanceModal
          account={selectedAccount}
          onEnabled={(updated, msg, meta) => {
            setAccounts((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
            setShowEnableAuto(false);
            setStatusToast(msg);
            if (meta?.adHocRebalanceTriggered) {
              // Refresh automatically once the background ad-hoc Lambda finishes executing orders
              window.setTimeout(() => {
                refreshPortfolioAndTlh();
              }, 15_000);
            }
          }}
          onClose={() => setShowEnableAuto(false)}
        />
      )}

      {disableConfirmation && (
        <DisableAutoRebalanceModal
          accountLabel={disableConfirmation.accountLabel}
          deletedAtUtc={disableConfirmation.deletedAtUtc}
          forceDeletedWithoutRecovery={disableConfirmation.forceDeletedWithoutRecovery}
          message={disableConfirmation.message}
          onClose={() => setDisableConfirmation(null)}
        />
      )}

      {rebalancePreview && selectedAccount && (
        <RebalancePreviewModal
          accountLabel={selectedAccount.label}
          plan={rebalancePreview}
          overrides={previewOverrides}
          refreshingPreview={refreshingPreview}
          onChangeOverrides={handleChangePreviewOverrides}
          onExecute={handleExecuteLocalRebalance}
          onClose={() => {
            setRebalancePreview(null);
            setPreviewOverrides({});
          }}
        />
      )}
    </div>
  );
}
