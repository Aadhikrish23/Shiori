import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is missing, check your env file...");
  process.exit(1);
}

// The schema name lives on the URL (?schema=shiori) so the Prisma CLI and the app agree.
const schema = new URL(connectionString).searchParams.get("schema") ?? "shiori";

const adapter = new PrismaPg({ connectionString }, { schema });

export const prisma = new PrismaClient({ adapter });
