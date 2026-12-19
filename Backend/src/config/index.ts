import dotenv from "dotenv";
dotenv.config();

export const config = {
  gmailClientId: process.env.GOOGLE_CLIENT_ID!,
  gmailClientSecret: process.env.GOOGLE_CLIENT_SECRET!,
  // Old single redirect URI; Task 4 removes it.
  gmailRedirectUri: process.env.GOOGLE_REDIRECT_URI!,
  frontendUrl: process.env.FRONTEND_URL || "http://localhost:5173",
  googleLoginRedirectUri: process.env.GOOGLE_LOGIN_REDIRECT_URI!,
  googleConnectRedirectUri: process.env.GOOGLE_CONNECT_REDIRECT_URI!,
};
