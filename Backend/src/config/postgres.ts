import { prisma } from "../db/prisma";

const connectPostgres = async () => {
  try {
    await prisma.$connect();
    // Verify the schema is reachable, not just the server.
    await prisma.shioriProfile.count();
    console.log("Postgres connected (Prisma)");
  } catch (error) {
    console.error("Postgres is failing: " + error);
    process.exit(1);
  }
};

export { connectPostgres };
