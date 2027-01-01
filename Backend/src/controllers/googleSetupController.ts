import { Router, type Request, type Response, type NextFunction } from "express";
import { parseGoogleClientFile, type GoogleAppStore } from "../module/googleApp";
import { redirectUriFor } from "../services/googleRedirect";
import type { AuthRequest } from "../types/express";

// Setting up the Google app from inside Shiori. The client secret goes in and never comes back out.
const MAX_FILE_LENGTH = 10_000;

const userOf = (req: Request): string => (req as AuthRequest).user!.id;

const notAllowed = (res: Response) =>
  res.status(403).json({ message: "Another account set up the Google app", code: "not_allowed" });

export function createGoogleSetupRoutes(store: GoogleAppStore): Router {
  const router = Router();

  router.get("/", (req, res) => {
    res.set("Cache-Control", "no-store").json({ ...store.status(userOf(req)), redirectUri: redirectUriFor(req.query.origin) });
  });

  router.put("/", async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { file, origin } = (req.body ?? {}) as { file?: unknown; origin?: unknown };
      const app = typeof file === "string" && file.length <= MAX_FILE_LENGTH ? parseGoogleClientFile(file) : null;
      if (!app) {
        return res.status(400).json({ message: "That is not a Google web application file", code: "bad_file" });
      }
      if (!(await store.save(userOf(req), app))) return notAllowed(res);
      const redirectUri = redirectUriFor(origin);
      res.json({ configured: true, redirectListed: !!redirectUri && app.redirectUris.includes(redirectUri) });
    } catch (err) {
      next(err);
    }
  });

  router.delete("/", async (req, res, next) => {
    try {
      if (!(await store.remove(userOf(req)))) return notAllowed(res);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  return router;
}
