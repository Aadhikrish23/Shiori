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
import { makeRequireAuth } from "../middlewares/auth.middleware";

export type AuthRouteOptions = {
  // Applied to /login and /register only; omit to leave them unlimited (tests).
  limiters?: { login: import("express").RequestHandler; register: import("express").RequestHandler };
};

export const createAuthRoutes = ({ limiters }: AuthRouteOptions = {}) => {
  const router = Router();
  const pass = (_req: any, _res: any, next: any) => next();

  router.post("/register", limiters?.register ?? pass, register);
  router.get("/verify", verify);
  router.post("/login", limiters?.login ?? pass, login);
  router.post("/logout", logout);
  router.get("/me", makeRequireAuth({ user: null }), me);
  router.get("/google", googleLogin);
  router.get("/google/callback", googleCallback);

  return router;
};
