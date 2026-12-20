import type { withoutBatching } from "./noBatching";

// The one place repositories get their database from. The host (Hina) binds a client built from its own pool;
// standalone Shiori binds its own at startup. Nothing here connects to anything.
export type ShioriPrisma = ReturnType<typeof withoutBatching>;

export class DbNotBound extends Error {
  constructor() {
    super("Shiori database is not bound: call bindDb() first");
    this.name = "DbNotBound";
  }
}

let current: { prisma: ShioriPrisma; schema: string } | null = null;

// Letters, digits and underscore, not starting with a digit. The name is always double-quoted in SQL, and an existing
// standalone .env may use capitals, so this is wider than lowercase only.
const SCHEMA_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const assertSchemaName = (schema: string): void => {
  if (typeof schema !== "string" || !SCHEMA_NAME.test(schema)) throw new Error("invalid schema name");
};

// Fails at startup (not at the first raw query) when the schema name is unsafe.
export function bindDb(db: { prisma: ShioriPrisma; schema: string }): void {
  assertSchemaName(db.schema);
  current = db;
}

export function unbindDb(): void {
  current = null;
}

const bound = () => {
  if (!current) throw new DbNotBound();
  return current;
};

// Reads go to whatever client is bound at the time of the read, so importing this module touches nothing.
export const prisma: ShioriPrisma = new Proxy({} as ShioriPrisma, {
  get(_target, prop) {
    const client = bound().prisma;
    const value = Reflect.get(client, prop, client);
    return typeof value === "function" ? value.bind(client) : value;
  },
  has(_target, prop) {
    return prop in bound().prisma;
  },
});

// Raw SQL gets no search_path from the adapter, so callers name the schema explicitly.
export function schemaName(): string {
  const { schema } = bound();
  assertSchemaName(schema);
  return schema;
}
