import "dotenv/config";
import { prisma as singleton } from "../db/prisma";
import { bindDb } from "../module/db";
import { withoutBatching } from "../module/noBatching";

// The schema lives on the URL (?schema=shiori), same rule as db/prisma.ts, so the CLI and the app agree.
export const schemaFromUrl = (url: string | undefined): string => {
  if (!url) return "shiori";
  try {
    return new URL(url).searchParams.get("schema") ?? "shiori";
  } catch {
    return "shiori";
  }
};

// Standalone Shiori's own client, bound as the module seam. Call once at startup, before any repository is used.
// The test bootstrap uses this too, so the schema rule exists in one place.
export function bindStandaloneDb(): { prisma: ReturnType<typeof withoutBatching>; schema: string } {
  const bound = { prisma: withoutBatching(singleton), schema: schemaFromUrl(process.env.DATABASE_URL) };
  bindDb(bound);
  return bound;
}
