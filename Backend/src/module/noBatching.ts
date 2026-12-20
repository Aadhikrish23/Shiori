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

const asFirst = (args: unknown) => {
  const a = (args ?? {}) as { where?: unknown };
  return { ...a, where: flattenWhere(a.where) };
};

export function withoutBatching(client: PrismaClient) {
  return client.$extends({
    name: "shiori-no-batching",
    model: {
      $allModels: {
        findUnique<T, A>(this: T, args: Prisma.Exact<A, Prisma.Args<T, "findUnique">>): Prisma.PrismaPromise<Prisma.Result<T, A, "findUnique">> {
          const ctx = Prisma.getExtensionContext(this) as unknown as { findFirst(a: unknown): unknown };
          return ctx.findFirst(asFirst(args)) as Prisma.PrismaPromise<Prisma.Result<T, A, "findUnique">>;
        },
        findUniqueOrThrow<T, A>(
          this: T,
          args: Prisma.Exact<A, Prisma.Args<T, "findUniqueOrThrow">>,
        ): Prisma.PrismaPromise<Prisma.Result<T, A, "findUniqueOrThrow">> {
          const ctx = Prisma.getExtensionContext(this) as unknown as { findFirstOrThrow(a: unknown): unknown };
          return ctx.findFirstOrThrow(asFirst(args)) as Prisma.PrismaPromise<Prisma.Result<T, A, "findUniqueOrThrow">>;
        },
      },
    },
  });
}
