import crypto from "crypto";
import { google } from "googleapis";
import { config } from "../config";
import * as connectionRepo from "../repositories/connectionRepo";
import { AlreadyConnected } from "../repositories/connectionRepo";
import { decrypt, encrypt } from "../utils/crypto";

// The state kept in the session between /start and /callback. A reconnect carries the connection id.
export type ConnectState = { nonce: string; createdAt: number; reconnectId?: string };

// A pending state older than this is refused.
export const CONNECT_STATE_TTL_MS = 10 * 60 * 1000;

let now: () => number = () => Date.now();
export const setConnectClock = (fn: (() => number) | null) => {
  now = fn ?? (() => Date.now());
};

declare module "express-session" {
  interface SessionData {
    connectState?: ConnectState;
  }
}

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";
export const EMAIL_SCOPE = "https://www.googleapis.com/auth/userinfo.email";

export type ConnectError =
  | "state" //              missing, stale or mismatching state
  | "google_failed" //      no code, or Google refused the exchange
  | "no_refresh_token" //   Google issued no refresh token
  | "missing_scope" //      the user did not grant mail access
  | "email_unverified" //   Google does not vouch for the address
  | "already_connected" //  the mailbox belongs to an account already (any account)
  | "address_mismatch" //   a reconnect with a different mailbox
  | "not_found"; //         the connection being reconnected is gone

export type GoogleConnectResult = {
  accessToken: string;
  refreshToken?: string;
  grantedScopes: string[];
  email: string;
  emailVerified: boolean;
};

// The network seam of mailbox connect; tests replace it.
export interface GoogleConnectClient {
  exchangeCode(code: string): Promise<GoogleConnectResult>;
  revoke(token: string): Promise<void>;
}

const newOAuthClient = () =>
  new google.auth.OAuth2(config.gmailClientId, config.gmailClientSecret, config.googleConnectRedirectUri);

const realClient: GoogleConnectClient = {
  async exchangeCode(code) {
    const client = newOAuthClient();
    const { tokens } = await client.getToken(code);
    if (!tokens.access_token) throw new Error("Google returned no access token");
    client.setCredentials(tokens);
    const { data } = await google.oauth2({ version: "v2", auth: client }).userinfo.get();
    return {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? undefined,
      grantedScopes: (tokens.scope ?? "").split(/\s+/).filter(Boolean),
      email: data.email ?? "",
      emailVerified: data.verified_email === true,
    };
  },
  async revoke(token) {
    await newOAuthClient().revokeToken(token);
  },
};

let client: GoogleConnectClient = realClient;
export const setGoogleConnectClient = (c: GoogleConnectClient | null) => {
  client = c ?? realClient;
};

// Called after a connection is deleted (Task 6 cancels its running jobs here). Never throws into the request.
type RemovedHook = (connectionId: string) => void | Promise<void>;
let onRemoved: RemovedHook = () => {};
export const setOnConnectionRemoved = (fn: RemovedHook | null) => {
  onRemoved = fn ?? (() => {});
};

// ---------- connect ----------

// Builds the Google URL. The caller stores `connectState` in the session before sending the user there.
// A reconnect must name a connection this account owns; null is returned otherwise.
export const startGoogleConnect = async (
  accountId: string,
  reconnectId?: string,
): Promise<{ url: string; connectState: ConnectState } | null> => {
  if (reconnectId && !(await connectionRepo.findOwned(accountId, reconnectId))) return null;
  const connectState: ConnectState = {
    nonce: crypto.randomBytes(24).toString("hex"),
    createdAt: now(),
    ...(reconnectId ? { reconnectId } : {}),
  };
  const url = newOAuthClient().generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: false,
    scope: [GMAIL_SCOPE, EMAIL_SCOPE],
    state: connectState.nonce,
  });
  return { url, connectState };
};

// Compares bytes: equal string lengths can still be different byte lengths (multibyte input), and
// timingSafeEqual throws on unequal buffers.
const sameNonce = (given: string, expected: string) => {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

// A grant we are not going to keep is handed back to Google; failure is ignored and logged by name only.
const discardGrant = async (refreshToken: string) => {
  try {
    await client.revoke(refreshToken);
  } catch (e) {
    console.error("Discarding rejected grant failed:", (e as Error)?.name);
  }
};

// `expected` is the session's connectState, already removed from the session by the caller.
// Nothing is exchanged with Google until the state checks out.
export const completeGoogleConnect = async (
  accountId: string,
  code: string,
  state: string,
  expected: ConnectState | undefined,
): Promise<{ connectionId: string } | { error: ConnectError }> => {
  if (!expected?.nonce || !state || !sameNonce(state, expected.nonce)) return { error: "state" };
  const age = now() - Number(expected.createdAt);
  if (!Number.isFinite(age) || age < 0 || age > CONNECT_STATE_TTL_MS) return { error: "state" };
  if (!code) return { error: "google_failed" };

  let result: GoogleConnectResult;
  try {
    result = await client.exchangeCode(code);
  } catch (e) {
    // Never log the error object: it can carry the request, code included.
    console.error("Google connect exchange failed:", (e as Error)?.name);
    return { error: "google_failed" };
  }

  if (!result.refreshToken) return { error: "no_refresh_token" };
  if (!result.grantedScopes?.includes(GMAIL_SCOPE)) return { error: "missing_scope" };
  if (result.emailVerified !== true || typeof result.email !== "string" || !result.email.trim()) {
    await discardGrant(result.refreshToken);
    return { error: "email_unverified" };
  }
  const email = result.email.trim().toLowerCase();
  const accessToken = encrypt(result.accessToken);
  const refreshToken = encrypt(result.refreshToken);

  if (expected.reconnectId) {
    const existing = await connectionRepo.findOwned(accountId, expected.reconnectId);
    if (!existing) return { error: "not_found" };
    if (existing.address.toLowerCase() !== email) {
      await discardGrant(result.refreshToken);
      return { error: "address_mismatch" };
    }
    await connectionRepo.updateTokens(existing.id, accessToken, refreshToken);
    await connectionRepo.markActive(existing.id);
    return { connectionId: existing.id };
  }

  try {
    const created = await connectionRepo.createGmail(accountId, {
      address: email,
      providerAccountId: email,
      accessToken,
      refreshToken,
    });
    return { connectionId: created.id };
  } catch (e) {
    if (e instanceof AlreadyConnected) {
      await discardGrant(result.refreshToken);
      return { error: "already_connected" };
    }
    throw e;
  }
};

// ---------- remove ----------

// Revokes the grant at Google (best effort), deletes the connection and its data, then tells the hook.
// False when the connection is not this account's.
export const removeConnection = async (accountId: string, id: string): Promise<boolean> => {
  const connection = await connectionRepo.findOwned(accountId, id);
  if (!connection) return false;

  try {
    await client.revoke(decrypt(connection.refreshToken));
  } catch (e) {
    // Token values and Google's error bodies stay out of the log.
    console.error("Token revoke failed:", { connectionId: id, status: (e as { code?: unknown })?.code });
  }

  const removed = await connectionRepo.remove(accountId, id);
  if (!removed) return false;

  try {
    await onRemoved(id);
  } catch (e) {
    console.error("onRemoved hook failed:", { connectionId: id, message: (e as Error)?.message });
  }
  return true;
};

// ---------- list ----------

export const toConnectionView = (c: connectionRepo.Connection) => ({
  id: c.id,
  provider: c.provider,
  address: c.address,
  status: c.status,
  schedule: connectionRepo.toScheduleView(c),
  isRunning: c.isRunning,
  lastProcessedAt: c.lastProcessedAt,
});

export const listConnections = async (accountId: string) =>
  (await connectionRepo.listByAccount(accountId)).map(toConnectionView);
