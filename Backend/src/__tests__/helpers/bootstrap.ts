// Preloaded by `npm test` (--require): binds the module's database seam to the dev database for every test process.
import "dotenv/config";
import { prisma as singleton } from "../../db/prisma";
import { bindDb } from "../../module/db";
import { withoutBatching } from "../../module/noBatching";

const url = process.env.DATABASE_URL;
const schema = (url ? new URL(url).searchParams.get("schema") : null) ?? "shiori";

export const bound = { prisma: withoutBatching(singleton), schema };
bindDb(bound);
