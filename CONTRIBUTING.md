# Contributing to EasyBasket Desktop

Thank you for your interest in improving EasyBasket!

## Local Setup

```bash
git clone https://github.com/albertborges/easybasket-desktop.git
cd easybasket-desktop
npm run install:all
npm run build
npm test
```

## Architecture Guidelines

- **Keep modules focused:** Place portfolio math, wash-sale rules, tax-lot accounting, and broker API clients in `packages/engine/src/`. Keep Electron IPC handlers split by domain under `desktop/electron/ipc/` and React views modular under `desktop/src/components/`.
- **Zero silent mocks in production builds:** Never fabricate authentication sessions or fake backend storage when backend configuration is absent.
- **Never commit secrets or real brokerage keys:** Test exclusively against Paper trading accounts (`PK...` keys) or unit mocks.

## Before Opening a Pull Request

Ensure all checks pass locally:

```bash
npm --prefix packages/engine run build && npm --prefix packages/engine test
npm --prefix desktop run build && npm --prefix desktop test
```

Any changes to `packages/engine/src/` affecting tax-loss harvesting, wash-sale lockouts, or rebalancing **must** include unit tests and pass the full-year dual-account IRS Section 1091 audit test (`historicalBacktest.test.ts`).
