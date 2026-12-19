import dotenv from "dotenv";
dotenv.config();

const port = process.env.PORT || "3000";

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
  // When unset, mail is printed to the console instead of sent.
  smtpHost: process.env.SMTP_HOST,
  mailFrom: process.env.MAIL_FROM || "Shiori <no-reply@shiori.local>",
};
