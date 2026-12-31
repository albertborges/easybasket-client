import React, { useState } from "react";
import { ShieldCheck, Lock, Mail, KeyRound, Chrome } from "lucide-react";
import { EasyBasketLogo } from "./EasyBasketLogo";
import { formatUserError } from "../utils/formatError";
import type { AuthConfig, AuthSession } from "../types";

interface Props {
  authConfig: AuthConfig | null;
  onAuthenticated: (session: AuthSession) => void;
}

export const AuthScreen: React.FC<Props> = ({ authConfig, onAuthenticated }) => {
  const [mode, setMode] = useState<"signin" | "signup" | "confirm" | "forgot" | "forgot-confirm">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const handleCognitoSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      if (mode === "signin") {
        const sess = await window.easybasket.signInCognito(email, password);
        onAuthenticated(sess);
      } else if (mode === "signup") {
        const res = await window.easybasket.signUpCognito(email, password, fullName);
        if (res.userConfirmed) {
          const sess = await window.easybasket.signInCognito(email, password);
          onAuthenticated(sess);
        } else {
          setInfo("Check your email for a 6-digit verification code from EasyBasket.");
          setMode("confirm");
        }
      } else if (mode === "confirm") {
        await window.easybasket.confirmSignUp(email, code);
        const sess = await window.easybasket.signInCognito(email, password);
        onAuthenticated(sess);
      } else if (mode === "forgot") {
        const res = await window.easybasket.startForgotPassword(email);
        setCode("");
        setPassword("");
        setConfirmPassword("");
        setInfo(
          res.isLocalDev
            ? `Local Dev Mode: Enter any 6-digit code (e.g. 123456) and a new password to test the reset flow for ${email}.`
            : `If an account exists for ${res.deliveryDestination || email}, a 6-digit reset code has been emailed to you.`
        );
        setMode("forgot-confirm");
      } else if (mode === "forgot-confirm") {
        if (password !== confirmPassword) {
          throw new Error("Passwords do not match.");
        }
        await window.easybasket.confirmForgotPassword(email, code, password);
        setCode("");
        setConfirmPassword("");
        setInfo("Password updated! Sign in below with your new password.");
        setMode("signin");
      }
    } catch (err) {
      setError(formatUserError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setLoading(true);
    try {
      const sess = await window.easybasket.signInGoogle();
      onAuthenticated(sess);
    } catch (err) {
      setError(formatUserError(err));
    } finally {
      setLoading(false);
    }
  };

  const authBlocked = Boolean(authConfig && !authConfig.cognitoConfigured && !authConfig.localDevAuthAllowed);
  const googleAvailable = Boolean(
    authConfig?.googleConfigured || (authConfig && !authConfig.cognitoConfigured && authConfig.localDevAuthAllowed)
  );

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        background: "radial-gradient(circle at top right, #13223b 0%, #0a0f18 55%)",
      }}
    >
      <div style={{ width: "100%", maxWidth: 460, display: "flex", flexDirection: "column", gap: 18 }}>
        <div style={{ textAlign: "center" }}>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 12, marginBottom: 8 }}>
            <EasyBasketLogo size={44} />
            <div style={{ textAlign: "left" }}>
              <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: "-0.02em" }}>EasyBasket</div>
              <div style={{ fontSize: 12, color: "var(--muted)" }}>
                easybasket.io · Direct Indexing for US500 &amp; US100 (Alpaca + IBKR)
              </div>
            </div>
          </div>
        </div>

        {/* Crystal-clear local-only API key guarantee */}
        <div className="banner-privacy">
          <ShieldCheck size={20} color="#34d399" style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong style={{ color: "#34d399" }}>Local-First API Key Guarantee:</strong> When Automatic
            Rebalancing is <strong>OFF</strong>, your Alpaca API keys stay{" "}
            <strong>100% local on this desktop</strong> inside OS-encrypted storage{" "}
            {authConfig?.hardwareEncryptionActive ? "(OS Keychain active)" : ""} and are{" "}
            <strong>never sent to our servers at all costs</strong>.
          </div>
        </div>

        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h2 style={{ margin: 0, fontSize: 17 }}>
              {mode === "signin"
                ? "Sign in to EasyBasket"
                : mode === "signup"
                  ? "Create your EasyBasket account"
                  : mode === "confirm"
                    ? "Verify your email"
                    : mode === "forgot"
                      ? "Reset your password"
                      : "Set a new password"}
            </h2>
            <span className="badge badge-blue">
              <Lock size={11} /> In-App Cognito Auth
            </span>
          </div>

          {authConfig && !authConfig.cognitoConfigured && (
            authConfig.localDevAuthAllowed ? (
              <div className="banner-warning" style={{ fontSize: 12 }}>
                <strong>Explicit Local Dev Auth Mode:</strong> Running with{" "}
                <code>EASYBASKET_ALLOW_LOCAL_DEV_AUTH=1</code> (no AWS Cognito backend connected). Cloud
                Automatic Rebalancing is disabled.
              </div>
            ) : (
              <div className="banner-danger" style={{ fontSize: 12.5 }}>
                <strong>Authentication service is not configured:</strong> This build is missing its EasyBasket
                backend connection (<code>EASYBASKET_COGNITO_CLIENT_ID</code>). Sign-in is blocked until connected
                to a staging or production stack.
              </div>
            )
          )}

          {error && <div className="banner-danger">{error}</div>}
          {info && <div className="banner-privacy">{info}</div>}

          <form onSubmit={handleCognitoSubmit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {mode === "signup" && (
              <div>
                <label className="field-label">Full Name (Optional)</label>
                <input
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Alex Morgan"
                />
              </div>
            )}

            <div>
              <label className="field-label">
                <Mail size={12} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                Email Address
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                disabled={mode === "confirm" || mode === "forgot-confirm"}
              />
            </div>

            {(mode === "confirm" || mode === "forgot-confirm") && (
              <div>
                <label className="field-label">
                  {mode === "forgot-confirm" ? "6-Digit Password Reset Code" : "Email Verification Code"}
                </label>
                <input
                  type="text"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="123456"
                />
              </div>
            )}

            {(mode === "signin" || mode === "signup" || mode === "forgot-confirm") && (
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <label className="field-label" style={{ marginBottom: 0 }}>
                    <KeyRound size={12} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                    {mode === "forgot-confirm" ? "New Password" : "Password"}
                  </label>
                  {mode === "signin" && (
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setInfo(null);
                        setMode("forgot");
                      }}
                      style={{
                        background: "none",
                        border: "none",
                        color: "var(--accent)",
                        fontSize: 12,
                        fontWeight: 600,
                        padding: 0,
                      }}
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <input
                  type="password"
                  required
                  minLength={mode === "signin" ? 6 : 10}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === "signin" ? "••••••••••" : "Min 10 chars (upper, lower, number)"}
                />
                {(mode === "signup" || mode === "forgot-confirm") && (
                  <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 5 }}>
                    Must be at least 10 characters and include an uppercase letter, lowercase letter, and number.
                  </div>
                )}
              </div>
            )}

            {mode === "forgot-confirm" && (
              <div>
                <label className="field-label">
                  <KeyRound size={12} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                  Confirm New Password
                </label>
                <input
                  type="password"
                  required
                  minLength={10}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter new password"
                />
              </div>
            )}

            <button
              className="btn btn-primary"
              type="submit"
              disabled={loading || authBlocked}
              style={{ width: "100%", marginTop: 4 }}
            >
              {loading
                ? "Please wait..."
                : mode === "signin"
                  ? "Sign In (In-App Cognito)"
                  : mode === "signup"
                    ? "Create Account"
                    : mode === "confirm"
                      ? "Confirm & Sign In"
                      : mode === "forgot"
                        ? "Send Reset Code"
                        : "Update Password"}
            </button>
          </form>

          <div style={{ display: "flex", alignItems: "center", gap: 10, color: "var(--muted)", fontSize: 12 }}>
            <div style={{ flex: 1, height: 1, background: "var(--border)" }} />
            <span>or continue inside the app</span>
            <div style={{ flex: 1, height: 1, background: "var(--border)" }} />
          </div>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleGoogleSignIn}
            disabled={loading || authBlocked || !googleAvailable}
            title={
              !googleAvailable && !authBlocked
                ? "Google Sign-In isn't enabled in this environment yet. Use email and password above."
                : undefined
            }
            style={{ width: "100%", opacity: !googleAvailable && !authBlocked ? 0.6 : undefined }}
          >
            <Chrome size={16} />{" "}
            {!googleAvailable && !authBlocked
              ? "Continue with Google (Email/Password Only in Staging)"
              : "Continue with Google (In-App)"}
          </button>

          <div style={{ textAlign: "center", fontSize: 13, color: "var(--muted)", marginTop: 4 }}>
            {mode === "signin" ? (
              <>
                New to EasyBasket?{" "}
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setMode("signup");
                  }}
                  style={{ background: "none", border: "none", color: "var(--accent)", fontWeight: 600 }}
                >
                  Create an account
                </button>
              </>
            ) : (
              <>
                {mode === "forgot" || mode === "forgot-confirm" ? "Remember your password? " : "Already have an account? "}
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setInfo(null);
                    setMode("signin");
                  }}
                  style={{ background: "none", border: "none", color: "var(--accent)", fontWeight: 600 }}
                >
                  Back to sign in
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
