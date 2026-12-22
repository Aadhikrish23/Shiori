// A stand-in Hina OAuth host that follows contract section 7 (authorization code + PKCE, EdDSA access tokens). It is
// NOT Hina: it only lets the standalone sign-in be driven over real HTTP.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const CLIENT_ID = "shiori-web";

export interface MintOptions {
  sub: string;
  wid?: string;
  aud?: string;
  iss?: string;
  expiresInSec?: number;
  kid?: string;
  /** Signs with a key the JWKS does not publish (same kid). */
  wrongKey?: boolean;
}

export async function startFakeHina(redirectUri = "http://localhost:3000/api/auth/hina/callback") {
  const signing = await generateKeyPair("EdDSA");
  const stranger = await generateKeyPair("EdDSA");
  const kid = "fake-1";
  const jwk = { ...(await exportJWK(signing.publicKey)), kid, alg: "EdDSA", use: "sig" };

  const codes = new Map<string, { challenge: string; redirectUri: string; sub: string; expiresAt: number }>();
  const issued: string[] = [];
  const revoked: string[] = [];
  const state = {
    /** Who is signed in at "Hina": the next code is for this person. */
    sub: randomUUID() as string,
    /** Changes the next access tokens' claims (to prove they are checked). */
    mint: {} as Partial<MintOptions>,
    failRevoke: false,
    failJwks: false,
    codeTtlMs: 60_000,
    tokenRequests: 0,
  };

  const mintAccessToken = (o: MintOptions): Promise<string> =>
    new SignJWT({ wid: o.wid ?? randomUUID(), roles: ["owner"] })
      .setProtectedHeader({ alg: "EdDSA", kid: o.kid ?? kid })
      .setSubject(o.sub)
      .setIssuer(o.iss ?? "hina")
      .setAudience(o.aud ?? "hina")
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + (o.expiresInSec ?? 600))
      .sign(o.wrongKey ? stranger.privateKey : signing.privateKey);

  const app = express();
  app.use(express.urlencoded({ extended: false }));

  app.get("/hina/oauth/authorize", (req, res) => {
    const q = req.query as Record<string, string>;
    const ok =
      q.client_id === CLIENT_ID &&
      q.redirect_uri === redirectUri &&
      q.response_type === "code" &&
      q.code_challenge_method === "S256" &&
      !!q.code_challenge &&
      !!q.state;
    if (!ok) return void res.status(400).json({ error: "invalid_request" });
    const code = randomBytes(24).toString("base64url");
    codes.set(code, { challenge: q.code_challenge, redirectUri: q.redirect_uri, sub: state.sub, expiresAt: Date.now() + state.codeTtlMs });
    const back = new URL(q.redirect_uri);
    back.searchParams.set("code", code);
    back.searchParams.set("state", q.state);
    res.redirect(back.toString());
  });

  app.post("/hina/oauth/token", async (req, res) => {
    state.tokenRequests++;
    const b = req.body as Record<string, string>;
    const grant = codes.get(b.code);
    codes.delete(b.code); // single use, right or wrong
    const ok =
      b.grant_type === "authorization_code" &&
      b.client_id === CLIENT_ID &&
      !!grant &&
      grant.expiresAt > Date.now() &&
      grant.redirectUri === b.redirect_uri &&
      createHash("sha256").update(b.code_verifier ?? "").digest("base64url") === grant.challenge;
    if (!ok) return void res.status(400).json({ error: "invalid_grant" });
    const access = await mintAccessToken({ sub: grant!.sub, ...state.mint });
    const refresh = `refresh-${randomBytes(24).toString("base64url")}`;
    issued.push(access, refresh);
    res.json({ access_token: access, refresh_token: refresh, expires_in: 600 });
  });

  app.post("/hina/oauth/revoke", (req, res) => {
    revoked.push((req.body as Record<string, string>).token);
    res.status(state.failRevoke ? 500 : 200).end();
  });

  app.get("/hina/.well-known/jwks.json", (_req, res) => void (state.failJwks ? res.status(500).end() : res.json({ keys: [jwk] })));

  const server = app.listen(0);
  await once(server, "listening");

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    clientId: CLIENT_ID,
    redirectUri,
    state,
    codes,
    issued,
    revoked,
    mintAccessToken,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export type FakeHina = Awaited<ReturnType<typeof startFakeHina>>;
