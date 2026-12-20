import { Request } from "express";
import { UserId } from "./ids";

// `id` is the accountId (the session holds it); every mailbox route additionally takes a connectionId.
export interface AuthUser {
  id: UserId;
  workspaceId: string;
  email: string | null;
  displayName: string | null;
  plan: "free" | "premium";
}

export interface AuthRequest extends Request {
  user?: AuthUser;
}

declare module "express-session" {
  interface SessionData {
    accountId?: string;
    googleState?: string;
  }
}
