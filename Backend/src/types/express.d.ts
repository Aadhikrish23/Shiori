import { Request } from "express";
import { UserId } from "./ids";
import type { ConnectState } from "../services/connectionService";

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
    // A "Sign in with Hina" that is on its way to Hina and back.
    hina?: { state: string; verifier: string; startedAt: number; linkAccountId?: string };
    // A Hina user with no Shiori account yet, waiting for the person to choose to create one.
    hinaNew?: { userId: string; startedAt: number };
    // Set by the standalone connect flow (controllers/standaloneConnectController.ts); the module itself never reads a session.
    connectState?: ConnectState;
  }
}
