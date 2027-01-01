import crypto from "crypto";
import { runtime } from "../module/runtime";
import type { AuthInfo } from "../module/contract";
import * as connectionRepo from "../repositories/connectionRepo";
import { buildGoogleAuthUrl, CONNECT_STATE_TTL_MS, finishGoogleConnect, type ConnectError } from "./connectionService";

// Gmail connect without a session (inside Hina). The state that makes the Google round trip safe is not kept anywhere: it
// is signed, and carries who started the link, so completing it needs nothing but the signature and the clock.
//
//   state = base64url(JSON { v: 1, uid, wid, nonce, iat, rid? }) + "." + base64url(HMAC-SHA256(subkey, first part))
//   subkey = HKDF-SHA256(cryptoSecret, info "shiori/connect-state", 32 bytes)
//
// `uid` and `wid` are the caller's user and workspace: a state only completes for the one who started it. `iat` is
// runtime().now() in ms and the state lives CONNECT_STATE_TTL_MS. `rid` is the connection being reconnected.
// The signature, owner and age are checked BEFORE the code is exchanged. Neither the state nor the code nor any token is
// ever logged, and every refusal is the same ConnectError, so a caller learns nothing about why.

const STATE_VERSION = 1;
const STATE_INFO = "shiori/connect-state";
// The route caps both inputs at this length; a longer state cannot be ours.
const MAX_STATE_LENGTH = 2048;

type Claims = { v: number; uid: string; wid: string; nonce: string; iat: number; rid?: string; ru?: string };

const subkey = (): Buffer =>
  Buffer.from(crypto.hkdfSync("sha256", Buffer.from(runtime().settings.cryptoSecret), Buffer.alloc(0), STATE_INFO, 32));

const mac = (payload: string): string => crypto.createHmac("sha256", subkey()).update(payload).digest("base64url");

// Compares bytes: equal string lengths can still be different byte lengths (multibyte input), and timingSafeEqual
// throws on buffers of unequal length.
const sameText = (given: string, expected: string): boolean => {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const sign = (claims: Claims): string => {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${payload}.${mac(payload)}`;
};

// The claims of a state that was signed by us, is current, and was made for exactly this user and workspace; else null.
const verify = (auth: AuthInfo, state: unknown): Claims | null => {
  if (typeof state !== "string" || state.length === 0 || state.length > MAX_STATE_LENGTH) return null;
  const parts = state.split(".");
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  if (!sameText(signature, mac(payload))) return null;

  let claims: Claims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!claims || typeof claims !== "object" || claims.v !== STATE_VERSION) return null;
  if (typeof claims.uid !== "string" || typeof claims.wid !== "string" || typeof claims.nonce !== "string") return null;
  if (claims.rid !== undefined && typeof claims.rid !== "string") return null;
  if (claims.ru !== undefined && typeof claims.ru !== "string") return null;
  if (claims.uid !== auth.userId || claims.wid !== auth.workspaceId) return null;
  const age = runtime().now().getTime() - Number(claims.iat);
  if (typeof claims.iat !== "number" || !Number.isFinite(age) || age < 0 || age > CONNECT_STATE_TTL_MS) return null;
  return claims;
};

// The Google URL to send the user to. A reconnect must name a connection the caller owns (looked up through their own
// account, so a connection of another user or workspace looks exactly like a missing one); null otherwise.
export async function startLink(
  auth: AuthInfo,
  reconnectId?: string,
  redirectUri?: string,
): Promise<{ url: string } | null> {
  if (reconnectId !== undefined && !(await connectionRepo.findOwned(auth.userId, reconnectId))) return null;
  const state = sign({
    v: STATE_VERSION,
    uid: auth.userId,
    wid: auth.workspaceId,
    nonce: crypto.randomBytes(16).toString("base64url"),
    iat: runtime().now().getTime(),
    ...(reconnectId !== undefined ? { rid: reconnectId } : {}),
    ...(redirectUri !== undefined ? { ru: redirectUri } : {}),
  });
  return { url: buildGoogleAuthUrl(state, redirectUri) };
}

// Finishes the connect from the shell page's `{ code, state }`. Nothing is exchanged with Google until the state checks out.
// A rejected grant is not revoked, for the reason given on completeGoogleConnect.
export async function completeLink(
  auth: AuthInfo,
  code: string,
  state: string,
): Promise<{ connectionId: string } | { error: ConnectError }> {
  const claims = verify(auth, state);
  if (!claims) return { error: "state" };
  return finishGoogleConnect(auth.userId, code, claims.rid, claims.ru);
}
