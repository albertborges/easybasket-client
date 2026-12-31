export const CURRENT_TOS_VERSION = "2026-12-26-v1";

export const TERMS_OF_SERVICE_SECTIONS = [
  {
    heading: "1. Complete Relinquishment of Responsibility, Liability, and Risk",
    body: `BY ACCESSING, INSTALLING, OR USING EASYBASKET ("EASYBASKET", "EASYBASKET.IO", "THE SOFTWARE"), YOU EXPRESSLY ACKNOWLEDGE, UNDERSTAND, AND AGREE THAT YOU ASSUME ONE HUNDRED PERCENT (100%) OF ALL FINANCIAL, MARKET, EXECUTION, TAX, LEGAL, REGULATORY, AND SOFTWARE RISKS ASSOCIATED WITH ITS USE. EASYBASKET, ITS CREATORS, DEVELOPERS, CONTRIBUTORS, OFFICERS, AFFILIATES, AND LICENSORS EXPRESSLY RELINQUISH AND DISCLAIM ANY AND ALL RESPONSIBILITY, DUTY, OR LIABILITY WHATSOEVER FOR ANY LOSSES, DAMAGES, TAX CONSEQUENCES, MISSED TRADES, TRACKING ERROR, OR OTHER OUTCOMES ARISING FROM YOUR USE OF THIS PRODUCT.`,
  },
  {
    heading: "2. Not Investment, Tax, Legal, or Fiduciary Advice — Non-Affiliation",
    body: `EasyBasket is a self-directed software utility only. EasyBasket is NOT a registered investment adviser (RIA), broker-dealer, fiduciary, tax professional, CPA, or law firm. Nothing displayed, calculated, suggested, or executed by EasyBasket — including portfolio drift metrics, US Large Cap 500 (US500) or US Top 100 Growth/Tech (US100) market-cap basket weights, FIFO/HIFO tax-lot projections, quadratic-programming trade allocations, or tax-loss harvesting estimates — constitutes investment, financial, legal, or tax advice. EasyBasket's US500 and US100 baskets are independent, rules-based market-cap baskets and are NOT affiliated with, endorsed by, sponsored by, or licensed from S&P Dow Jones Indices, Nasdaq, Inc., or any third-party index provider.`,
  },
  {
    heading: "3. Wash-Sale Rule & Tax Disclaimer",
    body: `Although EasyBasket implements automated 31-day cross-account wash-sale safeguards and dual-class security checks, EasyBasket CANNOT observe trades, dividend reinvestments (DRIP), IRA purchases, spousal accounts, or substantially identical securities held at external brokerages or accounts not connected to EasyBasket. IRS Section 1091 wash-sale compliance, cost-basis accounting, Form 1099-B / Form 8949 reconciliation, and tax reporting remain strictly and exclusively YOUR responsibility. EasyBasket makes ZERO guarantee that wash sales will never occur or that estimated tax savings will be realized.`,
  },
  {
    heading: "4. Automated Execution, Brokerage Lot Rules & Software Risk",
    body: `Securities trading involves substantial risk of loss, including total loss of principal. Market gaps, low liquidity, partial fills, API outages, third-party brokerage errors or clearing lot mismatches (including Alpaca Markets FIFO clearing and Interactive Brokers Client Portal Gateway sessions/Tax Optimizer rules), stale market-cap data, software bugs, or scheduled cron delays can cause unexpected fills, slippage, tracking divergence, or unexecuted rebalances. THE SOFTWARE IS PROVIDED STRICTLY "AS IS" AND "AS AVAILABLE", WITHOUT WARRANTIES OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, OR NON-INFRINGEMENT.`,
  },
  {
    heading: "5. Limitation of Liability & Indemnification",
    body: `TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, IN NO EVENT SHALL EASYBASKET OR ITS OPERATORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, EXEMPLARY, OR PUNITIVE DAMAGES (INCLUDING TRADING LOSSES, LOST PROFITS, DISALLOWED TAX LOSSES, TAX PENALTIES, OR LOST DATA), REGARDLESS OF THEORY OF LIABILITY. YOUR MAXIMUM RECOVERABLE DAMAGES FROM EASYBASKET SHALL BE ZERO DOLLARS ($0.00). You agree to indemnify, defend, and hold harmless EasyBasket and its operators from any claims, liabilities, or expenses arising from your brokerage activity or use of the Software.`,
  },
  {
    heading: "6. API Key Storage & Local-First Privacy Architecture",
    body: `When Automatic Rebalancing is OFF (the default), your Alpaca API keys remain strictly local on your desktop device inside OS-encrypted storage (macOS Keychain / Windows DPAPI / OS Secret Service) and are NEVER transmitted to EasyBasket servers. Only if you explicitly enable Automatic Rebalancing and re-enter your Alpaca API keys are those keys transmitted over TLS and stored encrypted in AWS Secrets Manager for scheduled rebalancing. When you disable Automatic Rebalancing, EasyBasket immediately issues a permanent deletion (ForceDeleteWithoutRecovery) to purge your API key from AWS Secrets Manager.`,
  },
];
