/**
 * Converts raw Electron IPC, AWS Cognito, Alpaca, IBKR, Keychain, and network errors
 * into clear, actionable messages for desktop users.
 */

export function stripElectronIpcWrapper(message: string): string {
  let clean = (message || "").trim();
  // Electron wraps ipcMain.handle rejections as:
  // "Error invoking remote method 'channel:name': Error: Actual message"
  clean = clean.replace(/^Error invoking remote method '[^']+':\s*/i, "");
  clean = clean.replace(/^(?:Error|TypeError|RangeError|SyntaxError):\s*/i, "");
  // Sometimes nested once more if re-thrown across IPC boundaries
  clean = clean.replace(/^(?:Error|TypeError):\s*/i, "");
  return clean.trim();
}

export function formatUserError(err: unknown, fallback = "Something went wrong. Please try again."): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : String(err ?? "");
  const msg = stripElectronIpcWrapper(raw);
  if (!msg) return fallback;

  const lower = msg.toLowerCase();

  // --- AWS Cognito authentication errors ---
  if (lower.includes("incorrect username or password")) {
    return "Incorrect email or password. Double-check your credentials or click \"Forgot password?\" below.";
  }
  if (lower.includes("password attempts exceeded")) {
    return "Too many failed sign-in attempts. Wait a few minutes or click \"Forgot password?\" to reset your password.";
  }
  if (lower.includes("user does not exist") || lower.includes("usernotfoundexception")) {
    return "No EasyBasket account was found for that email address. Click \"Create an account\" below to sign up.";
  }
  if (lower.includes("user is not confirmed") || lower.includes("usernotconfirmedexception")) {
    return "Your email address isn't verified yet. Check your inbox for the 6-digit verification code from EasyBasket.";
  }
  if (
    lower.includes("account with the given email already exists") ||
    lower.includes("usernameexistsexception") ||
    lower.includes("user already exists")
  ) {
    return "An account with that email already exists. Try signing in or click \"Forgot password?\" to reset it.";
  }
  if (lower.includes("password did not conform with policy") || lower.includes("invalidpasswordexception")) {
    if (lower.includes("uppercase")) {
      return "Your password needs at least one uppercase letter (use 10+ characters with uppercase, lowercase, and a number).";
    }
    if (lower.includes("lowercase")) {
      return "Your password needs at least one lowercase letter (use 10+ characters with uppercase, lowercase, and a number).";
    }
    if (lower.includes("numeric") || lower.includes("number")) {
      return "Your password needs at least one number (use 10+ characters with uppercase, lowercase, and a number).";
    }
    if (lower.includes("not long enough") || lower.includes("length")) {
      return "Your password is too short. Use at least 10 characters with uppercase, lowercase, and a number.";
    }
    return "Password must be at least 10 characters and include an uppercase letter, a lowercase letter, and a number.";
  }
  if (lower.includes("invalid verification code") || lower.includes("codemismatchexception")) {
    return "That verification code didn't match. Check the latest 6-digit email from EasyBasket and try again.";
  }
  if (lower.includes("expired") && (lower.includes("code") || lower.includes("expiredcodeexception"))) {
    return "That verification code has expired. Please request a new code and try again.";
  }
  if (
    lower.includes("attempt limit exceeded") ||
    lower.includes("limitexceededexception") ||
    lower.includes("too many requests") ||
    lower.includes("toomanyrequestsexception")
  ) {
    return "Too many attempts right now. Please wait a few minutes before trying again.";
  }
  if (lower.includes("google sign-in window was closed")) {
    return "Google Sign-In was cancelled before completing.";
  }

  // --- macOS Keychain / Electron safeStorage errors ---
  if (lower.includes("safestorage.decryptstring") || lower.includes("decrypting the ciphertext")) {
    return "Your saved local API key could not be decrypted by your OS Keychain. Re-enter your brokerage API key to re-save it locally.";
  }

  // --- Brokerage (Alpaca / IBKR) errors ---
  if (lower.includes("pattern day trad") || lower.includes("daytrade") || lower.includes("pdt protection")) {
    return "Alpaca blocked this order under FINRA Pattern Day Trader (PDT) protection (margin accounts under $25,000 are limited to 3 same-day round trips in 5 business days). Wait until the next trading day and try again.";
  }
  if (lower.includes("insufficient qty available")) {
    const symMatch = /"symbol"\s*:\s*"([^"]+)"/i.exec(msg);
    const symLabel = symMatch ? ` for ${symMatch[1]}` : "";
    return `Alpaca rejected a sell order${symLabel} because available share quantity changed slightly intraday. Click Refresh and try again.`;
  }
  if (lower.includes("insufficient buying power")) {
    return "Your brokerage reported insufficient buying power for one or more orders. Wait a few seconds for recent sells to settle, click Refresh, and try again.";
  }
  if (lower.includes("not fractionable") || lower.includes("fractional")) {
    const symMatch = /"symbol"\s*:\s*"([^"]+)"/i.exec(msg);
    const symLabel = symMatch ? ` (${symMatch[1]})` : "";
    return `Alpaca rejected a fractional order${symLabel}. Check that fractional trading is supported for this asset.`;
  }
  if (lower.includes("alpaca") && (lower.includes("40310000") || lower.includes("42210000"))) {
    const jsonMsg = /"message"\s*:\s*"([^"]+)"/i.exec(msg);
    const symMatch = /"symbol"\s*:\s*"([^"]+)"/i.exec(msg);
    if (jsonMsg) {
      return `Alpaca rejected the order${symMatch ? ` (${symMatch[1]})` : ""}: ${jsonMsg[1]}`;
    }
  }
  if (
    (lower.includes("alpaca") &&
      (lower.includes("401") ||
        lower.includes("unauthorized") ||
        (lower.includes("403") && !lower.includes("40310000") && (lower.includes("forbidden") || lower.includes("unauthorized") || lower.includes("credential"))))) ||
    lower.includes("invalid api key")
  ) {
    return "Alpaca rejected those API credentials. Double-check your API Key ID, Secret Key, and Paper vs. Live selection.";
  }
  if (lower.includes("alpaca") && (lower.includes("429") || lower.includes("rate limit"))) {
    return "Alpaca is temporarily rate-limiting requests. Wait a few seconds and click Refresh.";
  }
  if (lower.includes("econnrefused") && (lower.includes("5000") || lower.includes("ibkr") || lower.includes("localhost"))) {
    return "Couldn't reach the local IBKR Client Portal Gateway. Make sure it is running on this computer and signed in.";
  }

  // --- Backend & network errors ---
  if (lower.includes("backend api 401") || lower.includes("backend api 403")) {
    return "Your EasyBasket session has expired. Please sign out and sign back in.";
  }
  if (/backend api 5\d\d/i.test(msg)) {
    return "EasyBasket's cloud service is temporarily unavailable. Please try again in a moment.";
  }
  if (
    lower.includes("fetch failed") ||
    lower.includes("enotfound") ||
    lower.includes("etimedout") ||
    lower.includes("econnreset") ||
    lower.includes("networkerror") ||
    lower.includes("failed to fetch")
  ) {
    return "Couldn't connect to the server. Check your internet connection and try again.";
  }

  return msg;
}
