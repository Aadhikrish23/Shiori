import { config } from "../config";

// The single seam for outgoing mail. No SMTP library yet: until SMTP_HOST is wired to a real
// transport the full message (including any link) is printed to the server console.
export type MailTransport = (to: string, subject: string, text: string) => Promise<void>;

let override: MailTransport | null = null;

// Tests inject a fake; pass null to restore the default.
export const setMailTransport = (transport: MailTransport | null) => {
  override = transport;
};

export const sendMail: MailTransport = async (to, subject, text) => {
  if (override) return override(to, subject, text);
  if (!config.smtpHost) {
    console.log(`[mail] to=${to}\n[mail] subject=${subject}\n${text}\n`);
    return;
  }
  // SMTP_HOST is set but no transport is implemented yet: fail loudly rather than drop mail silently.
  throw new Error("SMTP transport is not implemented yet");
};
