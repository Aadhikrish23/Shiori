import { google, gmail_v1 } from "googleapis";
import { log, runtime } from "../../module/runtime";
import { FakeMailbox, isProbeConnection } from "../../module/probe";
import * as connectionRepo from "../../repositories/connectionRepo";
import { decrypt, encrypt } from "../../utils/crypto";
import { errorFields } from "../../utils/logFields";
import { assertGoogleSetUp } from "../googleRedirect";
import { GmailProvider } from "./gmailProvider";
import { MailProvider, ReconnectRequired } from "./types";

export * from "./types";
export { GmailProvider } from "./gmailProvider";

const isRowMissing = (e: unknown) => (e as { code?: string })?.code === "P2025";

type GmailFactory = (oAuth2Client: InstanceType<typeof google.auth.OAuth2>) => gmail_v1.Gmail;

const realGmail: GmailFactory = (auth) => google.gmail({ version: "v1", auth });

// Builds the provider for one connection. `makeGmail` exists so tests can inject a fake client.
export async function providerFor(
  connectionId: string,
  makeGmail: GmailFactory = realGmail,
): Promise<MailProvider> {
  const connection = await connectionRepo.findById(connectionId);
  if (!connection) throw new Error("Connection not found");
  if (connection.status === "needs_reconnect") throw new ReconnectRequired();
  // Only when the conformance probe setting is on, and only for the probe's own address.
  if (isProbeConnection(connection)) return new FakeMailbox();

  assertGoogleSetUp();
  const settings = runtime().settings;
  const oAuth2Client = new google.auth.OAuth2(
    settings.googleClientId,
    settings.googleClientSecret,
    settings.googleConnectRedirectUri,
  );

  oAuth2Client.setCredentials({
    access_token: decrypt(connection.accessToken),
    refresh_token: decrypt(connection.refreshToken),
  });

  // Google refreshes the access token on its own; keep the new one (encrypted).
  oAuth2Client.on("tokens", async (tokens) => {
    if (!tokens.access_token) return;
    try {
      await connectionRepo.updateTokens(
        connectionId,
        encrypt(tokens.access_token),
        tokens.refresh_token ? encrypt(tokens.refresh_token) : undefined,
      );
    } catch (e) {
      // The connection was deleted while the job ran: nothing left to save.
      if (isRowMissing(e)) return;
      log().error("failed to save refreshed tokens", { connectionId, ...errorFields(e) });
    }
  });

  return new GmailProvider(
    makeGmail(oAuth2Client),
    async () => {
      await connectionRepo.markNeedsReconnect(connectionId);
    },
    connection.address,
  );
}
