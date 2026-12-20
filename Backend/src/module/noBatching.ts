import { Prisma, PrismaClient } from "../generated/prisma/client";

// Prisma merges concurrent findUnique calls on the same model into one query. With per-request workspace scoping that
// merge can hand one workspace's row to another, so findUnique/findUniqueOrThrow run as findFirst/findFirstOrThrow.
// The unique where is already exact, so the result is the same row (or null / a rejection).

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && Object.getPrototypeOf(v) === Object.prototype;

// `{ connectionId_externalId: { connectionId, externalId } }` -> `{ connectionId, externalId }`.
// A compound unique key is the only plain-object value under a key with an underscore.
const flattenWhere = (where: unknown): unknown => {
  if (!isPlain(where)) return where;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(where)) {
    if (k.includes("_") && isPlain(v)) Object.assign(out, v);
    else out[k] = v;
  }
  return out;
};

// Plain Prisma refuses `findUnique({ where: { id: undefined } })`; findFirst would return the first row of the table instead.
// So the rewrite refuses the same inputs: no where, an empty where, or a key (top level, or inside a compound key) that is
// `undefined`. The message names the key only, never a value or a row.
const assertUniqueWhere = (where: unknown): void => {
  if (!isPlain(where) || Object.keys(where).length === 0) {
    throw new Error("findUnique needs a where with at least one unique field");
  }
  for (const [k, v] of Object.entries(where)) {
    if (v === undefined) throw new Error(`findUnique where.${k} is undefined`);
    if (k.includes("_") && isPlain(v)) {
      for (const [inner, iv] of Object.entries(v)) {
        if (iv === undefined) throw new Error(`findUnique where.${k}.${inner} is undefined`);
      }
    }
  }
};

const asFirst = (args: unknown) => {
  const a = (args ?? {}) as { where?: unknown };
  assertUniqueWhere(a.where);
  return { ...a, where: flattenWhere(a.where) };
};

export function withoutBatching(client: PrismaClient) {
  return client.$extends({
    name: "shiori-no-batching",
    model: {
      $allModels: {
        findUnique<T, A>(this: T, args: Prisma.Exact<A, Prisma.Args<T, "findUnique">>): Prisma.PrismaPromise<Prisma.Result<T, A, "findUnique">> {
          const ctx = Prisma.getExtensionContext(this) as unknown as { findFirst(a: unknown): unknown };
          // A refused where rejects, like plain Prisma (it does not throw before the caller can await).
          let first: unknown;
          try {
            first = asFirst(args);
          } catch (e) {
            return Promise.reject(e) as unknown as Prisma.PrismaPromise<Prisma.Result<T, A, "findUnique">>;
          }
          return ctx.findFirst(first) as Prisma.PrismaPromise<Prisma.Result<T, A, "findUnique">>;
        },
        findUniqueOrThrow<T, A>(
          this: T,
          args: Prisma.Exact<A, Prisma.Args<T, "findUniqueOrThrow">>,
        ): Prisma.PrismaPromise<Prisma.Result<T, A, "findUniqueOrThrow">> {
          const ctx = Prisma.getExtensionContext(this) as unknown as { findFirstOrThrow(a: unknown): unknown };
          let first: unknown;
          try {
            first = asFirst(args);
          } catch (e) {
            return Promise.reject(e) as unknown as Prisma.PrismaPromise<Prisma.Result<T, A, "findUniqueOrThrow">>;
          }
          return ctx.findFirstOrThrow(first) as Prisma.PrismaPromise<Prisma.Result<T, A, "findUniqueOrThrow">>;
        },
      },
    },
  });
}
