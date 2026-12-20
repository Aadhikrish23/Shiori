import { test, after } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "../generated/prisma/client";
import { prisma, bindDb, unbindDb, schemaName, DbNotBound, type ShioriPrisma } from "../module/db";
import { bound } from "./helpers/bootstrap";
import * as accountRepo from "../repositories/accountRepo";
import * as connectionRepo from "../repositories/connectionRepo";
import * as msgRepo from "../repositories/processedMessageRepo";
import { prisma as singleton } from "../db/prisma";

const run = `seam${Date.now()}`;

const rebind = () => bindDb(bound);

after(async () => {
  rebind();
  await singleton.account.deleteMany({ where: { displayName: { startsWith: run } } });
  await singleton.$disconnect();
});

test("prisma proxy: using it before bindDb throws DbNotBound", () => {
  unbindDb();
  try {
    assert.throws(() => prisma.account, DbNotBound);
    assert.throws(() => schemaName(), DbNotBound);
  } finally {
    rebind();
  }
});

test("importing app does not touch the database or throw", () => {
  unbindDb();
  try {
    assert.doesNotThrow(() => require("../app"));
  } finally {
    rebind();
  }
});

test("bindDb rejects an unsafe schema name at bind time, and keeps the previous binding", () => {
  for (const schema of ['x"; drop', "has space", "semi;colon", 'quo"te', "1starts_with_digit", "", "dash-ed"]) {
    assert.throws(() => bindDb({ prisma: bound.prisma, schema }), /invalid schema name/, JSON.stringify(schema));
    assert.equal(schemaName(), bound.schema, "a refused bind leaves the old binding in place");
  }
});

test("schema names with capitals or a leading underscore are accepted (the old standalone rule)", () => {
  try {
    for (const schema of ["Shiori", "_shiori", "shiori_2"]) {
      bindDb({ prisma: bound.prisma, schema });
      assert.equal(schemaName(), schema);
    }
  } finally {
    rebind();
  }
});

test("bindDb may be called again and replaces the client", () => {
  bindDb({ prisma: bound.prisma, schema: "other_one" });
  assert.equal(schemaName(), "other_one");
  rebind();
  assert.equal(schemaName(), bound.schema);
});

const seed = async (tag: string) => {
  const account = await accountRepo.create({ displayName: `${run}-${tag}` });
  const conn = await connectionRepo.createGmail(account.id, {
    address: `${run}-${tag}@test.local`,
    providerAccountId: `${run}-${tag}@test.local`,
    accessToken: "a",
    refreshToken: "r",
  });
  return { account, conn };
};

test("withoutBatching: findUnique with a composite key returns the same row as findFirst", async () => {
  const { conn } = await seed("composite");
  await msgRepo.markAsProcessed(conn.id, "ext-1", {
    category: "work",
    type: "update",
    action: "info",
    confidence: 0.9,
    subject: "s",
    from: "f@x.com",
    snippet: "hello",
  });
  const viaFirst = await prisma.processedMessage.findFirst({ where: { connectionId: conn.id, externalId: "ext-1" } });
  assert.ok(viaFirst);
  const viaUnique = await prisma.processedMessage.findUnique({
    where: { connectionId_externalId: { connectionId: conn.id, externalId: "ext-1" } },
  });
  assert.deepEqual(viaUnique, viaFirst);
  // Plain id keys and select still work, and the result keeps its type.
  const sel = await prisma.connection.findUnique({ where: { id: conn.id }, select: { workspaceId: true } });
  assert.equal(sel?.workspaceId, conn.workspaceId);
});

test("withoutBatching: findUnique of a missing row is null", async () => {
  const id = "00000000-0000-4000-8000-000000000000";
  assert.equal(await prisma.account.findUnique({ where: { id } }), null);
  assert.equal(
    await prisma.processedMessage.findUnique({ where: { connectionId_externalId: { connectionId: id, externalId: "nope" } } }),
    null,
  );
});

test("withoutBatching: findUniqueOrThrow of a missing row rejects", async () => {
  const id = "00000000-0000-4000-8000-000000000000";
  await assert.rejects(prisma.account.findUniqueOrThrow({ where: { id } }));
  const { conn } = await seed("orthrow");
  assert.ok(await prisma.connection.findUniqueOrThrow({ where: { id: conn.id } }));
});

test("withoutBatching: findUnique inside a transaction uses the transaction client", async () => {
  const { account } = await seed("tx");
  const seen = await prisma.$transaction(async (tx) => {
    await tx.account.update({ where: { id: account.id }, data: { displayName: `${run}-tx-renamed` } });
    return tx.account.findUnique({ where: { id: account.id } });
  });
  assert.equal(seen?.displayName, `${run}-tx-renamed`);
});

test("connectionRepo.findByProviderAccount uses the bound schema name", async () => {
  const calls: { strings: readonly string[]; values: unknown[] }[] = [];
  const fake = {
    $queryRaw: async (strings: readonly string[], ...values: unknown[]) => {
      calls.push({ strings, values });
      return [];
    },
  } as unknown as ShioriPrisma;
  bindDb({ prisma: fake, schema: "scratch_schema" });
  try {
    assert.equal(await connectionRepo.findByProviderAccount("gmail", "a@b.c"), null);
  } finally {
    rebind();
  }
  assert.equal(calls.length, 1);
  const sqlParts = calls[0].values.filter((v): v is Prisma.Sql => v instanceof Prisma.Sql).map((v) => v.sql);
  assert.deepEqual(sqlParts, ['"scratch_schema"."connections"', '"scratch_schema"."Provider"']);
});

test("withoutBatching: findUnique really runs as findFirst (a non-unique where is accepted)", async () => {
  const { account } = await seed("proof");
  // Plain findUnique rejects a where on a non-unique field; findFirst accepts it.
  const where = { displayName: `${run}-proof` } as unknown as { id: string };
  const row = await prisma.account.findUnique({ where });
  assert.equal(row?.id, account.id);
  await assert.rejects(singleton.account.findUnique({ where }));
});

test("withoutBatching: findUnique refuses what plain Prisma refuses instead of returning the first row", async () => {
  await seed("undef"); // the table has rows, so a widened lookup would return one
  const bad = (where: unknown) => where as { id: string };
  await assert.rejects(prisma.account.findUnique({ where: bad({ id: undefined }) }), /where\.id is undefined/);
  await assert.rejects(prisma.account.findUniqueOrThrow({ where: bad({ id: undefined }) }), /where\.id is undefined/);
  await assert.rejects(prisma.account.findUnique({ where: bad({}) }), /at least one unique field/);
  await assert.rejects(prisma.account.findUnique(bad(undefined) as never), /at least one unique field/);
  await assert.rejects(
    prisma.processedMessage.findUnique({
      where: { connectionId_externalId: { connectionId: "00000000-0000-4000-8000-000000000000", externalId: undefined as unknown as string } },
    }),
    /where\.connectionId_externalId\.externalId is undefined/,
  );
  // The message names a key, never a value or a row.
  await assert.rejects(prisma.account.findUnique({ where: bad({ id: undefined }) }), (e: Error) => !/[0-9a-f]{8}-/.test(e.message));
});

test("withoutBatching: normal lookups are unchanged by the guard", async () => {
  const { account, conn } = await seed("normal");
  assert.equal((await prisma.account.findUnique({ where: { id: account.id } }))?.id, account.id);
  assert.equal((await prisma.connection.findUniqueOrThrow({ where: { id: conn.id } })).id, conn.id);
  assert.equal(
    (await prisma.connection.findUnique({ where: { workspaceId_provider_providerAccountId: { workspaceId: conn.workspaceId, provider: "gmail", providerAccountId: conn.providerAccountId } } }))?.id,
    conn.id,
  );
  assert.equal(await prisma.account.findUnique({ where: { id: "00000000-0000-4000-8000-000000000000" } }), null);
});
