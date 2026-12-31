/**
 * Native Cognito Custom Login (ZERO external browser redirect) +
 * In-App Google Sign-In via PKCE inside a child Electron BrowserWindow.
 */

import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { app, BrowserWindow } from "electron";

let localEnvLoaded = false;

/**
 * Load optional non-committed `.env.local` (from `<userData>/.env.local` or app root)
 * so packaged `EasyBasket.app` can connect seamlessly to Staging or Production AWS stacks.
 */
function loadLocalEnvOnce(): void {
  if (localEnvLoaded) return;
  localEnvLoaded = true;
  const candidates: string[] = [];
  try {
    candidates.push(path.join(app.getPath("userData"), ".env.local"));
  } catch {
    // app may not be ready in unit tests
  }
  candidates.push(path.resolve(__dirname, "../.env.local"));
  candidates.push(path.resolve(process.cwd(), ".env.local"));

  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const k = line.slice(0, eq).trim();
        let v = line.slice(eq + 1).trim();
        if (
          (v.startsWith('"') && v.endsWith('"')) ||
          (v.startsWith("'") && v.endsWith("'"))
        ) {
          v = v.slice(1, -1);
        }
        if (k && !process.env[k]) {
          process.env[k] = v;
        }
      }
      break;
    } catch {
      // ignore unreadable env files
    }
  }
}

export interface AuthConfig {
  region: string;
  userPoolId: string;
  clientId: string;
  cognitoDomain: string; // e.g. easybasket-auth-5108.auth.us-west-2.amazoncognito.com
  apiUrl: string;
  cognitoConfigured: boolean;
  googleConfigured: boolean;
  localDevAuthAllowed: boolean;
}

export interface AuthSession {
  userId: string;
  email: string;
  displayName: string;
  provider: "COGNITO" | "GOOGLE";
  idToken: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  isLocalDevSession?: boolean;
}

const CALLBACK_URI = "http://127.0.0.1:43821/auth/callback";

const AUTH_NOT_CONFIGURED_ERROR =
  "EasyBasket authentication is not configured for this build. Connect to a staging or production backend before signing in.";

function isLocalDevAuthAllowed(): boolean {
  return process.env.EASYBASKET_ALLOW_LOCAL_DEV_AUTH === "1";
}

export function getAuthConfig(): AuthConfig {
  loadLocalEnvOnce();
  const region = process.env.EASYBASKET_AWS_REGION || "us-west-2";
  const userPoolId = process.env.EASYBASKET_COGNITO_USER_POOL_ID || "";
  const clientId = process.env.EASYBASKET_COGNITO_CLIENT_ID || "";
  const cognitoDomain = process.env.EASYBASKET_COGNITO_DOMAIN || "";
  const apiUrl = (process.env.EASYBASKET_API_URL || "").replace(/\/$/, "");
  const googleIdpEnabled = process.env.EASYBASKET_GOOGLE_IDP_ENABLED === "1";
  return {
    region,
    userPoolId,
    clientId,
    cognitoDomain,
    apiUrl,
    cognitoConfigured: Boolean(userPoolId && clientId),
    googleConfigured: Boolean(clientId && cognitoDomain && googleIdpEnabled),
    localDevAuthAllowed: isLocalDevAuthAllowed(),
  };
}

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const parts = jwt.split(".");
  if (parts.length < 2) return {};
  const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(Buffer.from(b64, "base64").toString("utf8")) as Record<string, unknown>;
}

function toFriendlyCognitoError(errorType: string, rawMessage: string): string {
  const type = errorType.split("#").pop() || "";
  const lower = rawMessage.toLowerCase();

  if (type === "NotAuthorizedException") {
    if (lower.includes("password attempts exceeded")) {
      return 'Too many failed sign-in attempts. Wait a few minutes or click "Forgot password?" to reset your password.';
    }
    if (lower.includes("incorrect username or password")) {
      return 'Incorrect email or password. Double-check your credentials or click "Forgot password?" below.';
    }
    return "Sign-in could not be authorized. Please check your email and password and try again.";
  }
  if (type === "UserNotFoundException") {
    return 'No EasyBasket account was found for that email address. Click "Create an account" below to sign up.';
  }
  if (type === "UserNotConfirmedException") {
    return "Your email address isn't verified yet. Check your inbox for the 6-digit verification code from EasyBasket.";
  }
  if (type === "UsernameExistsException") {
    return 'An account with that email already exists. Try signing in or click "Forgot password?" to reset it.';
  }
  if (type === "InvalidPasswordException") {
    if (lower.includes("uppercase")) {
      return "Your password needs at least one uppercase letter (use 10+ characters with uppercase, lowercase, and a number).";
    }
    if (lower.includes("lowercase")) {
      return "Your password needs at least one lowercase letter (use 10+ characters with uppercase, lowercase, and a number).";
    }
    if (lower.includes("numeric") || lower.includes("number")) {
      return "Your password needs at least one number (use 10+ characters with uppercase, lowercase, and a number).";
    }
    return "Password must be at least 10 characters and include an uppercase letter, a lowercase letter, and a number.";
  }
  if (type === "CodeMismatchException") {
    return "That verification code didn't match. Check the latest 6-digit email from EasyBasket and try again.";
  }
  if (type === "ExpiredCodeException") {
    return "That verification code has expired. Please request a new code and try again.";
  }
  if (type === "LimitExceededException" || type === "TooManyRequestsException") {
    return "Too many attempts right now. Please wait a few minutes before trying again.";
  }
  if (type === "InvalidParameterException") {
    if (lower.includes("email")) {
      return "Please enter a valid email address.";
    }
    return "Please check your sign-in details and try again.";
  }
  return rawMessage || "Authentication failed. Please try again.";
}

async function cognitoRpc<T>(region: string, action: string, payload: Record<string, unknown>): Promise<T> {
  const endpoint = `https://cognito-idp.${region}.amazonaws.com/`;
  let resp: Response;
  try {
    resp = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-amz-json-1.1",
        "X-Amz-Target": `AWSCognitoIdentityProviderService.${action}`,
      },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error("Couldn't reach EasyBasket's sign-in server. Check your internet connection and try again.");
  }

  let data: Record<string, unknown> = {};
  try {
    data = (await resp.json()) as Record<string, unknown>;
  } catch {
    // non-JSON response
  }
  if (!resp.ok) {
    const errType = String(data.__type || "");
    const rawMsg = String(data.message || errType || `Sign-in request failed (HTTP ${resp.status})`);
    throw new Error(toFriendlyCognitoError(errType, rawMsg));
  }
  return data as T;
}

/**
 * Custom Cognito Email/Password login executed natively inside Electron.
 * Never opens an external browser or redirects to Cognito Hosted UI.
 */
export async function signInWithCognito(email: string, password: string): Promise<AuthSession> {
  const cfg = getAuthConfig();
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !password) {
    throw new Error("Email and password are required.");
  }

  if (!cfg.cognitoConfigured) {
    if (!cfg.localDevAuthAllowed) {
      throw new Error(AUTH_NOT_CONFIGURED_ERROR);
    }
    const userId = "local-" + crypto.createHash("sha256").update(cleanEmail).digest("hex").slice(0, 16);
    return {
      userId,
      email: cleanEmail,
      displayName: cleanEmail.split("@")[0],
      provider: "COGNITO",
      idToken: "local-dev-token",
      accessToken: "local-dev-token",
      expiresAt: Date.now() + 24 * 3600 * 1000,
      isLocalDevSession: true,
    };
  }

  const res = await cognitoRpc<{
    AuthenticationResult?: {
      IdToken: string;
      AccessToken: string;
      RefreshToken?: string;
      ExpiresIn: number;
    };
    ChallengeName?: string;
  }>(cfg.region, "InitiateAuth", {
    AuthFlow: "USER_PASSWORD_AUTH",
    ClientId: cfg.clientId,
    AuthParameters: {
      USERNAME: cleanEmail,
      PASSWORD: password,
    },
  });

  if (res.ChallengeName) {
    throw new Error(`Additional Cognito challenge required: ${res.ChallengeName}`);
  }
  const auth = res.AuthenticationResult;
  if (!auth?.IdToken || !auth?.AccessToken) {
    throw new Error("Cognito did not return valid authentication tokens.");
  }

  const claims = decodeJwtPayload(auth.IdToken);
  return {
    userId: String(claims.sub || cleanEmail),
    email: String(claims.email || cleanEmail),
    displayName: String(claims.name || claims.email || cleanEmail),
    provider: "COGNITO",
    idToken: auth.IdToken,
    accessToken: auth.AccessToken,
    refreshToken: auth.RefreshToken,
    expiresAt: Date.now() + (auth.ExpiresIn || 3600) * 1000,
  };
}

export async function signUpWithCognito(
  email: string,
  password: string,
  fullName?: string
): Promise<{ userSub: string; userConfirmed: boolean; isLocalDev?: boolean }> {
  const cfg = getAuthConfig();
  const cleanEmail = email.trim().toLowerCase();
  if (!cfg.cognitoConfigured) {
    if (!cfg.localDevAuthAllowed) {
      throw new Error(AUTH_NOT_CONFIGURED_ERROR);
    }
    const userSub = "local-" + crypto.createHash("sha256").update(cleanEmail).digest("hex").slice(0, 16);
    return { userSub, userConfirmed: true, isLocalDev: true };
  }

  const attrs = [{ Name: "email", Value: cleanEmail }];
  if (fullName?.trim()) attrs.push({ Name: "name", Value: fullName.trim() });

  const res = await cognitoRpc<{ UserSub: string; UserConfirmed: boolean }>(cfg.region, "SignUp", {
    ClientId: cfg.clientId,
    Username: cleanEmail,
    Password: password,
    UserAttributes: attrs,
  });
  return { userSub: res.UserSub, userConfirmed: Boolean(res.UserConfirmed) };
}

export async function confirmCognitoSignUp(email: string, code: string): Promise<{ confirmed: boolean }> {
  const cfg = getAuthConfig();
  if (!cfg.cognitoConfigured) {
    if (!cfg.localDevAuthAllowed) {
      throw new Error(AUTH_NOT_CONFIGURED_ERROR);
    }
    return { confirmed: true };
  }
  await cognitoRpc(cfg.region, "ConfirmSignUp", {
    ClientId: cfg.clientId,
    Username: email.trim().toLowerCase(),
    ConfirmationCode: code.trim(),
  });
  return { confirmed: true };
}

/**
 * Trigger Cognito ForgotPassword natively inside the app (sends 6-digit verification code via email).
 * Works immediately with Cognito's built-in mailer (no custom domain required) and automatically uses
 * AWS SES once a custom domain (e.g., easybasket.io) is linked to the User Pool.
 */
export async function startForgotPassword(
  email: string
): Promise<{ sent: boolean; deliveryDestination?: string; isLocalDev?: boolean }> {
  const cfg = getAuthConfig();
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail) {
    throw new Error("Please enter your email address first.");
  }
  if (!cfg.cognitoConfigured) {
    if (!cfg.localDevAuthAllowed) {
      throw new Error(AUTH_NOT_CONFIGURED_ERROR);
    }
    return {
      sent: true,
      deliveryDestination: cleanEmail,
      isLocalDev: true,
    };
  }
  const res = await cognitoRpc<{
    CodeDeliveryDetails?: { Destination?: string; DeliveryMedium?: string };
  }>(cfg.region, "ForgotPassword", {
    ClientId: cfg.clientId,
    Username: cleanEmail,
  });
  return {
    sent: true,
    deliveryDestination: res.CodeDeliveryDetails?.Destination || cleanEmail,
  };
}

/** Complete Cognito ConfirmForgotPassword with the 6-digit email code and a new password. */
export async function confirmForgotPassword(
  email: string,
  code: string,
  newPassword: string
): Promise<{ reset: boolean; isLocalDev?: boolean }> {
  const cfg = getAuthConfig();
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !code.trim() || !newPassword) {
    throw new Error("Email, verification code, and new password are required.");
  }
  if (!cfg.cognitoConfigured) {
    if (!cfg.localDevAuthAllowed) {
      throw new Error(AUTH_NOT_CONFIGURED_ERROR);
    }
    return { reset: true, isLocalDev: true };
  }
  await cognitoRpc(cfg.region, "ConfirmForgotPassword", {
    ClientId: cfg.clientId,
    Username: cleanEmail,
    ConfirmationCode: code.trim(),
    Password: newPassword,
  });
  return { reset: true };
}

/**
 * In-App Google Sign-In via Cognito Google IdP + PKCE inside a dedicated modal Electron window.
 * Keeps the entire sign-in flow strictly inside the desktop app with zero external browser redirects.
 */
export async function signInWithGoogleInApp(parentWindow: BrowserWindow | null): Promise<AuthSession> {
  const cfg = getAuthConfig();
  if (!cfg.googleConfigured) {
    if (!cfg.cognitoConfigured && cfg.localDevAuthAllowed) {
      return {
        userId: "local-google-user",
        email: "google-dev@easybasket.local",
        displayName: "Google Dev User",
        provider: "GOOGLE",
        idToken: "local-dev-google-token",
        accessToken: "local-dev-google-token",
        expiresAt: Date.now() + 24 * 3600 * 1000,
        isLocalDevSession: true,
      };
    }
    throw new Error(
      !cfg.cognitoConfigured
        ? AUTH_NOT_CONFIGURED_ERROR
        : "Google Sign-In is not enabled in this environment yet. Sign in with your email and password instead."
    );
  }

  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const state = crypto.randomBytes(16).toString("hex");

  const authUrl = new URL(`https://${cfg.cognitoDomain}/oauth2/authorize`);
  authUrl.searchParams.set("identity_provider", "Google");
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", cfg.clientId);
  authUrl.searchParams.set("redirect_uri", CALLBACK_URI);
  authUrl.searchParams.set("scope", "openid email profile");
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", state);

  const authCode = await new Promise<string>((resolve, reject) => {
    const popup = new BrowserWindow({
      width: 500,
      height: 660,
      parent: parentWindow || undefined,
      modal: true,
      title: "Sign in with Google — EasyBasket",
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });

    let settled = false;
    const handleRedirect = (url: string) => {
      if (!url.startsWith(CALLBACK_URI)) return false;
      const parsed = new URL(url);
      const err = parsed.searchParams.get("error");
      const code = parsed.searchParams.get("code");
      const returnedState = parsed.searchParams.get("state");
      settled = true;
      popup.close();
      if (err) {
        reject(new Error(`Google Sign-In failed: ${err}`));
      } else if (!code || returnedState !== state) {
        reject(new Error("Google Sign-In failed state/code verification."));
      } else {
        resolve(code);
      }
      return true;
    };

    popup.webContents.on("will-redirect", (e, url) => {
      if (handleRedirect(url)) e.preventDefault();
    });
    popup.webContents.on("will-navigate", (e, url) => {
      if (handleRedirect(url)) e.preventDefault();
    });
    popup.on("closed", () => {
      if (!settled) reject(new Error("Google Sign-In was cancelled before completing."));
    });
    popup.loadURL(authUrl.toString()).catch((err) => {
      if (!settled) {
        settled = true;
        popup.close();
        reject(err);
      }
    });
  });

  // Exchange PKCE code for Cognito tokens
  const tokenResp = await fetch(`https://${cfg.cognitoDomain}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: cfg.clientId,
      code: authCode,
      redirect_uri: CALLBACK_URI,
      code_verifier: verifier,
    }).toString(),
  });
  const tokenData = (await tokenResp.json()) as {
    id_token?: string;
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
  };
  if (!tokenResp.ok || !tokenData.id_token || !tokenData.access_token) {
    throw new Error(tokenData.error || `Token exchange failed (HTTP ${tokenResp.status})`);
  }

  const claims = decodeJwtPayload(tokenData.id_token);
  return {
    userId: String(claims.sub),
    email: String(claims.email || "user@easybasket.app"),
    displayName: String(claims.name || claims.email || "Google User"),
    provider: "GOOGLE",
    idToken: tokenData.id_token,
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token,
    expiresAt: Date.now() + (tokenData.expires_in || 3600) * 1000,
  };
}
