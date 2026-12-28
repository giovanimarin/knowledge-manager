import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

test("every migration is applied, recognized later and undone on rollback", () => {
  const read = (path) => readFileSync(path, "utf8");
  const migrate = read("infra/migrate.sql");
  const down = read("infra/v2-down.sql");
  const local = read("scripts/local.sh");
  const listed = (sql) =>
    new Set(
      [...sql.matchAll(/IN \(([\d,]+)\)/g)].flatMap(([, list]) =>
        list.split(",").map(Number),
      ),
    );
  const known = listed(migrate);
  const undone = listed(down);
  const versions = readdirSync("infra")
    .map((name) => Number(/^v(\d+)-up\.sql$/.exec(name)?.[1]))
    .filter(Boolean);
  assert.ok(versions.length > 40);
  for (const version of versions) {
    assert.ok(migrate.includes(`v${version}-up.sql`), "apply " + version);
    assert.ok(known.has(version), "recognize " + version);
    const [, checksum] =
      new RegExp(`VALUES \\(${version}, :'(\\w+)'\\)`).exec(migrate) ?? [];
    assert.ok(checksum, "record " + version);
    assert.ok(
      migrate.includes(`version = ${version} AND checksum <> :'${checksum}'`),
      "compare " + version,
    );
    assert.ok(local.includes(`-v "${checksum}=`), "pass " + checksum);
    if (version > 1)
      assert.ok(
        undone.has(version) || down.includes(`version = ${version};`),
        "undo " + version,
      );
  }
});
