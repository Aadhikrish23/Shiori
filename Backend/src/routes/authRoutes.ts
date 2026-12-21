import { Router } from "express";
import {
  googleLogin,
  googleCallback,
  login,
  logout,
  me,
  register,
  verify,
} from "../controllers/authController";
import { createHinaAuthController } from "../controllers/hinaAuthController";
import type { HinaSignInConfig } from "../standalone/env";
import { makeRequireAuth } from "../middlewares/auth.middleware";

export type AuthRouteOptions = {
  // Applied to /login and /register only; omit to leave them unlimited (tests).
  limiters?: { login: import("express").RequestHandler; register: import("express").RequestHandler };
  // "Sign in with Hina": its routes exist only when configured.
  hina?: HinaSignInConfig;
};

export const createAuthRoutes = ({ limiters, hina }: AuthRouteOptions = {}) => {
  const router = Router();
  const pass = (_req: any, _res: any, next: any) => next();

  router.post("/register", limiters?.register ?? pass, register);
  router.get("/verify", verify);
  router.post("/login", limiters?.login ?? pass, login);
  router.post("/logout", logout);
  router.get("/me", makeRequireAuth({ user: null }), me);
  router.get("/google", googleLogin);
  router.get("/google/callback", googleCallback);

  // Which ways to sign in this server offers (the sign-in page asks before showing the Hina button).
  router.get("/providers", (_req, res) => void res.json({ password: true, google: true, hina: !!hina }));
  if (hina) {
    const { start, callback } = createHinaAuthController(hina);
    router.get("/hina", start);
    router.get("/hina/callback", limiters?.login ?? pass, callback);
  }

  return router;
};
