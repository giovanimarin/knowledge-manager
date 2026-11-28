import assert from "node:assert/strict";
import { test } from "node:test";
import { connectorEnabled } from "../packages/foundation/dist/connector-rollout.js";

function useFixtures(t, value) {
  const key = "KM_SYNTHETIC_CONNECTOR_FIXTURES";
  const prior = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  t.after(() => {
    if (prior === undefined) delete process.env[key];
    else process.env[key] = prior;
  });
}

const providers = [
  "github",
  "gitlab",
  "bitbucket",
  "drive",
  "sharepoint",
  "onedrive",
  "confluence",
  "notion",
  "s3",
  "gcs",
  "crawler",
  null,
];

test("connector rollout defaults to denial for every provider and legacy crawler", (t) => {
  useFixtures(t, undefined);
  for (const provider of [...providers, "unknown", "managed-copy"])
    assert.equal(connectorEnabled(provider), false, String(provider));
});

test("the disposable smoke enables only designated synthetic connector fixtures", (t) => {
  useFixtures(t, "1");
  for (const provider of providers)
    assert.equal(connectorEnabled(provider), true, String(provider));
  for (const provider of ["unknown", "managed-copy"])
    assert.equal(connectorEnabled(provider), false, provider);
});
