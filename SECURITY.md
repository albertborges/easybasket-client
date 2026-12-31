# Security Policy

## Local-First API Key Architecture

EasyBasket Desktop is built to minimize credential exposure:

- **Manual Mode (Default):** Brokerage API keys are encrypted locally using Electron's `safeStorage` API backed by your operating system's native credential store (macOS Keychain, Windows DPAPI, or Linux libsecret). Keys are **never** transmitted to EasyBasket servers when Automatic Rebalancing is OFF.
- **Interactive Brokers (IBKR):** Connects exclusively to your local IBKR Client Portal Gateway (`https://localhost:5000`). Your IBKR login credentials and 2FA session never leave your computer.
- **Cloud Automatic Rebalancing (Opt-In Only):** Requires explicit acknowledgement and manual re-entry of your Alpaca API key (the desktop app never silently uploads your local key). Keys are stored KMS-encrypted in AWS Secrets Manager and permanently force-deleted (`ForceDeleteWithoutRecovery`) immediately upon turning Automatic Rebalancing OFF or if our 10% automated sell circuit breaker trips.
- **Trading-Only Scope:** Alpaca API keys cannot withdraw or transfer funds out of your brokerage account.
- **Process Isolation:** The Electron renderer runs with `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`, communicating solely through a narrowly scoped `preload.ts` IPC bridge.

## Reporting a Vulnerability

If you discover a security vulnerability in EasyBasket Desktop or `@easybasket/engine`:

1. **Do not** open a public GitHub issue with exploit details.
2. Report privately via GitHub Security Advisories (**Security → Advisories → Report a vulnerability**) on this repository.
3. Include reproduction steps, affected versions, and potential impact. We aim to acknowledge reports within 48 hours.
