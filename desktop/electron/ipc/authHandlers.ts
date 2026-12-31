/**
 * Electron IPC Handlers: Authentication (In-App Cognito + Google), Terms of Service, & User Feedback.
 */

import * as crypto from "crypto";
import { app, type BrowserWindow, ipcMain } from "electron";
import {
  callBackendApi,
  getCurrentSession,
  requireSession,
  setCurrentSession,
} from "../backendClient";
import {
  confirmCognitoSignUp,
  confirmForgotPassword,
  getAuthConfig,
  signInWithCognito,
  signInWithGoogleInApp,
  signUpWithCognito,
  startForgotPassword,
} from "../cognitoAuth";
import type { LocalFeedbackItem, LocalKeyVault } from "../keyVault";

export function registerAuthAndMetaHandlers(
  vault: LocalKeyVault,
  getMainWindow: () => BrowserWindow | null
): void {
  // ── Auth ────────────────────────────────────────────────────────────────────
  ipcMain.handle("auth:get-config", () => ({
    ...getAuthConfig(),
    hardwareEncryptionActive: vault.isHardwareEncryptionActive(),
  }));

  ipcMain.handle("auth:get-session", () => getCurrentSession());

  ipcMain.handle(
    "auth:sign-in-cognito",
    async (_e, { email, password }: { email: string; password: string }) => {
      const sess = await signInWithCognito(email, password);
      setCurrentSession(sess);
      if (!sess.isLocalDevSession) {
        vault.adoptLocalDevAccountsForEmail(sess.email, sess.userId);
      }
      return sess;
    }
  );

  ipcMain.handle(
    "auth:sign-up-cognito",
    async (_e, { email, password, fullName }: { email: string; password: string; fullName?: string }) => {
      return signUpWithCognito(email, password, fullName);
    }
  );

  ipcMain.handle("auth:confirm-sign-up", async (_e, { email, code }: { email: string; code: string }) => {
    return confirmCognitoSignUp(email, code);
  });

  ipcMain.handle("auth:forgot-password", async (_e, { email }: { email: string }) => {
    return startForgotPassword(email);
  });

  ipcMain.handle(
    "auth:confirm-forgot-password",
    async (_e, { email, code, newPassword }: { email: string; code: string; newPassword: string }) => {
      return confirmForgotPassword(email, code, newPassword);
    }
  );

  ipcMain.handle("auth:sign-in-google", async () => {
    const sess = await signInWithGoogleInApp(getMainWindow());
    setCurrentSession(sess);
    return sess;
  });

  ipcMain.handle("auth:sign-out", () => {
    setCurrentSession(null);
    return { signedOut: true };
  });

  // ── Terms of Service ────────────────────────────────────────────────────────
  ipcMain.handle("tos:get-status", async () => {
    const sess = requireSession();
    const local = vault.getTosAcceptance(sess.userId);
    try {
      const remote = await callBackendApi<{
        tos_accepted: boolean;
        required_tos_version: string;
        user: { tos_version?: string; tos_accepted_at?: string };
      }>("GET", "/me");
      if (remote) {
        return {
          accepted: remote.tos_accepted || Boolean(local),
          version: remote.user?.tos_version || local?.version || null,
          acceptedAt: remote.user?.tos_accepted_at || local?.acceptedAt || null,
        };
      }
    } catch {
      // Fallback to local acceptance record
    }
    return {
      accepted: Boolean(local),
      version: local?.version || null,
      acceptedAt: local?.acceptedAt || null,
    };
  });

  ipcMain.handle("tos:accept", async (_e, { version }: { version: string }) => {
    const sess = requireSession();
    const rec = vault.setTosAccepted(sess.userId, version);
    try {
      await callBackendApi("POST", "/tos/accept", { accepted: true, tos_version: version });
    } catch {
      // Stored locally; will sync when API is online
    }
    return { accepted: true, ...rec };
  });

  // ── User Feedback (Feature Requests & Bug Reports) ──────────────────────────
  ipcMain.handle(
    "feedback:submit",
    async (
      _e,
      payload: {
        category: "FEATURE_REQUEST" | "BUG_REPORT" | "GENERAL";
        title: string;
        details: string;
        includeDiagnostics?: boolean;
        context?: { activeBenchmark?: string | null; activeBrokerType?: string | null };
      }
    ) => {
      const sess = requireSession();
      const title = String(payload.title || "").trim().slice(0, 200);
      const details = String(payload.details || "").trim().slice(0, 8000);
      if (!title || !details) {
        throw new Error("Both summary title and details are required.");
      }
      const category =
        payload.category === "BUG_REPORT" || payload.category === "GENERAL"
          ? payload.category
          : "FEATURE_REQUEST";
      const appVersion = app.getVersion() || "1.0.0";
      const diagnostics = payload.includeDiagnostics
        ? {
            platform: process.platform,
            arch: process.arch,
            electronVersion: process.versions.electron,
            appVersion,
            activeBenchmark: payload.context?.activeBenchmark || null,
            activeBrokerType: payload.context?.activeBrokerType || null,
          }
        : undefined;

      const id = crypto.randomUUID();
      let syncedToCloud = false;
      try {
        const remote = await callBackendApi("POST", "/feedback", {
          id,
          category,
          title,
          details,
          app_version: appVersion,
          diagnostics,
        });
        syncedToCloud = Boolean(remote);
      } catch {
        // Saved locally even when offline
      }

      const item: LocalFeedbackItem = {
        id,
        userId: sess.userId,
        category,
        title,
        details,
        appVersion,
        diagnostics,
        syncedToCloud,
        createdAt: new Date().toISOString(),
      };
      vault.addFeedback(item);
      return { feedback: item };
    }
  );

  ipcMain.handle("feedback:list", async () => {
    const sess = requireSession();
    return { feedback: vault.listFeedback(sess.userId) };
  });
}
