import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { tenantTables } from "../packages/foundation/dist/index.js";

const folder = new URL("../infra/", import.meta.url);
const read = (name) => readFileSync(new URL(name, folder), "utf8");

// Without this, a new table would be left out of the restoration of a company.
test("every table with data of an organization has a decision for the restoration", () => {
  const found = new Set();
  for (const name of readdirSync(folder).filter((one) =>
    /^v\d+-up\.sql$/.test(one),
  )) {
    const text = read(name);
    for (const [, table, columns] of text.matchAll(
      /CREATE (?:UNLOGGED )?TABLE (?:IF NOT EXISTS )?km\.(\w+)\s*\(([\s\S]*?)\n?\);/g,
    ))
      if (/\btenant_id\b/.test(columns)) found.add(table);
    for (const [, table] of text.matchAll(
      /ALTER TABLE km\.(\w+)[^;]*ADD COLUMN tenant_id/g,
    ))
      found.add(table);
  }
  assert.ok(found.size > 80, String(found.size));
  assert.deepEqual(
    [...found].filter((table) => !(table in tenantTables)),
    [],
  );
});

test("the service may write exactly what comes back", () => {
  const list = /FOREACH relation IN ARRAY ARRAY\[([^\]]+)\]/.exec(
    read("v57-up.sql"),
  )[1];
  assert.deepEqual(
    [...list.matchAll(/'(\w+)'/g)].map(([, name]) => name).sort(),
    Object.keys(tenantTables)
      .filter((name) => ["restored", "added"].includes(tenantTables[name]))
      .sort(),
  );
});
