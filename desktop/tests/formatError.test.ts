import { describe, expect, it } from "vitest";
import { formatUserError, stripElectronIpcWrapper } from "../src/utils/formatError";

describe("formatUserError & stripElectronIpcWrapper", () => {
  it("strips Electron remote-method IPC wrapper prefixes cleanly", () => {
    expect(
      stripElectronIpcWrapper(
        "Error invoking remote method 'auth:sign-in-cognito': Error: Incorrect username or password."
      )
    ).toBe("Incorrect username or password.");
  });

  it("translates Cognito sign-in and password policy errors into friendly copy", () => {
    expect(
      formatUserError(
        new Error(
          "Error invoking remote method 'auth:sign-in-cognito': Error: Incorrect username or password."
        )
      )
    ).toBe(
      'Incorrect email or password. Double-check your credentials or click "Forgot password?" below.'
    );

    expect(
      formatUserError(
        "Error invoking remote method 'auth:sign-up-cognito': Error: Password did not conform with policy: Password must have uppercase characters"
      )
    ).toContain("at least one uppercase letter");

    expect(formatUserError("UserNotFoundException: User does not exist.")).toContain(
      "Create an account"
    );

    expect(formatUserError("CodeMismatchException: Invalid verification code provided")).toContain(
      "verification code didn't match"
    );
  });

  it("translates Keychain, Alpaca, IBKR, and network errors cleanly", () => {
    expect(
      formatUserError(
        "Error invoking remote method 'portfolio:fetch': Error: Error while decrypting the ciphertext provided to safeStorage.decryptString."
      )
    ).toContain("OS Keychain");

    expect(formatUserError("Alpaca API 403 Forbidden")).toContain("Alpaca rejected those API credentials");
    expect(
      formatUserError(
        'Alpaca API HTTP 403: {"available":"16.049","code":40310000,"message":"insufficient qty available for order","symbol":"CSCO"}'
      )
    ).toContain("CSCO");
    expect(
      formatUserError(
        'Alpaca API HTTP 403: {"available":"16.049","code":40310000,"message":"insufficient qty available for order","symbol":"CSCO"}'
      )
    ).not.toContain("API credentials");
    expect(
      formatUserError('Alpaca API HTTP 403: {"message": "trade denied due to pattern day trading protection"}')
    ).toContain("Pattern Day Trader (PDT)");
    expect(formatUserError("connect ECONNREFUSED 127.0.0.1:5000")).toContain("IBKR Client Portal Gateway");
    expect(formatUserError("TypeError: fetch failed")).toContain("internet connection");
  });

  it("preserves already-friendly custom messages without mangling them", () => {
    const custom =
      "Automatic Rebalancing requires a live EasyBasket cloud backend. Sign in with a real account first.";
    expect(formatUserError(new Error(`Error invoking remote method 'x': Error: ${custom}`))).toBe(
      custom
    );
  });
});
