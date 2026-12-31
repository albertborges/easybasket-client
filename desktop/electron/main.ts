/**
 * EasyBasket Desktop — Electron Main Process Entrypoint.
 *
 * Manages the application window, macOS Dock icon, OS Keychain vault lifecycle,
 * and registers modular IPC handler groups:
 *   - `ipc/authHandlers.ts`: Cognito, Google Sign-In, Terms of Service, Feedback
 *   - `ipc/ibkrHandlers.ts`: Interactive Brokers Client Portal local gateway
 *   - `ipc/accountHandlers.ts`: Multi-broker CRUD, OS Keychain updates, Auto-Rebalance opt-in/delete
 *   - `ipc/portfolioHandlers.ts`: Portfolio sync, Manual Rebalance & TLH, Wash-Sale Shield
 */

import * as fs from "fs";
import * as path from "path";
import { app, BrowserWindow, nativeImage } from "electron";
import { toUiRebalancePlan } from "./brokerRuntime";
import { registerAccountHandlers } from "./ipc/accountHandlers";
import { registerAuthAndMetaHandlers } from "./ipc/authHandlers";
import { registerIbkrHandlers } from "./ipc/ibkrHandlers";
import { registerPortfolioHandlers } from "./ipc/portfolioHandlers";
import { LocalKeyVault } from "./keyVault";

export { toUiRebalancePlan };

let mainWindow: BrowserWindow | null = null;
let vault: LocalKeyVault;

function resolveAppIconPath(): string | undefined {
  const candidates = [
    path.join(__dirname, "../build/icon.png"),
    path.join(app.getAppPath(), "build/icon.png"),
    path.join(__dirname, "../public/easybasket-logo.png"),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

function createWindow(): void {
  const iconPath = resolveAppIconPath();
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 1080,
    minHeight: 720,
    title: "EasyBasket — Local-First Direct Indexing & Tax-Loss Harvesting",
    backgroundColor: "#0b0f17",
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, "../dist/index.html"));
  }
}

app.setName("EasyBasket");

app.whenReady().then(() => {
  const iconPath = resolveAppIconPath();
  if (iconPath && process.platform === "darwin" && app.dock) {
    const img = nativeImage.createFromPath(iconPath);
    if (!img.isEmpty()) {
      app.dock.setIcon(img);
    }
  }

  vault = new LocalKeyVault();
  const getMainWindow = () => mainWindow;
  registerAuthAndMetaHandlers(vault, getMainWindow);
  registerIbkrHandlers(getMainWindow);
  registerAccountHandlers(vault);
  registerPortfolioHandlers(vault);
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
