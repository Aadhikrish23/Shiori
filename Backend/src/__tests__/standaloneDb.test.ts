import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { listen } from "./helpers/fakes";
import { prisma, unbindDb, schemaName, DbNotBound } from "../module/db";
import { bindStandaloneDb, schemaFromUrl } from "../standalone/bindStandaloneDb";
import { createApp } from "../app";
import * as accountRepo from "../repositories/accountRepo";
import { prisma as singleton } from "../db/prisma";

after(async () => {
  bindStandaloneDb();
  await singleton.$disconnect();
});

test("schemaFromUrl: reads ?schema=, defaults to shiori", () => {
  assert.equal(schemaFromUrl("postgresql://u:p@h:5432/db?schema=xyz"), "xyz");
  assert.equal(schemaFromUrl("postgresql://u:p@h:5432/db"), "shiori");
  assert.equal(schemaFromUrl(undefined), "shiori");
  assert.equal(schemaFromUrl("not a url"), "shiori");
});

test("bindStandaloneDb: binds the seam and takes the schema from DATABASE_URL", () => {
  const original = process.env.DATABASE_URL;
  try {
    unbindDb();
    assert.throws(() => schemaName(), DbNotBound);
    process.env.DATABASE_URL = `${(original ?? "postgresql://u:p@h:5432/db").split("?")[0]}?schema=xyz`;
    bindStandaloneDb();
    assert.equal(schemaName(), "xyz");
    assert.ok(prisma.account, "proxy is usable after binding");
    delete process.env.DATABASE_URL;
    bindStandaloneDb();
    assert.equal(schemaName(), "shiori");
  } finally {
    process.env.DATABASE_URL = original;
    bindStandaloneDb();
  }
});

test("standalone starts: createApp() and a repository call work after bindStandaloneDb()", async () => {
  unbindDb();
  bindStandaloneDb();
  const { app } = createApp({ rateLimit: false });
  assert.ok(app);
  assert.equal(await accountRepo.findById("00000000-0000-4000-8000-000000000000"), null);
  const server = createServer(app);
  try {
    const res = await fetch(`${await listen(server)}/api/auth/me`);
    assert.equal(res.status, 401);
  } finally {
    server.close();
  }
});
