/**
 * Electron IPC Handlers: Interactive Brokers Client Portal Local Gateway Helpers.
 *
 * All IBKR traffic stays strictly local (`localhost:5000`); EasyBasket never handles
 * or transmits IBKR credentials or 2FA sessions to any remote server.
 */

import { BrowserWindow, ipcMain } from "electron";
import { DEFAULT_IBKR_GATEWAY_URL, IbkrClient } from "@easybasket/engine";

export function registerIbkrHandlers(getMainWindow: () => BrowserWindow | null): void {
  ipcMain.handle("ibkr:check-gateway", async (_e, { gatewayUrl }: { gatewayUrl?: string }) => {
    const url = (gatewayUrl || DEFAULT_IBKR_GATEWAY_URL).trim();
    const client = new IbkrClient({ gatewayUrl: url, accountId: "" });
    try {
      const status = await client.checkAuthStatus();
      if (!status.authenticated) {
        return { reachable: true, authenticated: false, accounts: [], gatewayUrl: url };
      }
      const accounts = await client.listAccounts();
      return {
        reachable: true,
        authenticated: true,
        accounts: accounts.map((a) => ({
          accountId: a.accountId || a.id,
          displayName: a.displayName || a.accountTitle || a.accountId || a.id,
          isPaper: String(a.accountId || a.id).toUpperCase().startsWith("DU"),
        })),
        gatewayUrl: url,
      };
    } catch (err: unknown) {
      return {
        reachable: false,
        authenticated: false,
        accounts: [],
        gatewayUrl: url,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  ipcMain.handle("ibkr:open-gateway-login", async (_e, { gatewayUrl }: { gatewayUrl?: string }) => {
    const targetUrl = (gatewayUrl || DEFAULT_IBKR_GATEWAY_URL).trim();
    const parsed = new URL(targetUrl);
    const isLocal =
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "::1";

    const win = new BrowserWindow({
      width: 520,
      height: 700,
      parent: getMainWindow() || undefined,
      modal: false,
      title: "Interactive Brokers Client Portal Gateway — Sign In (2FA)",
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    if (isLocal) {
      win.webContents.on("certificate-error", (event, url, _err, _cert, callback) => {
        try {
          const u = new URL(url);
          if (u.hostname === "localhost" || u.hostname === "127.0.0.1") {
            event.preventDefault();
            callback(true);
            return;
          }
        } catch {
          // fall through
        }
        callback(false);
      });
    }

    await win.loadURL(targetUrl);
    return { opened: true, gatewayUrl: targetUrl };
  });
}
