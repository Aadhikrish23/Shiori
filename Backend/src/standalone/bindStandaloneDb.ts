import "dotenv/config";
import { prisma as singleton } from "../db/prisma";
import { bindDb } from "../module/db";
import { withoutBatching } from "../module/noBatching";
import { schemaFromUrl } from "./env";

export { schemaFromUrl };

// The process-wide Prisma singleton (db/prisma.ts) bound as the module seam. The test bootstrap uses it. The running
// standalone server does not: createModule binds its own client on a pool from ctx.db (same URL, UTC session, same schema).
export function bindStandaloneDb(): { prisma: ReturnType<typeof withoutBatching>; schema: string } {
  const bound = { prisma: withoutBatching(singleton), schema: schemaFromUrl(process.env.DATABASE_URL) };
  bindDb(bound);
  return bound;
}
