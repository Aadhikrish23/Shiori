import { Request } from "express";
import { UserId } from "./ids";

export interface AuthRequest extends Request {
  user?: {
    id: UserId;
    email?: string;
    plan?: "free" | "premium";
  };
}
