import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { Budget } from "../module/budget";
import { SettingsError, settingsFrom } from "../module/settings";
import { buildTools } from "../module/tools";

// hina.module.json is what the Hina host reads; these tests keep it in step with the code it describes. None of them
// needs a database or a running Hina.

const backend = path.join(__dirname, "..", "..");
// HINA_SCHEMA (a path to hina-module.schema.json) overrides the default checkout location; without the file the test skips.
const SCHEMA_FILE = process.env.HINA_SCHEMA || path.join("E:", "Hina", "packages", "contract", "schemas", "hina-module.schema.json");

interface Tool {
  name: string;
  description: string;
  effect: "read" | "write";
  risk: string;
  undoable?: boolean;
  input: Record<string, unknown>;
  examples?: string[];
}
interface Manifest {
  id: string;
  database: { schema: string; migrations: string; sharedTables: string[] };
  config: { key: string; required: boolean; secret?: boolean; description?: string }[];
  tools: Tool[];
  server: { entry: string };
  [key: string]: unknown;
}

const manifest = JSON.parse(fs.readFileSync(path.join(backend, "hina.module.json"), "utf8")) as Manifest;

test("manifest: validates against E:\\Hina\\packages\\contract\\schemas\\hina-module.schema.json", (t) => {
  if (!fs.existsSync(SCHEMA_FILE)) {
    const reason = `${SCHEMA_FILE} is not on this machine (the Hina repo is absent)`;
    console.log(`SKIP manifest schema validation: ${reason}`);
    t.skip(reason);
    return;
  }
  const schema = JSON.parse(fs.readFileSync(SCHEMA_FILE, "utf8"));
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  const ok = validate(manifest);
  assert.ok(ok, JSON.stringify(validate.errors, null, 2));

  // Each tool's input is itself a JSON Schema: it must compile (strictly) on its own.
  const strict = new Ajv2020({ strict: true });
  for (const tool of manifest.tools) assert.doesNotThrow(() => strict.compile(tool.input), tool.name);
});

test("manifest: id equals schema name and every tool prefix", () => {
  assert.equal(manifest.id, "shiori");
  assert.equal(manifest.database.schema, manifest.id);
  for (const tool of manifest.tools) assert.ok(tool.name.startsWith(`${manifest.id}.`), tool.name);
  assert.equal(new Set(manifest.tools.map((tool) => tool.name)).size, manifest.tools.length, "tool names are unique");
});

test("manifest: declared tools equal buildTools keys exactly", () => {
  const built = Object.keys(buildTools({ budget: new Budget() })).sort();
  assert.deepEqual(manifest.tools.map((tool) => tool.name).sort(), built);
});

test("manifest: no write tool is auto, none is named send or delete_message", () => {
  for (const tool of manifest.tools) {
    if (tool.effect === "write") {
      assert.notEqual(tool.risk, "auto", tool.name);
      assert.equal(tool.undoable, true, `${tool.name} is undoable`);
    } else {
      assert.equal(tool.risk, "auto", tool.name);
    }
    assert.doesNotMatch(tool.name, /send|delete_message|delete/i, tool.name);
  }
});

test("manifest: every tool has >= 3 examples and none of its input schemas mentions userId or workspaceId", () => {
  for (const tool of manifest.tools) {
    assert.ok((tool.examples ?? []).length >= 3, `${tool.name} has at least 3 examples`);
    assert.equal(tool.input.additionalProperties, false, `${tool.name} input is closed`);
    assert.doesNotMatch(JSON.stringify(tool.input), /userId|workspaceId|user_id|workspace_id/i, tool.name);
  }
});

test("manifest: config keys equal the keys settingsFrom reads", () => {
  // Hand settingsFrom an object that records every key it looks at.
  const read = new Set<string>();
  const spy = new Proxy({} as Record<string, string>, {
    get(_target, key) {
      if (typeof key !== "string") return undefined;
      read.add(key);
      return key === "CRYPTO_SECRET" ? "0123456789abcdef0123456789abcdef" : "1";
    },
  });
  settingsFrom(spy);
  assert.deepEqual(manifest.config.map((c) => c.key).sort(), [...read].sort());

  // `required` means: leaving the key out is an error that names it.
  const full: Record<string, string> = {};
  for (const key of read) full[key] = key === "CRYPTO_SECRET" ? "0123456789abcdef0123456789abcdef" : "1";
  for (const entry of manifest.config) {
    const without = { ...full };
    delete without[entry.key];
    if (entry.required) {
      assert.throws(() => settingsFrom(without), (e) => e instanceof SettingsError && e.message.includes(entry.key), entry.key);
    } else {
      assert.doesNotThrow(() => settingsFrom(without), entry.key);
    }
  }
  const secrets = manifest.config.filter((c) => c.secret).map((c) => c.key).sort();
  assert.deepEqual(secrets, ["CRYPTO_SECRET", "GOOGLE_CLIENT_SECRET"]);
});

test("manifest: sharedTables are exactly the tables without workspace_id in schema.prisma", () => {
  const source = fs.readFileSync(path.join(backend, "prisma", "schema.prisma"), "utf8");
  const shared: string[] = [];
  for (const match of source.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const body = match[2]!;
    const table = /@@map\("([^"]+)"\)/.exec(body)?.[1] ?? match[1]!;
    if (!/@map\("workspace_id"\)/.test(body)) shared.push(table);
  }
  assert.ok(shared.length > 0, "found the shared tables");
  assert.deepEqual([...manifest.database.sharedTables].sort(), shared.sort());
});

test("manifest: untrusted output is described in the tool text, and the files the kit reads exist", () => {
  const byName = new Map(manifest.tools.map((tool) => [tool.name, tool]));
  assert.match(byName.get("shiori.search_messages")!.description, /untrusted/i);
  assert.match(byName.get("shiori.suggest_reply")!.description, /untrusted/i);
  const fixture = JSON.parse(fs.readFileSync(path.join(backend, "hina.conformance.json"), "utf8"));
  assert.ok(byName.has(fixture.readTool.tool) && byName.get(fixture.readTool.tool)!.effect === "read");
  assert.ok(byName.has(fixture.writeTool.tool) && byName.get(fixture.writeTool.tool)!.effect === "write");
  assert.equal(fixture.config.CONFORMANCE_PROBE, "true");
  assert.ok(fs.existsSync(path.join(backend, manifest.database.migrations)));
  assert.ok(fs.existsSync(path.join(backend, manifest.server.entry)));
});
