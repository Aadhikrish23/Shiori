import dotenv from "dotenv";
dotenv.config();

const port = process.env.PORT || "3000";

// Number of reverse proxies in front of the app (hops), e.g. 1 behind a single TLS-terminating
// proxy. Unset or invalid means "no proxy": X-Forwarded-* headers are then ignored.
export const parseTrustProxy = (raw: string | undefined): number | undefined => {
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

export const config = {
  gmailClientId: process.env.GOOGLE_CLIENT_ID!,
  gmailClientSecret: process.env.GOOGLE_CLIENT_SECRET!,
  frontendUrl: process.env.FRONTEND_URL || "http://localhost:5173",
  // Where this server is reachable from the user's browser; verification links point here.
  backendUrl: process.env.BACKEND_URL || "http://localhost:3000",
  googleLoginRedirectUri: process.env.GOOGLE_LOGIN_REDIRECT_URI!,
  googleConnectRedirectUri: process.env.GOOGLE_CONNECT_REDIRECT_URI!,
  sessionSecret: process.env.SESSION_SECRET,
  port,
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  // When unset, mail is printed to the console instead of sent.
  smtpHost: process.env.SMTP_HOST,
  mailFrom: process.env.MAIL_FROM || "Shiori <no-reply@shiori.local>",
};
