# EasyBasket Desktop & Direct-Indexing Engine

[![EasyBasket Desktop CI](https://github.com/albertborges/easybasket-desktop/actions/workflows/ci.yml/badge.svg)](https://github.com/albertborges/easybasket-desktop/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)

**Local-first direct indexing and tax-loss harvesting (TLH) for individual investors.**

EasyBasket lets you hold the underlying stocks of clean-room rules-based **US500** (US Large Cap 500) and **US100** (US Top 100 Growth/Tech) market-cap baskets directly inside your own **Alpaca** or **Interactive Brokers (IBKR)** brokerage account—with **0% AUM fees**, **zero custody**, and **100% auditable client-side security**.

---

## Why Open Source?

Asking investors to connect brokerage API keys requires verifiable trust. This repository contains the **entire Electron desktop application** and the **entire deterministic rebalancing & tax-loss harvesting engine (`@easybasket/engine`)**, so anyone can inspect and verify:

1. **Local-First API Key Guarantee:** When Automatic Rebalancing is **OFF**, your Alpaca API keys are encrypted in your OS Keychain (`Electron safeStorage`) and **never leave your machine**. Interactive Brokers runs strictly through your local Client Portal Gateway (`localhost:5000`).
2. **No Withdrawal Permissions Needed:** EasyBasket only reads balances/positions/fills and submits stock orders. Brokerage trading keys cannot transfer or withdraw funds.
3. **Explicit Opt-In & Permanent Deletion:** Cloud Automatic Rebalancing (`$2/mo`) is strictly opt-in per account, requires re-entering your Alpaca key, and permanently deletes your key from AWS Secrets Manager (`ForceDeleteWithoutRecovery`) the moment you toggle it off.
4. **Transparent Portfolio Math:** Every rebalance preview, FIFO/HIFO lot depletion, 31-day bidirectional wash-sale check, Tax-Locked gain protection, and FINRA PDT round-trip guard runs deterministically in open-source TypeScript.

---

## Repository Architecture

```text
easybasket-desktop/
├── packages/engine/              # @easybasket/engine — zero-runtime-dependency math & brokerage core
│   ├── src/
│   │   ├── covariance.ts         # Ledoit-Wolf shrunk covariance & sector factor risk model
│   │   ├── qpSolver.ts           # Convex Frank-Wolfe QP tracking-error minimizer
│   │   ├── drift.ts              # L1 drift, tracking error, lot-level G/L estimation
│   │   ├── tlhPlanner.ts         # Tax-loss harvesting selection, TE caps, & daily tranching
│   │   ├── qpEngine.ts           # 4-phase trade planner (TLH → Drift → QP Buy → Atomic Wash-Sale Gate)
│   │   ├── washSaleGuard.ts      # Cross-account 31-day bidirectional IRS Sec. 1091 shield
│   │   ├── taxLots.ts            # Broker-aligned FIFO (Alpaca) & HIFO (IBKR) lot ledger
│   │   ├── seedBaskets.ts        # Normalized weight utilities & offline seed fallback
│   │   ├── marketCapFeeds.ts     # Public market-cap feed connectors
│   │   ├── indexData.ts          # Clean-room US500 / US100 basket builder & daily weight refresher
│   │   ├── alpacaClient.ts       # Alpaca REST v2 client + US Eastern PDT day-trade tracker
│   │   ├── ibkrClient.ts         # Local IBKR Client Portal Gateway client
│   │   └── backtest.ts           # Multi-account historical simulation & independent IRS auditor
│   └── tests/                    # 31 Vitest tests incl. full-year dual-account IRS Sec. 1091 audit
└── desktop/                      # Electron 33 + React 19 desktop client
    ├── electron/
    │   ├── main.ts               # App lifecycle, BrowserWindow, Dock icon
    │   ├── preload.ts            # Context-isolated IPC bridge with clean error unwrapping
    │   ├── keyVault.ts           # OS Keychain (`safeStorage`) encrypted local vault
    │   ├── cognitoAuth.ts        # Native in-app Cognito & PKCE Google auth
    │   ├── backendClient.ts      # Optional authenticated EasyBasket Cloud API client
    │   ├── brokerRuntime.ts      # Tax-lot sync, wash-sale lock aggregation, same-day PDT check
    │   └── ipc/
    │       ├── authHandlers.ts      # Auth, Terms of Service, Feedback IPC
    │       ├── ibkrHandlers.ts      # Local IBKR Client Portal Gateway IPC
    │       ├── accountHandlers.ts   # Multi-broker CRUD, Keychain, Auto-Rebalance opt-in
    │       └── portfolioHandlers.ts # Portfolio sync, manual rebalance preview & execution
    ├── src/
    │   ├── App.tsx
    │   ├── components/           # Modular React UI components
    │   └── utils/formatError.ts  # Human-friendly Cognito/Alpaca/IBKR/Keychain error messages
    └── tests/
```

---

## Core Safety & Tax Guardrails

| Guardrail | Behavior |
|---|---|
| **Cross-Account 31-Day Wash-Sale Shield** | Tracks loss sales AND recent purchases across **all** connected accounts (Alpaca + IBKR) and dual-class share groups (`GOOG`/`GOOGL`, `BRK.A`/`BRK.B`) using a 31-day buffer. |
| **Tax-Locked Rebalancing (Default ON)** | Never sells appreciated winners at a capital gain during drift trimming; aligns weights via TLH swaps and incoming cash instead. |
| **Same-Day Round-Trip / PDT Guard** | Blocks buying and selling the same ticker on the same US Eastern trading day, preventing FINRA Pattern Day Trader (`< $25k`) blocks and cash-account Good Faith Violations. |
| **Broker-Aligned Tax Lots** | Automatically aligns with **FIFO** for Alpaca (matching Alpaca 1099-B) and **HIFO** for Interactive Brokers (matching IBKR Tax Optimizer). |

---

## Quick Start (Development)

**Prerequisites:** Node.js `22+` and npm `10+`.

```bash
# 1. Install dependencies for both @easybasket/engine and desktop
npm run install:all

# 2. Build and run all unit & IRS Section 1091 wash-sale backtests
npm run build
npm test

# 3. Launch the Electron desktop app locally
#    (Create desktop/.env.local with your Cognito/API endpoint, or set
#     EASYBASKET_ALLOW_LOCAL_DEV_AUTH=1 for offline UI development)
npm start
```

### Packaging Installers

```bash
# Build unpacked app bundle locally (macOS arm64/x64)
npm run package:dir

# Build distributable installers
npm run package:mac   # .dmg + .zip
npm run package:win   # .exe (NSIS)
```

---

## Security & Vulnerability Reporting

See [SECURITY.md](SECURITY.md) for our threat model, OS Keychain architecture, and responsible disclosure instructions.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, coding conventions, and PR test requirements.

## Disclaimer & Non-Affiliation

EasyBasket is independent, rules-based software and is **not affiliated with, endorsed by, or licensed by S&P Dow Jones Indices LLC, Nasdaq, Inc., Invesco, Alpaca Markets, or Interactive Brokers**. EasyBasket is not a registered investment adviser, broker-dealer, or tax advisor. Use at your own risk; review the in-app Terms of Service before trading.

## License

Licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)** — see [LICENSE](LICENSE).
