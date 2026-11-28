import assert from "node:assert/strict";
import { test } from "node:test";
import {
  connectorEnabled,
  fixtureExecution,
} from "../packages/foundation/dist/connector-rollout.js";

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

test("connector rollout defaults to denial for every provider and legacy crawler", () => {
  for (const provider of [...providers, "unknown", "managed-copy"])
    assert.equal(connectorEnabled(provider), false, String(provider));
});

test("the disposable smoke enables only designated synthetic connector fixtures", () => {
  const flag = { KM_SYNTHETIC_CONNECTOR_FIXTURES: "1" };
  const mode = { ...flag, KM_EXECUTION_CLASS: "disposable-smoke" };
  const marker = () => "knowledge-manager:disposable-smoke:v1\n";
  assert.equal(fixtureExecution(flag, marker), false);
  assert.equal(
    fixtureExecution(mode, () => ""),
    false,
  );
  assert.equal(
    fixtureExecution(mode, () => {
      throw Error("missing");
    }),
    false,
  );
  const allowed = fixtureExecution(mode, marker);
  for (const provider of providers)
    assert.equal(connectorEnabled(provider, allowed), true, String(provider));
  for (const provider of ["unknown", "managed-copy"])
    assert.equal(connectorEnabled(provider, allowed), false, provider);
});
